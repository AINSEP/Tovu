import { SiteBackupPlanStore, type SiteBackupPlan as JiniSiteBackupPlan } from "@jini-ai/devops/backup/plan-store";

import type { PlannedDiskFile } from "@jini-ai/devops/backup/site/sources";
import type { SiteBackupRepositoryPlanContent } from "@jini-ai/devops/backup/site/backup-service";

/** Everything `site_backup_push` needs from the plan, so it never re-derives what the human saw. */
interface SiteBackupCommonContent extends Pick<SiteBackupRepositoryPlanContent,
  "credentialWarnings" | "include" | "skipped" | "scopeNotes" | "totalBytes" | "createdAt"> {
  /** `null` when the database scope is off. */
  readonly database: { readonly bytes: Buffer; readonly watermarkAtCapture: number } | null;
  readonly site: { readonly name: string; readonly folderName: string; readonly copyId?: string };
  readonly schema: { readonly index: number; readonly tag: string };
  readonly tovuVersion: string;
}

/** Repository plans keep the reviewed branch/tip/tree for the non-force push; ZIPs need no git state. */
export interface SiteBackupPlanContent extends SiteBackupCommonContent, Pick<SiteBackupRepositoryPlanContent,
  "credentialLabel" | "owner" | "repo" | "folder" | "commitMessage" | "repository" | "files"> {
  readonly target?: { readonly kind: "repository" };
}

export interface SiteSharePlanContent extends SiteBackupCommonContent {
  /** Object-storage media is buffered separately. This list contains reviewed disk files only. */
  readonly files: readonly PlannedDiskFile[];
  readonly notices?: readonly string[];
  readonly encryptedKeys?: typeof import("@jini-ai/devops/backup/site/saved-keys-port").ENCRYPTED_KEYS_DESCRIPTOR;
  readonly sealedPassword?: import("@jini-ai/core/contracts/vault").SealedSecret;

  readonly target: { readonly kind: "zip" };
  readonly profile: "share";
  readonly media?: readonly import("@jini-ai/devops/backup/site/archive-manifest").ArchiveMedia[];
  readonly plugins?: readonly import("@jini-ai/devops/backup/site/archive-manifest").ArchivePlugin[];
  readonly bufferedFiles?: readonly { readonly path: string; readonly content: Buffer }[];
  readonly staticSite?: import("@jini-ai/devops/backup/site/static-copy").StaticSiteMetadata;
  readonly staticSiteOmitted?: string;
}

export type SiteBackupPlan = JiniSiteBackupPlan<SiteBackupPlanContent>;

/** The process-wide store the tools use unless a test injects its own. */
export const siteBackupPlanStore = new SiteBackupPlanStore<SiteBackupPlanContent>({});
