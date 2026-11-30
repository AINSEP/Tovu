import "../helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import Database from "better-sqlite3";
import { beginJournalEntry, ensureMigrationJournal, snapshotDb } from "@jini-ai/db/data-modules";
import { contentKernel } from "#src/platform/db/content-kernel";
import { CONTENT_MIGRATIONS } from "#src/platform/db/migrations/index";
import { openLegacyContentDb } from "#src/platform/db/migrations/__tests__/legacy-content-db.fixture";
import { openRecoverableContentDb } from "#src/server/runtime/composition/open-site-content-db";
import { bootSiteDir as composedBootSiteDir } from "#src/server/runtime/composition/site-dir";
import { bootSiteDir, closeSiteDirBoot } from "../../boot-site-dir.js";
import { SiteCorruptError } from "../../errors.js";
import type { BootSiteDirDeps } from "../../ports.js";
import { runtimeSchemaVersion } from "../../schema-guard.js";

/** CR-R03 / ADR-023 §2: real snapshot recovery before folder migration, without a server. */
async function interruptedSite({ t }: { t: TestContext }, _optional = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-folder-recovery-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "content.db");
  const db = openLegacyContentDb({ filePath: dbPath });
  t.after(() => { if (db.$client.open) db.$client.close(); });
  // The frozen schema predates optimistic-concurrency columns in today's Drizzle view.
  db.$client.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
    .run("recovered-workspace", "Recovered", "recovered", "2026-01-01");
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "interrupted-plugin" });
  assert.ok(snapshotPath);
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "interrupted-plugin", snapshotPath });
  db.$client.exec('CREATE TABLE "p_interrupted__partial" (id TEXT PRIMARY KEY)');
  db.$client.close();
  const runtime = runtimeSchemaVersion();
  const metaPath = path.join(dir, ".site-meta.json");
  const metaBytes = JSON.stringify({ siteId: "recovery-site", templateId: "starter", templateVersion: "1.0.0",
    schemaVersion: runtime.index - 1, schemaTag: "older", createdAt: "2026-01-01" });
  fs.writeFileSync(metaPath, metaBytes);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "Recovery fixture" }));
  return { dir, dbPath, snapshotPath, metaPath, metaBytes };
}

