/** The statement-level driver port Jini's SQLite trace plugin takes, over Tovu's opener. */
import { openSqliteDatabase } from "./sqlite-driver.js";

type Statement = { sql: string; params?: readonly (string | number | bigint | null | Uint8Array)[] };

/** The generic statement signature keeps the reader's variadic SQLite bindings available. */
export function openReadonlySqliteStatements({ path }: { path: string }, _options = {}) {
  const db = openSqliteDatabase(path, { readonly: true, fileMustExist: true });
  return { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare<unknown[], unknown>(sql), close: () => db.close() };
}

/** Table names of an existing file, read without being able to change it. */
export function sqliteTableNames({ path }: { path: string }, _options = {}): Set<string> {
  const db = openSqliteDatabase(path, { readonly: true, fileMustExist: true });
  try {
    return new Set(db.prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  } finally { db.close(); }
}

/** A migration awaits its work, and the synchronous driver's transaction wrapper rejects promises. */
export function openSqliteStatementDriver({ path }: { path: string }, _options = {}) {
  const db = openSqliteDatabase(path);
  return {
    exec({ sql }: Statement) { db.exec(sql); },
    run: ({ sql, params = [] }: Statement) => db.prepare(sql).run(...params).changes,
    query: ({ sql, params = [] }: Statement) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    async transaction<T>({ work }: { work: () => T | Promise<T> }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.inTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    close() { if (db.open) db.close(); },
  };
}
