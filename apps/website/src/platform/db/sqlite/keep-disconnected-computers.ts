import { randomBytes } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";

import { currentDisconnections, writeDisconnections } from "../kernel/drivers/sqlite-disconnections.js";
import type { SqliteConnectionSource } from "../kernel/drivers/sqlite.js";

/**
 * @file A disconnected computer stays disconnected across a restore.
 *
 * The list of disconnected computers lives in `content.db`, the file a restore replaces, so an older
 * restore point would silently let a disconnected computer publish again. The rows of the database
 * being replaced are written into a working copy of the artifact, and that copy is what gets
 * installed: the swap stays one atomic rename, and the artifact itself is never changed.
 */

/**
 * Runs `restore` against the artifact, or against a copy of it that also holds `live`'s
 * disconnected computers.
 *
 * @param required.live - The connection on the database about to be replaced.
 * @param required.filePath - That database's path; the working copy is made beside it.
 * @complexity O(artifact size + disconnected computers): at most one extra file copy.
 */
export async function restoreKeepingDisconnections<T>(
  { live, filePath, artifactRef, restore }:
    { live: SqliteConnectionSource; filePath: string; artifactRef: string; restore: (required: { artifactRef: string }) => Promise<T> },
  _optional: Record<string, never> = {},
): Promise<T> {
  const rows = currentDisconnections({ source: live });
  if (rows.length === 0) return restore({ artifactRef });
  const prepared = path.join(path.dirname(filePath), `.${path.basename(filePath)}.keeping-${randomBytes(6).toString("hex")}`);
  try {
    await copyFile(artifactRef, prepared);
    writeDisconnections({ filePath: prepared, rows });
    return await restore({ artifactRef: prepared });
  } finally {
    await Promise.all(["", "-wal", "-shm"].map(suffix => rm(`${prepared}${suffix}`, { force: true })));
  }
}
