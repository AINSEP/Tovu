import { updateProjectsFile, type BeforeAddedRows, type WritableTrackedRow } from "../tracked-sites.ts";

/** Replace fixture rows through the real locked writer so persistence and admission checks stay exercised. */
export function writeTrackedSites(
  { projectsPath, rows, beforeAddedRows }: { projectsPath: string; rows: WritableTrackedRow[]; beforeAddedRows: BeforeAddedRows },
  { dismissed }: { dismissed?: string[] } = {},
): void {
  updateProjectsFile({ projectsPath, beforeAddedRows, change: (current) => ({ rows, dismissed: dismissed ?? current.dismissed }) });
}
