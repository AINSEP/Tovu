import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { SiteBackupRequestDeps } from "@jini-ai/devops/backup/site/backup-service";
import type { SiteBackupServiceBindings } from "@jini-ai/devops/backup/site/service-bindings";
import { SITE_BACKUP_DATABASE_PATH } from "@jini-ai/devops/backup/site/sources";
import type { SourceControlCredentialSetRepoPort } from "@jini-ai/core/contracts/site/source-control-credentials";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import type { HttpClientPort } from "#src/platform/http/index";
import { runtimeSchemaVersion } from "#src/platform/site-dir/index";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import type { CustomCredentialSetRepoPort } from "../custom-credentials/index.js";
import type { LoadSourceControlProviders } from "../source-control/provider-registry.js";
import { inspectSiteKeyMaterial } from "../webhooks/keyring.env.js";
import { siteKeySources, siteKeySourcesForSiteDir } from "../webhooks/site-key-read-bindings.js";
import type { ShareDatabaseSanitizer } from "./share-policy.js";
import { siteBackupPlanStore, type SiteBackupPlanContent } from "./plan-content.js";
import { readPlannedFile, SITE_BACKUP_MANIFEST_PATH, captureDatabaseSnapshot, checkSiteBackupLimits, collectSiteBackupFiles, type SiteBackupSources } from "./sources.js";
import { requireShareSecretFree } from "./share-file-policy.js";
import { backupPushUploadPolicy, CANCELLED } from "./push-manifest.js";

/** The slice of the route-deps bag these tools read. Structural, so this module never imports
 *  `server/routes/types`. */
export interface TovuSiteBackupDeps extends SiteBackupRequestDeps<SiteBackupSources, SiteBackupPlanContent> {
  readonly siteShareBackend?: NonNullable<import("@jini-ai/devops/backup/site/tool-registrations").SiteBackupToolDeps["siteShareBackend"]> &
    Partial<import("@jini-ai/devops/backup/site/share-backend").SiteShareBackend>;
  readonly customCredentialSetRepo: CustomCredentialSetRepoPort;
  /** The connections chat's "Connect <host>" form saves (`credential_save with kind source-control`); a
   *  host's default one is used when no custom credential points at it. `RouteDeps` has it. */
  readonly sourceControlCredentialSetRepo?: SourceControlCredentialSetRepoPort;
  readonly siteAssistantSecretSealer: SecretSealerPort;
  readonly customCredentialsHttpClient: HttpClientPort;
  /** The client a backup talks to its host with (`SITE_BACKUP_EGRESS_POLICY`: a 2-minute idle
   *  ceiling for large blob uploads); {@link customCredentialsHttpClient} when absent. */
  readonly siteBackupHttpClient?: HttpClientPort;
  /** The git-host providers a backup pushes through (the installed, enabled Agent Plugins supplied by
   *  composition — the bundled `github` one today). */
  readonly loadSourceControlProviders: LoadSourceControlProviders;
  /** Composition binds the same trusted catalogue and sanitizer as share/export. */
  readonly siteBackupSanitize: ShareDatabaseSanitizer;
}

const CREDENTIAL_MESSAGES = {
  active: ({ label }: { label: string }) => (
    `the credential '${label}' is saved but cannot be decrypted with this server's Site key: it differs from the one the credential was saved under, ` +
    "or the stored row is corrupted. Check Secrets → Site key in the admin, or save the credential again."
  ),
  invalid: ({ label }: { label: string }) => `the credential '${label}' is saved but cannot be decrypted: this server's Site key (TOVU_SITE_KEY or its key file) is set but malformed. Fix it under Secrets → Site key.`,
  missing: ({ label }: { label: string }) => (
    `the credential '${label}' is saved but cannot be decrypted: this server has no Site key (TOVU_SITE_KEY is not set and there is no key file). ` +
    "Start Tovu with it (`npm run dev` from the repo root, or `npm run desktop`)."
  ),
};

const REFUSE_UNSANITIZED: ShareDatabaseSanitizer = () => Promise.reject(new Error("site backup needs the request's siteBackupSanitize"));

