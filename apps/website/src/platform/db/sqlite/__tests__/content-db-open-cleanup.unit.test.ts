import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { openSqliteContentConnection } from "../content-db.js";

/** CR-R03: a failed initial/recovery open must not leak a native handle during PRAGMA setup. */
for (const failedPragma of ["journal_mode = WAL", "foreign_keys = ON", "busy_timeout = 5000"]) {
  test(`content connection closes when ${failedPragma} setup fails`, (t) => {
    const db = new Database(":memory:");
    t.after(() => { if (db.open) db.close(); });
    const failure = new Error(`fixture pragma refused: ${failedPragma}`);
    const pragma = db.pragma.bind(db);
    t.mock.method(db, "pragma", (...args: Parameters<typeof db.pragma>) => {
      if (args[0] === failedPragma) throw failure;
      return pragma(...args);
    });
    assert.throws(() => openSqliteContentConnection({ filePath: ":memory:" }, { open: () => db }), error => error === failure);
    assert.equal(db.open, false, "a handle not returned to the caller must be closed by the opener");
  });
}
