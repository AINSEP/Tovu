/** Tovu's binding of the stopped-database admission in `@jini-ai/db/sqlite` to its better-sqlite3 opener. */
import { assertSqliteStopped, inspectStoppedSqlite, verifySqliteIntegrity } from "@jini-ai/db/sqlite";
import { openNativeSqlite } from "./drivers/sqlite.js";

/** Refuses unless no process holds the database; see `assertSqliteStopped`. */
export function assertDatabaseStopped({ path }: { path: string }, _options = {}): void {
  assertSqliteStopped({ path, open: openNativeSqlite });
}

/** Strict row counts of a stopped database as JSON; see `inspectStoppedSqlite`. */
export function inspectStoppedDatabase({ path }: { path: string }, optional: { verifyIntegrity?: typeof verifySqliteIntegrity } = {}): string {
  return inspectStoppedSqlite({ path, open: openNativeSqlite }, optional);
}

/** Raw ledger rows of a stopped database, oldest first; open and read errors throw. */
export function readStoppedLedgerRows({ path, table }: { path: string; table: string }, _options = {}): { id: unknown; checksum: unknown }[] {
  const db = openNativeSqlite(path, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT id, checksum FROM "${table}" ORDER BY applied_at, id`).all() as { id: unknown; checksum: unknown }[];
  } finally { db.close(); }
}