function tableExists({ db, name }: { db: Database.Database; name: string }, _optional = {}): boolean {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function recoveryDeps({ t, opened }: { t: TestContext; opened: Database.Database[] },
  { failReopen, failReopenSetup }: { failReopen?: Error; failReopenSetup?: Error } = {}): BootSiteDirDeps {
  return {
    openRecoverableContentDb: ({ dbPath }) => openRecoverableContentDb({ dbPath }, { open: (file, options) => {
      if (opened.length > 0) {
        assert.equal(opened[0]!.open, false, "close the interrupted connection before reopening");
        if (failReopen) throw failReopen;
      }
      const db = new Database(file, options);
      opened.push(db);
      t.after(() => { if (db.open) db.close(); });
      if (opened.length === 2) {
        assert.equal(tableExists({ db, name: "p_interrupted__partial" }), false, "restore before reopening");
        assert.equal(tableExists({ db, name: "tovu_migrations" }), false, "recovery must precede migrations");
        if (failReopenSetup) t.mock.method(db, "pragma", () => { throw failReopenSetup; });
      }
      return db;
    } }),
    runBootDataRepairs: async () => {},
    normalizeSiteVaultAtBoot: async () => {},
    openSiteStore: async () => assert.fail("SQLite folder boot must use the recovery port"),
  };
}

function assertUnmigrated({ dbPath }: { dbPath: string }, _optional = {}) {
  const db = new Database(dbPath, { readonly: true });
  try {
    assert.equal(tableExists({ db, name: "tovu_migrations" }), false);
    assert.deepEqual(db.prepare("SELECT id, value FROM database_write_watermark").all(), [], "no preparation before recovery succeeds");
  } finally { db.close(); }
}

test("CR-R03: composed folder boot restores interrupted DDL before migration and stamps the restored site", async (t) => {
  const site = await interruptedSite({ t });
  const result = await composedBootSiteDir({ dir: site.dir });
  try {
    assert.ok(result.db);
    assert.equal(result.workspaceId, "recovered-workspace");
    const db = result.db.$client;
    assert.equal(tableExists({ db, name: "p_interrupted__partial" }), false);
    assert.equal(tableExists({ db, name: "_plugin_migration_journal" }), false);
    assert.deepEqual(db.prepare("SELECT id FROM workspaces").all(), [{ id: "recovered-workspace" }], "folder boot must not demo-seed");
    assert.deepEqual(db.prepare("SELECT id FROM tovu_migrations ORDER BY id").all(), CONTENT_MIGRATIONS.map(step => ({ id: step.id })));
    assert.deepEqual(db.prepare("SELECT id, value FROM database_write_watermark").all(), [{ id: 1, value: 0 }]);
    const meta = JSON.parse(fs.readFileSync(site.metaPath, "utf8"));
    const runtime = runtimeSchemaVersion();
    assert.deepEqual([meta.schemaVersion, meta.schemaTag], [runtime.index, runtime.tag]);
  } finally { await closeSiteDirBoot(result); }
});

test("CR-R03: folder boot uses the reopened handle and closes it on shutdown", async (t) => {
  const site = await interruptedSite({ t });
  const opened: Database.Database[] = [];
  const result = await bootSiteDir({ dir: site.dir, deps: recoveryDeps({ t, opened }) });
  try {
    assert.ok(result.db);
    assert.equal(opened.length, 2);
    assert.equal(result.db.$client, opened[1]);
    assert.equal(opened[1]!.open, true);
    assert.equal(result.workspaceId, "recovered-workspace");
  } finally { await closeSiteDirBoot(result); }
  assert.deepEqual(opened.map(db => db.open), [false, false]);
});

for (const failure of ["missing snapshot", "journal scan", "reopen", "reopen setup"] as const) {
  test(`CR-R03: ${failure} failure refuses before migration, stamp and vault effects and closes connections`, async (t) => {
    const site = await interruptedSite({ t });
    if (failure === "missing snapshot") fs.unlinkSync(site.snapshotPath);
    if (failure === "journal scan") {
      const db = new Database(site.dbPath);
      try { db.exec("ALTER TABLE _plugin_migration_journal RENAME COLUMN phase TO broken_phase"); }
      finally { db.close(); }
    }
    const opened: Database.Database[] = [];
    const deps = recoveryDeps({ t, opened }, {
      failReopen: failure === "reopen" ? new Error("fixture reopen refused") : undefined,
      failReopenSetup: failure === "reopen setup" ? new Error("fixture reopened pragma refused") : undefined,
    });
    deps.runBootDataRepairs = async () => assert.fail("recovery failure must prevent repairs");
    deps.normalizeSiteVaultAtBoot = async () => assert.fail("recovery failure must prevent normalization");
    await assert.rejects(bootSiteDir({ dir: site.dir, deps }), SiteCorruptError);
    assert.equal(opened.length, failure === "reopen setup" ? 2 : 1);
    assert.ok(opened.every(db => !db.open), "all native handles, including a partially initialized reopen, must close");
    assert.equal(fs.readFileSync(site.metaPath, "utf8"), site.metaBytes);
    assertUnmigrated(site);
  });
}

test("CR-R03: a repair failure after recovery closes the reopened handle and leaves the stamp unchanged", async (t) => {
  const site = await interruptedSite({ t });
  const opened: Database.Database[] = [];
  const deps = recoveryDeps({ t, opened });
  const failure = new Error("fixture repair refused");
  deps.runBootDataRepairs = async () => { throw failure; };
  deps.normalizeSiteVaultAtBoot = async () => assert.fail("failed preparation must prevent normalization");
  await assert.rejects(bootSiteDir({ dir: site.dir, deps }), error => error === failure);
  assert.equal(opened.length, 2);
  assert.deepEqual(opened.map(db => db.open), [false, false]);
  assert.equal(fs.readFileSync(site.metaPath, "utf8"), site.metaBytes);
});

for (const guard of ["newer", "divergent"] as const) {
  test(`CR-R03: ${guard} schema refuses before the recovery port opens anything`, async (t) => {
    const site = await interruptedSite({ t });
    const runtime = runtimeSchemaVersion();
    const meta = JSON.parse(site.metaBytes);
    fs.writeFileSync(site.metaPath, JSON.stringify({ ...meta,
      schemaVersion: guard === "newer" ? runtime.index + 1 : runtime.index, schemaTag: "foreign-lineage" }));
    const opened: Database.Database[] = [];
    const deps = recoveryDeps({ t, opened });
    deps.openRecoverableContentDb = async () => assert.fail("guard must precede recovery and all database effects");
    await assert.rejects(bootSiteDir({ dir: site.dir, deps }), { name: "SiteNewerThanRuntimeError" });
    assert.deepEqual(opened, []);
    assertUnmigrated(site);
  });
}