const DEFAULT_COMMIT_MESSAGE = ({ siteName, createdAt }: { siteName: string; createdAt: string }) => `Tovu site backup: ${siteName} (${createdAt})`;

/** Tovu's archive format, product text and site-aware key lookup; reusable mechanics live in Jini. */
export const TOVU_SITE_BACKUP_POLICY = {
  // Composition passes the trusted sanitizer on every request (`TovuSiteBackupDeps.siteBackupSanitize`),
  // and Jini prefers it. Features may not import `server/`, so this fallback only refuses: a snapshot
  // must never leave the site unsanitized because a caller left the sanitizer out.
  siteBackupSanitize: REFUSE_UNSANITIZED,
  siteBackupPlanStore,
  /**
   * This site's own site key status ({@link inspectSiteKeyMaterial}), resolved over THIS site's
   * site-aware source ordering ({@link siteKeySourcesForSiteDir} — site-key plan §A3b, the same
   * composed helper the admin site key route's `resolveSiteKeySources` reuses) rather than the
   * module-wide env-then-legacy-file default `inspectSiteKeyMaterial()` falls back to when called
   * bare. That default cannot see a per-site key file at all (`~/.tovu/site-keys/<id>.hex`), so a site
   * whose OWN key is active but has no env var and no legacy shared file would be reported `active:
   * false` — the exact gap {@link unreadableCredentialMessage} used to surface as "this server has no
   * site key" for a site that in fact has one.
   *
   * Falls back to the bare, non-site-aware status only when this runtime has no site folder at all
   * (`deps.siteBackupSources` absent — the in-memory `app.ts` runtime; in practice the plan tool's own
   * `UNAVAILABLE` check already refuses before this is ever reached for that case, but the push path
   * re-resolves the credential independently and must not throw if it ever is).
   *
   * @complexity O(1) — one `.site-meta.json` read plus a fixed-size source list, matching
   *   {@link inspectSiteKeyMaterial}'s own cost.
   */
  siteBackupSiteKeyStatus: ({ siteDir }) => inspectSiteKeyMaterial({ sources: siteKeySourcesForSiteDir({ siteDir, mode: resolveRuntimeMode(), env: process.env, home: homedir(), cwd: process.cwd() }) }),
  serverSiteKeyStatus: () => inspectSiteKeyMaterial({ sources: siteKeySources({ mode: resolveRuntimeMode(), env: process.env, home: homedir(), cwd: process.cwd() }) }),
  siteBackupFailureLog: (line) => console.warn(line),
  siteBackupNow: () => new Date(),
  credentialMessages: CREDENTIAL_MESSAGES,
  completePlanContent: ({ content: { createdAt, ...content }, sources }) => ({ ...content, tovuVersion: sources.tovuVersion, createdAt }),
  siteFolderName: ({ siteDir }) => path.basename(siteDir),
  readConfigText: ({ siteDir }) => readFile(path.join(siteDir, "config.json"), "utf8"),
  runtimeSchemaVersion,
  defaultCommitMessage: DEFAULT_COMMIT_MESSAGE,
  manifestName: SITE_BACKUP_MANIFEST_PATH,
  // Planning and the upload policy must use the same archive database path.
  siteBackupDatabasePath: SITE_BACKUP_DATABASE_PATH,
  captureDatabaseSnapshot, collectSiteBackupFiles, checkSiteBackupLimits, readPlannedFile,
  requireShareSecretFree, backupPushUploadPolicy, cancelled: CANCELLED,
} satisfies Pick<SiteBackupServiceBindings<SiteBackupSources, SiteBackupPlanContent, TovuSiteBackupDeps>,
  "siteBackupSanitize" | "siteBackupPlanStore" | "siteBackupSiteKeyStatus" | "serverSiteKeyStatus"
  | "siteBackupFailureLog" | "siteBackupNow" | "credentialMessages" | "completePlanContent"
  | "siteFolderName" | "readConfigText" | "runtimeSchemaVersion" | "defaultCommitMessage"
  | "manifestName" | "siteBackupDatabasePath" | "captureDatabaseSnapshot" | "collectSiteBackupFiles" | "checkSiteBackupLimits"
  | "readPlannedFile" | "requireShareSecretFree" | "backupPushUploadPolicy" | "cancelled">;
