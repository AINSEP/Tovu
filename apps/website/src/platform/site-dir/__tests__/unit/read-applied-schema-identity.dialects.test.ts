import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { sql } from "kysely";

import { openPgliteKernel } from "#src/platform/db/kernel/drivers/pglite";
import { sqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { CONTENT_MIGRATIONS } from "#src/platform/db/migrations/index";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { runtimeSchemaVersion } from "../../schema-guard.js";
import { readAppliedSchemaIdentity, readAppliedSchemaIdentityOfFile } from "../../read-applied-schema-identity.js";

/**
 * @file Current identity reads `tovu_migrations` on both dialects. Pre-adoption SQLite and the
 * file wrapper's compatibility stamp read the frozen Drizzle journal. Temp fixtures only.
 */

const pg = openPgliteKernel<unknown>();
after(async () => {
  await pg.close();
});

test("sqlite: current identity reports the content head; the file wrapper retains the legacy stamp", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-applied-identity-"));
  const dbPath = path.join(dir, "content.db");
  const db = openContentDb({ filePath: dbPath });
  const runtime = runtimeSchemaVersion();
  try {
    assert.deepEqual(await readAppliedSchemaIdentity(sqliteKernel({ source: db })), { idx: CONTENT_MIGRATIONS.length - 1, tag: CONTENT_MIGRATIONS.at(-1)!.id });
    assert.deepEqual(await readAppliedSchemaIdentity(sqliteKernel({ source: db }), { identity: "legacy-stamp" }), { idx: runtime.index, tag: runtime.tag });
  } finally {
    closeSqliteConnection({ source: db });
  }
  assert.deepEqual(await readAppliedSchemaIdentityOfFile({ dbPath }), { idx: runtime.index, tag: runtime.tag });
});

test("sqlite: no ledger is 'none'; a latest created_at the journal lacks is 'diverged'", async () => {
  const db = openContentDb({ filePath: ":memory:" });
  try {
    const kernel = sqliteKernel({ source: db });
    // Model a pre-adoption file; adopted databases deliberately ignore the frozen ledger.
    await kernel.execute(sql`DROP TABLE tovu_migrations`);
    await kernel.execute(sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('x', 9999999999999)`);
    assert.equal(await readAppliedSchemaIdentity(kernel), "diverged");
    await kernel.execute(sql`DROP TABLE __drizzle_migrations`);
    assert.equal(await readAppliedSchemaIdentity(kernel), "none");
  } finally {
    closeSqliteConnection({ source: db });
  }
});

test("sqlite: an existing empty ledger is none through both kernel and file readers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-empty-ledger-"));
  const dbPath = path.join(dir, "content.db");
  const db = openContentDb({ filePath: dbPath });
  try {
    db.$client.exec("DROP TABLE tovu_migrations");
    db.$client.exec("DELETE FROM __drizzle_migrations");
    assert.equal(await readAppliedSchemaIdentity(sqliteKernel({ source: db })), "none");
    assert.equal(await readAppliedSchemaIdentityOfFile({ dbPath }), "none");
  } finally {
    closeSqliteConnection({ source: db });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("postgres: reads the tovu_migrations head — none, known, then diverged", async () => {
  assert.equal(await readAppliedSchemaIdentity(pg), "none");
  await pg.execute(sql`CREATE TABLE tovu_migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at text NOT NULL)`);
  assert.equal(await readAppliedSchemaIdentity(pg), "none");
  const head = CONTENT_MIGRATIONS[0].id;
  await pg.execute(sql`INSERT INTO tovu_migrations VALUES (${head}, 'c', 'now')`);
  assert.deepEqual(await readAppliedSchemaIdentity(pg), { idx: 0, tag: head });
  const later = CONTENT_MIGRATIONS[2].id;
  await pg.execute(sql`INSERT INTO tovu_migrations VALUES (${later}, 'c', 'earlier-time')`);
  await pg.execute(sql`INSERT INTO tovu_migrations VALUES (${CONTENT_MIGRATIONS[1].id}, 'c', 'later-time')`);
  assert.deepEqual(await readAppliedSchemaIdentity(pg), { idx: 2, tag: later });
  await pg.execute(sql`INSERT INTO tovu_migrations VALUES ('9999_from_a_newer_tovu', 'c', 'now')`);
  assert.equal(await readAppliedSchemaIdentity(pg), "diverged");
});
