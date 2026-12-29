import { openNativeSqlite, sqliteClientOf, type NativeSqliteDatabase, type SqliteConnectionSource } from "./sqlite.js";

/**
 * @file The SQLite reads and writes that keep a disconnected computer disconnected across a restore
 * (`platform/db/sqlite/keep-disconnected-computers.ts` owns the file handling). The SQL lives here,
 * in the storage kernel, because it reads `sqlite_master` and writes with `INSERT OR REPLACE`.
 */

export interface Disconnection { source_installation_id: string; revoked_at: string; note: string | null }

const TABLE = "publish_trust_revocations";

/** False for a database older than the table; its own migrations create it at the next boot. */
function hasTable({ db }: { db: NativeSqliteDatabase }, _optional: Record<string, never> = {}): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE) !== undefined;
}

/** A damaged database must still be restorable, so an unreadable list is reported and skipped. */
export function currentDisconnections({ source }: { source: SqliteConnectionSource }, _optional: Record<string, never> = {}): Disconnection[] {
  try {
    const db = sqliteClientOf({ source });
    if (!hasTable({ db })) return [];
    return db.prepare(`SELECT source_installation_id, revoked_at, note FROM ${TABLE}`).all() as Disconnection[];
  } catch (error) {
    console.warn(`[restore] the list of disconnected computers could not be read, so the restore cannot keep it: ${String(error)}`);
    return [];
  }
}

export function writeDisconnections({ filePath, rows }: { filePath: string; rows: Disconnection[] }, _optional: Record<string, never> = {}): void {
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
