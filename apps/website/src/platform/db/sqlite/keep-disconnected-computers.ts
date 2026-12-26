import { randomBytes } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";

import { openNativeSqlite, type NativeSqliteDatabase } from "../kernel/drivers/sqlite.js";

/**
 * @file A disconnected computer stays disconnected across a restore.
 *
 * The list of disconnected computers lives in `content.db`, the file a restore replaces, so an older
 * restore point would silently let a disconnected computer publish again. The rows of the database
 * being replaced are written into a working copy of the artifact, and that copy is what gets
 * installed: the swap stays one atomic rename, and the artifact itself is never changed.
 */

interface Disconnection { source_installation_id: string; revoked_at: string; note: string | null }

const TABLE = "publish_trust_revocations";

/** False for a database older than the table; its own migrations create it at the next boot. */
function hasTable({ db }: { db: NativeSqliteDatabase }, _optional: Record<string, never> = {}): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE) !== undefined;
}

/** A damaged database must still be restorable, so an unreadable list is reported and skipped. */
function currentDisconnections({ db }: { db: NativeSqliteDatabase }, _optional: Record<string, never> = {}): Disconnection[] {
  try {
    if (!hasTable({ db })) return [];
    return db.prepare(`SELECT source_installation_id, revoked_at, note FROM ${TABLE}`).all() as Disconnection[];
  } catch (error) {
    console.warn(`[restore] the list of disconnected computers could not be read, so the restore cannot keep it: ${String(error)}`);
    return [];
  }
}

function writeDisconnections({ filePath, rows }: { filePath: string; rows: Disconnection[] }, _optional: Record<string, never> = {}): void {
  const db = openNativeSqlite(filePath, {});
  try {
    // A restore point older than the table has nowhere to hold the rows.
    if (!hasTable({ db })) return;
    const upsert = db.prepare(`INSERT OR REPLACE INTO ${TABLE} (source_installation_id, revoked_at, note) VALUES (?, ?, ?)`);
    for (const row of rows) upsert.run(row.source_installation_id, row.revoked_at, row.note);
  } finally {
    // The last connection closing folds its write-ahead log back into the one file that is installed.
    db.close();
  }
}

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
    { live: NativeSqliteDatabase; filePath: string; artifactRef: string; restore: (required: { artifactRef: string }) => Promise<T> },
  _optional: Record<string, never> = {},
): Promise<T> {
  const rows = currentDisconnections({ db: live });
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
