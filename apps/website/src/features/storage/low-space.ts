/**
 * @file The early low-disk warning on the storage report. A full volume stops publishing and backups,
 * which both copy the database first, so the owner is told while there is still room to act.
 * It only adds a field to the report: nothing is refused or cleaned because of it.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { statfs } from "node:fs/promises";
import type { SiteStorageReport } from "./measure.js";

/** A tenth of a large disk is far from full, so the "tenth left" rule stops counting here. */
const LOW_SPACE_CEILING_BYTES = 1024 ** 3;

type VolumeStat = (path: string) => Promise<{ bsize: number; blocks: number; bavail: number }>;

/**
 * Adds `lowSpace` when the free space is below the content database's size, or below a tenth of the
 * volume (at most 1 GiB). A volume that cannot be read leaves the report as it was.
 * @complexity O(databases); one filesystem stat.
 */
export async function withLowSpaceWarning(
  { report }: { report: SiteStorageReport },
  { stat = statfs }: { stat?: VolumeStat } = {},
): Promise<SiteStorageReport> {
  // A warning must never be what makes the storage report fail.
  const volume = await orFallback({ work: () => stat(report.siteDir), fallback: undefined, step: "storage free-space probe" });
  if (volume === undefined) return report;
  const freeBytes = volume.bavail * volume.bsize;
  const databaseBytes = report.databases.find(database => database.category === "content-database")?.mainBytes ?? 0;
  const tenth = Math.min((volume.blocks * volume.bsize) / 10, LOW_SPACE_CEILING_BYTES);
  return freeBytes < Math.max(databaseBytes, tenth) ? { ...report, lowSpace: { freeBytes } } : report;
}
