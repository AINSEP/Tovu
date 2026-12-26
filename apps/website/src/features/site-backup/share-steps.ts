import { createShareSteps } from "@jini-ai/devops/backup/site/share-preparation-steps";
import { MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import { captureDatabaseSnapshot, collectSiteBackupFiles, readPlannedFile, type SiteBackupSources } from "./sources.js";
import { type CollectedSiteBackupFiles, type PlannedDiskFile, type SiteBackupInclude } from "@jini-ai/devops/backup/site/sources";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { checkShareLimits } from "./share-policy.js";

/** Tovu's share caps and their wording, the site file walker and the snapshot reader, bound into Jini's share steps. */
function createSteps(checkLimits: typeof checkShareLimits) {
  return createShareSteps<SiteBackupSources, SiteBackupInclude, PlannedDiskFile, CollectedSiteBackupFiles>({
    limits: { maxExpandedBytes: SHARE_LIMITS.maxExpandedBytes, maxManifestBytes: SHARE_LIMITS.maxManifestBytes, maxDocumentBytes: MAX_DOCUMENT_BYTES },
    messages: {
      settingsTooLarge: ({ path }) => `Share settings '${path}' exceeds 2 MiB.`,
      invalidDocument: "Library document blobs must be non-empty and at most 100 MiB; nothing was shared.",
    },
    checkShareLimits: checkLimits,
    captureDatabaseSnapshot,
    collectFiles: collectSiteBackupFiles,
    readPlannedFile,
  });
}

// The blob probe has no filename. Document probes already enforce the Library limit before
// fetching bytes. The final named entry still passes through the full archive ledger.
const ordinary = createSteps(checkShareLimits);
const documents = createSteps(input => checkShareLimits(input, { documentProbe: true }));
export const shareSteps: typeof ordinary = {
  ...ordinary,
  reportedBlobSize: input => (input.document ? documents : ordinary).reportedBlobSize(input),
};
