import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import Database from "better-sqlite3";

import { readTemplate } from "#src/platform/site-dir/read-template";
import { contentKernel } from "../content-kernel.js";
import { prepareContentStore } from "../prepare-content-store.js";
import { openContentDb, type ContentDb } from "../sqlite/content-db.js";
import { copyRowsIntoOlderSchema, migrateToBeforeSiteTitleMarker, readRealJournal, siteTitleMarkerEntry } from "./helpers/pre-site-title-marker-db.js";

/**
 * @file SPEC-050 v0.2.0 REQ-06, NC-3 = A: the schema migration that records which workspace rows
 * existed before `core.site.title` shipped, so exactly those workspaces get pinned to the legacy
 * title. Real migration files through the real product opener (`openContentDb`), against temp-file
 * databases only. `openContentDb` auto-applies migrations, so it is never pointed at a real site.
 */

function tempDbPath(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-title-marker-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "content.db");
}

interface MarkerRow {
  workspace_id: string;
  preserved_at: string | null;
}

function markerRows(db: ContentDb): MarkerRow[] {
  return db.$client
    .prepare("SELECT workspace_id, preserved_at FROM site_title_preexisting_workspaces ORDER BY workspace_id")
    .all() as MarkerRow[];
}

function insertWorkspace(db: ContentDb, id: string): void {
  db.$client
    .prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
    .run(id, `Name of ${id}`, id, "2026-04-06T00:00:00.000Z");
}

test("NC-3 (REQ-06, EC-02): every workspace row present when the migration runs is recorded as pending", async (t) => {
  const dbPath = tempDbPath(t);
  await migrateToBeforeSiteTitleMarker(dbPath, (db) => {
    insertWorkspace(db, "workspace-local");
    insertWorkspace(db, "workspace-second");
  });

  const db = openContentDb({ filePath: dbPath });
  try {
    assert.deepEqual(markerRows(db), [
      { workspace_id: "workspace-local", preserved_at: null },
      { workspace_id: "workspace-second", preserved_at: null },
    ]);
  } finally {
    db.$client.close();
  }
});

test("NC-3 (REQ-06): the marker applies once per database, so a workspace created after it is never recorded", async (t) => {
  const dbPath = tempDbPath(t);
  await migrateToBeforeSiteTitleMarker(dbPath, (db) => insertWorkspace(db, "workspace-local"));

  const first = openContentDb({ filePath: dbPath });
  insertWorkspace(first, "workspace-created-later");
  first.$client.close();

  const second = openContentDb({ filePath: dbPath });
  try {
    assert.deepEqual(markerRows(second), [{ workspace_id: "workspace-local", preserved_at: null }]);
  } finally {
    second.$client.close();
  }
});

test("NC-3 (REQ-05): a fresh database, migrated then seeded the way tovu init does it, records no workspace", async (t) => {
  const dbPath = tempDbPath(t);
  const { seed } = readTemplate({ templateId: "starter" });

  const db = openContentDb({ filePath: dbPath });
  try {
    await prepareContentStore({ kernel: contentKernel({ store: db }) }, { seed });
    const { n } = db.$client.prepare("SELECT count(*) AS n FROM workspaces").get() as { n: number };
    assert.equal(n, 1, "the starter seed inserts its workspace");
    assert.deepEqual(markerRows(db), [], "the seed runs after migrate(), so a new site is never pre-existing");
  } finally {
    db.$client.close();
  }
});

test("the marker migration's journal timestamp is later than every earlier entry's, or drizzle skips it on every existing database", () => {
  // drizzle-orm's SQLite migrator applies an entry only when its `when` is later than the newest
  // applied `created_at`, whatever its hash or index says.
  const journal = readRealJournal();
  const marker = siteTitleMarkerEntry(journal);
  for (const entry of journal.entries.filter((candidate) => candidate.idx < marker.idx)) {
    assert.ok(marker.when > entry.when, `${marker.tag} (when=${marker.when}) must be later than ${entry.tag} (when=${entry.when})`);
  }
});

