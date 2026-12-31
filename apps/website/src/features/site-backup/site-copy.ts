import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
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
  /** The site this process serves: the only match its own session may update. */
  current?: true;
}
export interface CopyChoices {
  matches: CopyMatch[];
  choices: readonly ["update", "new"];
}
export type CopyImportView = SiteImportView & Partial<CopyChoices>;

type Reporter = Pick<ErrorReporter, "record">;

async function candidateId(dir: string, marker: string | undefined, reporter: Reporter) {
  try {
    return await existingCopyId(dir, marker);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const error = new Error(`Skipped site ${dir}: ${reason}`, { cause });
    reporter.record({ error, operation: "site.import.match", step: "Read candidate website ID" });
    return undefined;
  }
}

/** Read only candidate markers. listSites would also update the desktop catalog.
 * `servedDir` marks the match that this process serves; a one-shot command serves none. */
export async function matchingSites(workspace: SitesWorkspace, root: string, reporter: Reporter, servedDir?: string): Promise<CopyMatch[]> {
  const source = readStagedSiteCopyId({ root });
  if (!source) return [];
  const served = servedDir === undefined ? undefined : realpathSync(servedDir);
  const found = new Map<string, CopyMatch>();
  for (const dir of candidateSiteDirs({ workspace })) {
    const site = readSiteCandidate({ dir });
    if (!site) continue;
    if (await candidateId(dir, site.meta.sharedSiteId, reporter) !== source) continue;
    const path = realpathSync(dir);
    found.set(path, { siteId: site.meta.siteId, name: site.config.name, ...(path === served ? { current: true } : {}) });
  }
  return [...found.values()];
}

/** Called inside the existing creation lock, before the fresh folder has a commit marker.
 * Recheck here because another import can have finished since the preview. */
export async function forkMatchingImport(workspace: SitesWorkspace, root: string, dir: string, reporter: Reporter): Promise<boolean> {
  if (!(await matchingSites(workspace, root, reporter)).length) return false;
  writeFileAtomic({ filePath: join(dir, ".site-copy-id"), content: randomUUID(), fs: createNodeAtomicFilesystem({}, {}) }, { refuseSymlink: true });
  return true;
}
