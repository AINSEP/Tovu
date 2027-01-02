import { openNativeSqlite, type NativeSqliteDatabase } from "../kernel/drivers/sqlite.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// The site database is itself replaceable. Keep the supervisor's decisions on the persistent site volume.
export function maintenanceState<T>(root: string, key: string) {
  const file = join(root, "maintenance.sqlite");
  function access<R>(work: (db: NativeSqliteDatabase) => R) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = openNativeSqlite(file);
    try {
      db.exec("CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, body TEXT NOT NULL)");
      return work(db);
    } finally { db.close(); }
  }
  function read(db: NativeSqliteDatabase): T | undefined {
    const body = db.prepare("SELECT body FROM state WHERE name=?").pluck().get(key);
    return typeof body === "string" ? JSON.parse(body) as T : undefined;
  }
  return {
    read: () => access(read),
    change: (edit: (current: T | undefined) => T) => access(db => db.transaction(() => {
      const next = edit(read(db));
      db.prepare("INSERT OR REPLACE INTO state VALUES (?,?)").run(key, JSON.stringify(next));
      return next;
    }).immediate()),
  };
}