test("the pre-title fixture refuses journals without the exact marker suffix", () => {
  for (const tag of ["unrelated_migration", "0063_site_title_preexisting_workspaces_backup"]) {
    assert.throws(() => siteTitleMarkerEntry({
      version: "7", dialect: "sqlite",
      entries: [{ idx: 63, version: "6", when: 123, tag, breakpoints: true }],
    }), { name: "Error", message: "no migration tagged *_site_title_preexisting_workspaces in the real journal" });
  }
  assert.throws(() => siteTitleMarkerEntry({ version: "7", dialect: "sqlite", entries: [] }), {
    name: "Error", message: "no migration tagged *_site_title_preexisting_workspaces in the real journal",
  });
});

test("the pre-title fixture accepts an omitted population callback and leaves the marker unapplied", async (t) => {
  const dbPath = tempDbPath(t);
  const last = await migrateToBeforeSiteTitleMarker(dbPath);
  const sqlite = new Database(dbPath, { readonly: true });
  try {
    const journal = readRealJournal();
    const marker = siteTitleMarkerEntry(journal);
    assert.deepEqual(last, journal.entries[journal.entries.indexOf(marker) - 1]);
    assert.deepEqual(sqlite.prepare('SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1').get(), {
      created_at: last.when,
    });
    assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_title_preexisting_workspaces'").all(), []);
    assert.deepEqual(sqlite.prepare("SELECT count(*) AS n FROM workspaces").get(), { n: 0 });
  } finally {
    sqlite.close();
  }
});

test("the pre-title fixture awaits population rejection and closes the callback's database", async (t) => {
  const failure = new Error("async pre-title population failed");
  let populated: ContentDb | undefined;
  await assert.rejects(() => migrateToBeforeSiteTitleMarker(tempDbPath(t), async (db) => {
    populated = db;
    await Promise.resolve();
    throw failure;
  }), failure);
  assert.ok(populated, "the population callback must have run");
  assert.equal(populated.$client.open, false);
});

test("older-schema row copying preserves all shared cells, omits future columns and retains target defaults", async (t) => {
  const target = openContentDb({ filePath: ":memory:" });
  t.after(() => target.$client.close());
  target.$client.exec(`CREATE TABLE fixture_rows (id TEXT PRIMARY KEY, title TEXT, legacy TEXT DEFAULT 'old-default');
    CREATE TABLE fixture_empty (id TEXT PRIMARY KEY);`);
  let populated: ContentDb | undefined;
  await copyRowsIntoOlderSchema({ target, tables: ["fixture_rows", "fixture_empty"], populate: async (current) => {
    populated = current;
    await Promise.resolve();
    current.$client.exec(`CREATE TABLE fixture_rows (id TEXT PRIMARY KEY, title TEXT, future TEXT);
      CREATE TABLE fixture_empty (id TEXT PRIMARY KEY);
      INSERT INTO fixture_rows VALUES ('c', NULL, 'discard-c'), ('a', 'Alpha', 'discard-a'), ('b', '', 'discard-b');`);
  } });
  assert.deepEqual(target.$client.prepare("SELECT * FROM fixture_rows ORDER BY id").all(), [
    { id: "a", title: "Alpha", legacy: "old-default" },
    { id: "b", title: "", legacy: "old-default" },
    { id: "c", title: null, legacy: "old-default" },
  ]);
  assert.deepEqual(target.$client.prepare("SELECT * FROM fixture_empty").all(), []);
  assert.ok(populated);
  assert.equal(populated.$client.open, false);
});

test("older-schema row copying propagates population failure, closes its source and leaves the target unchanged", async (t) => {
  const target = openContentDb({ filePath: ":memory:" });
  t.after(() => target.$client.close());
  target.$client.exec("CREATE TABLE fixture_rows (id TEXT PRIMARY KEY); INSERT INTO fixture_rows VALUES ('keep');");
  const failure = new Error("cannot populate current schema");
  let populated: ContentDb | undefined;
  await assert.rejects(() => copyRowsIntoOlderSchema({ target, tables: ["fixture_rows"], populate: async (current) => {
    populated = current;
    await Promise.resolve();
    throw failure;
  } }), failure);
  assert.deepEqual(target.$client.prepare("SELECT * FROM fixture_rows").all(), [{ id: "keep" }]);
  assert.ok(populated);
  assert.equal(populated.$client.open, false);
});
