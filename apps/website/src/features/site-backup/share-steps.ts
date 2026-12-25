import { createShareSteps } from "@jini-ai/devops/backup/site/share-preparation-steps";
import { captureDatabaseSnapshot, collectSiteBackupFiles, readPlannedFile, type SiteBackupSources } from "./sources.js";
import { type CollectedSiteBackupFiles, type PlannedDiskFile, type SiteBackupInclude } from "@jini-ai/devops/backup/site/sources";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { checkShareLimits } from "./share-policy.js";

/** Tovu's share caps and their wording, the site file walker and the snapshot reader, bound into Jini's share steps. */
export const shareSteps = createShareSteps<SiteBackupSources, SiteBackupInclude, PlannedDiskFile, CollectedSiteBackupFiles>({
  limits: { maxExpandedBytes: SHARE_LIMITS.maxExpandedBytes, maxManifestBytes: SHARE_LIMITS.maxManifestBytes, maxDocumentBytes: SHARE_LIMITS.maxFileBytes },
  messages: {
    settingsTooLarge: ({ path }) => `Share settings '${path}' exceeds 2 MiB.`,
    invalidDocument: `A Library document is empty or exceeds ${SHARE_LIMITS.maxFileBytes / (1024 * 1024)} MiB. Remove or replace it, then share the site again.`,
  },
  checkShareLimits,
  captureDatabaseSnapshot,
  collectFiles: collectSiteBackupFiles,
  readPlannedFile,
});
