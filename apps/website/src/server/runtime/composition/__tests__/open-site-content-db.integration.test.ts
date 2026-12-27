import { contentKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

import Database from "better-sqlite3";
import { sqlitePrototype } from "#src/platform/db/kernel/__tests__/sqlite-prototype";

import { beginJournalEntry, ensureMigrationJournal } from "@jini-ai/db/data-modules";
import { snapshotDb } from "@jini-ai/db/data-modules";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { openLegacyContentDb } from "#src/platform/db/migrations/__tests__/legacy-content-db.fixture";
import { CONTENT_MIGRATIONS } from "#src/platform/db/migrations/index";
import { MigrationChecksumError } from "@jini-ai/db/migrate";
import { MIGRATION_BACKUP_PREFIX } from "#src/platform/db/sqlite/content-db";
import { openDatabaseJournalDb } from "#src/platform/db/sqlite/database-journal-db";
import { openSiteContentDb } from "../open-site-content-db.js";

/**
 * @file SPEC-032 AC / ADR-023 §2 — the site opener (`openSiteContentDb`, what `createSiteRouteDeps`
 * opens content.db with) runs boot-time recovery on its fresh connection BEFORE the migration
 * runner, end to end through the real seam, then leaves a migrated, prepared db; the runner's
 * pre-change copy in `ops/` and its retention (R1h).
 */

function tableNames(dbPath: string): string[] {
  const raw = new Database(dbPath, { readonly: true });
  try {
    return (raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((row) => row.name);
  } finally {
    raw.close();
  }
}

test("openSiteContentDb settles a crash-interrupted dataModule attempt without overwriting the file, and logs what it did", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-open-site-content-db-"));
  const dbPath = path.join(dir, "content.db");

  // A prior legacy boot (frozen Drizzle chain, no Tovu ledger or seeded/watermark rows), then a
  // crash mid-DDL. The watermark row after reopening proves the boot carried on to prepare the store.
  closeSqliteConnection({ source: openLegacyContentDb({ filePath: dbPath }) });
  const raw = new Database(dbPath);
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: raw }), dbPath, label: "crashed-plugin" });
  await ensureMigrationJournal({ store: contentKernel({ store: raw }) });
  await beginJournalEntry({ db: contentKernel({ store: raw }), pluginId: "crashed-plugin", snapshotPath: snapshotPath! });
  raw.prepare(`CREATE TABLE "p_crashed_plugin__half_created" (id TEXT PRIMARY KEY)`).run();
  raw.close();

  const log = t.mock.method(console, "error", () => {});
  const db = await openSiteContentDb({ dbPath });
  const journalPhases = db.$client.prepare(`SELECT phase FROM _plugin_migration_journal`).all();
  const watermark = db.$client.prepare(`SELECT id, value FROM database_write_watermark`).all();
  const workspaces = db.$client.prepare(`SELECT slug FROM workspaces`).all();
  closeSqliteConnection({ source: db });

  const tables = tableNames(dbPath);
  assert.ok(tables.includes("p_crashed_plugin__half_created"), "no snapshot is copied over the database");
  assert.deepEqual(journalPhases, [{ phase: "ROLLED_BACK" }]);
  const lines = log.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith("[migration-recovery]"));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /rolled-back: .*'crashed-plugin'.*has no row for this attempt/);
  assert.deepEqual(watermark, [{ id: 1, value: 0 }]);
  assert.deepEqual(workspaces, [{ slug: "local-tovu" }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("openSiteContentDb on a fresh path creates, migrates, seeds once and writes the watermark row", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-open-site-content-db-fresh-"));
  const dbPath = path.join(dir, "content.db");
  closeSqliteConnection({ source: await openSiteContentDb({ dbPath }) });
  const db = await openSiteContentDb({ dbPath });
  try {
    assert.deepEqual(db.$client.prepare(`SELECT count(*) AS n FROM workspaces`).get(), { n: 1 });
    assert.deepEqual(db.$client.prepare(`SELECT id, value FROM database_write_watermark`).all(), [{ id: 1, value: 0 }]);
    const ids = (db.$client.prepare(`SELECT id FROM tovu_migrations ORDER BY id`).all() as Array<{ id: string }>).map((row) => row.id);
    assert.deepEqual(ids, CONTENT_MIGRATIONS.map((step) => step.id), "the runner's ledger");
  } finally {
    closeSqliteConnection({ source: db });
  }
  const ops = path.join(dir, "ops");
  assert.deepEqual(fs.existsSync(ops) ? fs.readdirSync(ops) : [], [], "a new, empty file needs no pre-migration copy");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("openSiteContentDb copies an existing unadopted file to ops/ first and keeps only the newest five copies", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-open-site-content-db-backup-"));
  const dbPath = path.join(dir, "content.db");
  closeSqliteConnection({ source: openLegacyContentDb({ filePath: dbPath }) }); // explicit frozen chain, no ledger: a site before R1h
  const ops = path.join(dir, "ops");
  fs.mkdirSync(ops);
  const older = [1, 2, 3, 4, 5].map((day) => `${MIGRATION_BACKUP_PREFIX}2000-01-0${day}T00-00-00-000Z.db`);
  const oldest = older[0]!;
  for (const name of [...older, `${oldest}-wal`, `${oldest}-shm`]) fs.writeFileSync(path.join(ops, name), "");
  // Pruning must refuse an unreadable journal because its protected copies are unknown.
  const journal = openDatabaseJournalDb({ filePath: path.join(ops, "database-journal.db") });
  try { await journal.ready; } finally { await journal.close(); }

  closeSqliteConnection({ source: await openSiteContentDb({ dbPath }) });
  // A read-only WAL check may leave sidecars beside the newest copy.
  const files = fs.readdirSync(ops);
  const copies = files.filter((name) => name.startsWith(MIGRATION_BACKUP_PREFIX) && name.endsWith(".db"));
  assert.equal(copies.length, 5, `five copies left, got ${copies.join(", ")}`);
  assert.ok(!files.some((name) => name.startsWith(oldest)), "the oldest copy and its -wal/-shm are removed");
  assert.ok(fs.existsSync(path.join(ops, "database-journal.db")), "nothing else in ops/ is touched");
  const newest = copies.find((name) => !older.includes(name))!;
  const copy = new Database(path.join(ops, newest), { readonly: true });
  try {
    assert.deepEqual(copy.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'tovu_migrations'`).get(), { n: 0 }, "the file as it was");
  } finally {
    copy.close();
  }

  closeSqliteConnection({ source: await openSiteContentDb({ dbPath }) });
  assert.deepEqual(
    fs.readdirSync(ops).filter((name) => name.startsWith(MIGRATION_BACKUP_PREFIX) && name.endsWith(".db")),
    copies,
    "an adopted file at head: no new copy"
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("openSiteContentDb closes its connection when a boot step rejects (a checksum mismatch here)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-open-site-content-db-fail-"));
  const dbPath = path.join(dir, "content.db");
  closeSqliteConnection({ source: await openSiteContentDb({ dbPath }) });
  const raw = new Database(dbPath);
  raw.prepare(`UPDATE tovu_migrations SET checksum = ? WHERE id = ?`).run("0".repeat(64), CONTENT_MIGRATIONS[0]!.id);
  raw.close();

  // Every connection opened on the file, caught at its first pragma.
  const opened = new Set<Database.Database>();
  const pragma = sqlitePrototype.pragma;
  mock.method(sqlitePrototype, "pragma", function (this: Database.Database, ...args: Parameters<typeof pragma>) {
    if (this.name === dbPath) opened.add(this);
    return pragma.apply(this, args);
  });
  t.after(() => mock.restoreAll());

  await assert.rejects(openSiteContentDb({ dbPath }), MigrationChecksumError);
  assert.ok(opened.size > 0, "the opener's connection was seen");
  assert.deepEqual([...opened].map((db) => db.open), [...opened].map(() => false), "no connection is left open");
  fs.rmSync(dir, { recursive: true, force: true });
});
