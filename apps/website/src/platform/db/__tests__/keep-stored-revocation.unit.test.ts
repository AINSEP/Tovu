import assert from "node:assert/strict";
import { test } from "node:test";

import { sql } from "kysely";

import { keepStoredRevocation } from "../keep-stored-revocation.js";
import { openMemorySqliteKernel } from "../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../kernel/drivers/pglite.js";

for (const driver of ["sqlite", "pglite"] as const) {
  for (const table of ["sessions", "member_sessions"] as const) {
    test(`${table} [${driver}]: conflict updates keep the first revocation and accept an incoming one only for live sessions`, async t => {
      const kernel = driver === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
      t.after(() => kernel.close());
      await kernel.execute(sql`CREATE TABLE ${sql.table(table)} (id TEXT PRIMARY KEY, revoked_at TEXT, last_seen TEXT NOT NULL)`);
      await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, revoked_at, last_seen) VALUES
        ('live', NULL, 'before'), ('incoming', NULL, 'before'),
        ('stale', '2026-11-17T01:00:00.000Z', 'before'), ('later', '2026-11-17T01:00:00.000Z', 'before')`);
      // Each save must update other fields even when its revocation loses to the stored value.
      await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, revoked_at, last_seen) VALUES
        ('live', NULL, 'after'), ('incoming', '2026-11-17T02:00:00.000Z', 'after'),
        ('stale', NULL, 'after'), ('later', '2026-11-17T03:00:00.000Z', 'after')
        ON CONFLICT (id) DO UPDATE SET revoked_at = ${keepStoredRevocation({ table })}, last_seen = excluded.last_seen`);
      assert.deepEqual(await kernel.query(sql`SELECT id, revoked_at, last_seen FROM ${sql.table(table)} ORDER BY id`), [
        { id: "incoming", revoked_at: "2026-11-17T02:00:00.000Z", last_seen: "after" },
        { id: "later", revoked_at: "2026-11-17T01:00:00.000Z", last_seen: "after" },
        { id: "live", revoked_at: null, last_seen: "after" },
        { id: "stale", revoked_at: "2026-11-17T01:00:00.000Z", last_seen: "after" },
      ]);
      // Explicit optional arguments must produce the same one-way update on a subsequent stale save.
      await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, revoked_at, last_seen)
        VALUES ('incoming', NULL, 'latest') ON CONFLICT (id) DO UPDATE
        SET revoked_at = ${keepStoredRevocation({ table }, {})}, last_seen = excluded.last_seen`);
      assert.deepEqual(await kernel.query(sql`SELECT id, revoked_at, last_seen FROM ${sql.table(table)} WHERE id = 'incoming'`), [
        { id: "incoming", revoked_at: "2026-11-17T02:00:00.000Z", last_seen: "latest" },
      ]);
    });
  }
}
