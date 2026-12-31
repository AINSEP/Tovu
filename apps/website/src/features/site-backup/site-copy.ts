import type { SiteImportView } from "@jini-ai/core/contracts/site/site-import-history";
import { readStagedSiteCopyId } from "@jini-ai/devops/backup/site/import-restore";
import { createNodeAtomicFilesystem, writeFileAtomic } from "@jini-ai/platform/fs";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { existingCopyId } from "#src/platform/site-dir/shared-site-id";
import { candidateSiteDirs, readSiteCandidate } from "#src/platform/site-dir/site-registry";
import type { SitesWorkspace } from "#src/platform/site-dir/sites-home";

export interface CopyMatch {
  siteId: string;
  name: string;
}
export interface CopyChoices {
  matches: CopyMatch[];
  choices: readonly ["update", "new"];
}
export type CopyImportView = SiteImportView & Partial<CopyChoices>;

/** Read only candidate markers. listSites would also update the desktop catalog. */
export async function matchingSites(workspace: SitesWorkspace, root: string): Promise<CopyMatch[]> {
  const source = readStagedSiteCopyId({ root });
  if (!source) return [];
  const found = new Map<string, CopyMatch>();
  for (const dir of candidateSiteDirs({ workspace })) {
    const site = readSiteCandidate({ dir });
    if (!site) continue;
    if (await existingCopyId(dir, site.meta.sharedSiteId) !== source) continue;
    found.set(realpathSync(dir), { siteId: site.meta.siteId, name: site.config.name });
  }
  return [...found.values()];
}

/** Called inside the existing creation lock, before the fresh folder has a commit marker.
 * Recheck here because another import can have finished since the preview. */
export async function forkMatchingImport(workspace: SitesWorkspace, root: string, dir: string): Promise<boolean> {
  if (!(await matchingSites(workspace, root)).length) return false;
  writeFileAtomic({ filePath: join(dir, ".site-copy-id"), content: randomUUID(), fs: createNodeAtomicFilesystem({}, {}) }, { refuseSymlink: true });
  return true;
}
