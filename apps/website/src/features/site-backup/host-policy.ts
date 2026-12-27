import type { ShareDatabaseSanitizer } from "./share-policy.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SiteBackupServiceBindings } from "@jini-ai/devops/backup/site/service-bindings";
import { SITE_BACKUP_DATABASE_PATH } from "@jini-ai/devops/backup/site/sources";
import { runtimeSchemaVersion } from "#src/platform/site-dir/index";
import { siteBackupPlanStore, type SiteBackupPlanContent } from "./plan-content.js";
import { readPlannedFile, SITE_BACKUP_MANIFEST_PATH, captureDatabaseSnapshot, checkSiteBackupLimits, collectSiteBackupFiles, type SiteBackupSources } from "./sources.js";
import { requireShareSecretFree } from "./share-file-policy.js";
import { backupPushUploadPolicy, CANCELLED } from "./push-manifest.js";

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

/** Tovu's archive format and product text; reusable mechanics live in Jini. The site-aware key
 * lookup binds with the credential stores in `backup-service.ts`. */
export const TOVU_SITE_BACKUP_POLICY = {
  // Both server compositions supply the request sanitizer. Never process an unfiltered snapshot if a binding is missing.
  siteBackupSanitize: async () => { throw new Error("A database sanitizer is required for backup."); },
  siteBackupPlanStore,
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
} satisfies Pick<SiteBackupServiceBindings<SiteBackupSources, SiteBackupPlanContent>,
  "siteBackupSanitize" | "siteBackupPlanStore"
  | "siteBackupFailureLog" | "siteBackupNow" | "credentialMessages" | "completePlanContent"
  | "siteFolderName" | "readConfigText" | "runtimeSchemaVersion" | "defaultCommitMessage"
  | "manifestName" | "siteBackupDatabasePath" | "captureDatabaseSnapshot" | "collectSiteBackupFiles" | "checkSiteBackupLimits"
  | "readPlannedFile" | "requireShareSecretFree" | "backupPushUploadPolicy" | "cancelled">;
