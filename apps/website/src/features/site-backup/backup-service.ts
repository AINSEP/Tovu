import { createSiteBackupServiceBindings } from "@jini-ai/devops/backup/site/service-bindings";
import { buildAuthorizationHeader } from "@jini-ai/integrations/credentialed-http";
import { normalizeWriteFilePath, validateBranch, validateCommitMessage } from "@jini-ai/integrations/custom-credentials/write-files-validation";
import { resolveDefaultForSourceControl, SourceControlCredentialSecretStoreUnconfiguredError } from "@jini-ai/devops/source-control/site/store";
import { homedir } from "node:os";
import type { SiteBackupRequestDeps } from "@jini-ai/devops/backup/site/backup-service";
import type { SourceControlCredentialSetRepoPort } from "@jini-ai/core/contracts/site/source-control-credentials";
import type { CredentialSetRepoPort } from "@jini-ai/core/contracts/credentials";
import type { CustomCredentialCategoryId } from "@jini-ai/core/contracts/site/core-custom-credential-categories";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import type { HttpClientPort } from "#src/platform/http/index";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "../source-control/index.js";
import { CustomCredentialSecretStoreUnconfiguredError, CustomCredentialValidationError, listCustomCredentials, resolveCustomCredentialByLabel, validateRepositoryTarget } from "../custom-credentials/index.js";
import { buildSourceControlProviders, pickSourceControlProviderForApi, type LoadSourceControlProviders } from "../source-control/provider-registry.js";
import { inspectSiteKeyMaterial } from "../webhooks/keyring.env.js";
import { siteKeySources, siteKeySourcesForSiteDir } from "../webhooks/site-key-read-bindings.js";
import type { ShareDatabaseSanitizer } from "./share-policy.js";
import type { SiteBackupPlanContent } from "./plan-content.js";
import type { SiteBackupSources } from "./sources.js";
import { TOVU_SITE_BACKUP_POLICY } from "./host-policy.js";

/** The slice of the route-deps bag these tools read. Structural, so this module never imports
 *  `server/routes/types`. */
export interface TovuSiteBackupDeps extends SiteBackupRequestDeps<SiteBackupSources, SiteBackupPlanContent> {
  readonly siteShareBackend?: NonNullable<import("@jini-ai/devops/backup/site/tool-registrations").SiteBackupToolDeps["siteShareBackend"]> &
    Partial<import("@jini-ai/devops/backup/site/share-backend").SiteShareBackend>;
  readonly customCredentialSetRepo: CredentialSetRepoPort<CustomCredentialCategoryId>;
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


/** Bind Tovu's credential stores and trusted provider catalog to Jini's shared backup service.
 *  With {@link TOVU_SITE_BACKUP_POLICY} spread in, this is Tovu's archive format, product text and
 *  site-aware key lookup; reusable mechanics live in Jini. */
export const { planSiteBackup, pushSiteBackup } = createSiteBackupServiceBindings<SiteBackupSources, SiteBackupPlanContent, TovuSiteBackupDeps>({
  ...TOVU_SITE_BACKUP_POLICY,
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
  deps: { CustomCredentialValidationError, normalizeWriteFilePath, validateBranch, validateCommitMessage, buildAuthorizationHeader },
  listCustomCredentials: ({ deps }, input) => listCustomCredentials({ repo: deps.customCredentialSetRepo }, input),
  resolveCustomCredentialByLabel: ({ deps }, input) => resolveCustomCredentialByLabel({ repo: deps.customCredentialSetRepo, sealer: deps.siteAssistantSecretSealer }, input),
  resolveDefaultForSourceControl: ({ deps }, input) => resolveDefaultForSourceControl({ repo: deps.sourceControlCredentialSetRepo!, sealer: deps.siteAssistantSecretSealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, input),
  isSourceControlCredentialSecretStoreUnconfiguredError: (err) => err instanceof SourceControlCredentialSecretStoreUnconfiguredError,
  isCustomCredentialSecretStoreUnconfiguredError: (err) => err instanceof CustomCredentialSecretStoreUnconfiguredError,
  buildSourceControlProviders: ({ deps }) => buildSourceControlProviders({
    load: deps.loadSourceControlProviders,
    workspaceId: deps.workspaceId,
    httpClient: deps.siteBackupHttpClient ?? deps.customCredentialsHttpClient,
    observability: deps.observability,
    ...(deps.siteBackupSleep ? { sleep: deps.siteBackupSleep } : {}),
  }),
  pickSourceControlProviderForApi: ({ providers, baseUrl, noProviderMessage }) => pickSourceControlProviderForApi({ providers, baseUrl }, { noProviderMessage }),
  validateRepositoryTarget,
}, {});
