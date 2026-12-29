import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { createCopyCoordinator } from "@jini-ai/db/sqlite";
import { processCopyCoordinator, sqliteCopyPorts } from "../copy-coordinator.js";
import { migrateSqliteContentFile, openContentDb, siteMigrationCopyPorts } from "../content-db.js";
import { openNativeSqlite, type NativeSqliteDatabase } from "../../kernel/drivers/sqlite.js";
import { testCopyPorts } from "./helpers/copy-ports.js";

function fixture(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migration-backup-policy-"));
  const file = path.join(dir, "content.db");
  const db = openContentDb({ filePath: file });
  // Restore the actual pre-0037 state, so boot must run a real pending migration.
  db.$client.exec("ALTER TABLE media DROP COLUMN source_metadata_json; DELETE FROM tovu_migrations WHERE id = '0037_media_source_metadata'");
  t.after(() => { db.$client.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, file, db };
}

for (const backupCount of [7, 26]) {
  test(`migration keeps the five newest copies after starting with ${backupCount} backups`, async t => {
    const { dir, file, db } = fixture(t);
    const ops = path.join(dir, "ops");
    fs.mkdirSync(ops);
    const backups = Array.from({ length: backupCount }, (_, index) =>
      `pre-migrations-2000-01-${String(index + 1).padStart(2, "0")}T00-00-00-000Z.db`);
    for (const name of backups) fs.writeFileSync(path.join(ops, name), "COPY");
    const foreign = ["pre-migrations-personal.db", `${backups[0]}.notes`, "other.db"];
    const sidecars = [`${backups[0]}-wal`, `${backups[0]}-shm`];
    for (const name of sidecars) fs.writeFileSync(path.join(ops, name), "SIDECAR");
    for (const name of foreign) fs.writeFileSync(path.join(ops, name), "FOREIGN");
    const outside = path.join(dir, backups[0]);
    fs.writeFileSync(outside, "OUTSIDE");

    await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) });

    // Checking the new copy opens it, and SQLite may leave that copy's own -wal and -shm files beside it.
    const isSidecar = (name: string) => /\.db-(?:wal|shm)$/.test(name);
    const present = fs.readdirSync(ops).filter(name => !foreign.includes(name)).sort();
    const retained = present.filter(name => !isSidecar(name));
    const written = retained.at(-1);
    assert.ok(written);
    assert.match(written, /^pre-migrations-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);
    assert.ok(!backups.includes(written));
    assert.deepEqual(retained, [...backups.slice(-4), written]);
    for (const name of sidecars) assert.equal(fs.existsSync(path.join(ops, name)), false);
    assert.deepEqual(present.filter(name => isSidecar(name) && !name.startsWith(written)), []);
    for (const name of foreign) assert.equal(fs.readFileSync(path.join(ops, name), "utf8"), "FOREIGN");
    assert.equal(fs.readFileSync(outside, "utf8"), "OUTSIDE");
  });
}

test("boot warns and applies pending migrations without a backup when disk is low", async t => {
  const { dir, file, db } = fixture(t);
  const actual = await fsp.statfs(dir);
  t.mock.method(fsp, "statfs", async () => ({ ...actual, bavail: 0 }));
  const warnings = t.mock.method(console, "warn", () => {});
  const report = await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) });
  assert.ok(report.applied.includes("0037_media_source_metadata"));
  assert.ok(warnings.mock.calls.some(c => String(c.arguments[0]).includes("disk is almost full")));
  assert.deepEqual(fs.readdirSync(path.join(dir, "ops")).filter(n => n.startsWith("pre-migrations-")), []);
});

test("SQLite running out of space mid-copy warns, removes the partial copy, and still migrates", async t => {
  const { dir, file, db } = fixture(t);
  t.mock.method(db.$client, "backup", async (target: string) => {
    fs.writeFileSync(target, "PARTIAL");
    throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
  });
  const warnings = t.mock.method(console, "warn", () => {});
  const report = await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) });
  assert.ok(report.applied.includes("0037_media_source_metadata"));
  assert.ok(warnings.mock.calls.some(c => String(c.arguments[0]).includes("database or disk is full")));
  assert.deepEqual(fs.readdirSync(path.join(dir, "ops")).filter(n => n.startsWith("pre-migrations-")), []);
});

test("a successful backup is pruned even if the following migration fails", async t => {
  const { dir, file, db } = fixture(t);
  db.$client.exec("ALTER TABLE media ADD COLUMN source_metadata_json text");
  const ops = path.join(dir, "ops");
  fs.mkdirSync(ops);
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(ops, `pre-migrations-2000-01-0${i}T00-00-00-000Z.db`), "COPY");
  await assert.rejects(migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) }), /duplicate column/);
  assert.equal(fs.readdirSync(ops).filter(n => n.endsWith(".db")).length, 5);
});

test("backup pruning failure logs redacted cause and does not refuse completed migrations", async t => {
  const { file, db } = fixture(t);
  // The pruner reads protection from the recovery journal; an unreadable journal fails the prune, not the boot.
  const failingJournal = async () => { throw new Error("retention context password=PRUNE_CANARY"); };
  const warnings = t.mock.method(console, "warn", () => {});
  const report = await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }), listProtected: failingJournal });
  assert.ok(report.applied.includes("0037_media_source_metadata"));
  const text = warnings.mock.calls.map(call => call.arguments.join(" ")).join(" ");
  assert.match(text, /Could not prune older pre-migration backups.*retention context/);
  assert.doesNotMatch(text, /PRUNE_CANARY/);
});

test("protection reads every nonempty artifact ref across sites and closes the read-only journal", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-protected-"));
  const journalPath = path.join(dir, "database-journal.db");
  const handles: Database.Database[] = [];
  t.after(() => {
    for (const handle of handles) if (handle.open) handle.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { listProtected } = sqliteCopyPorts({
    journalPath, copies: createCopyCoordinator({}, {}), exists: fs.existsSync,
    open: (requested, options) => {
      assert.equal(requested, journalPath);
      assert.deepEqual(options, { readonly: true, fileMustExist: true });
      const db = new Database(requested, options);
      handles.push(db);
      return db;
    },
  });
  assert.deepEqual(await listProtected(), []);
  assert.equal(handles.length, 0);
  const journal = new Database(journalPath);
  try {
    journal.exec("CREATE TABLE restore_points (site_id TEXT, artifact_ref TEXT);");
    const insert = journal.prepare("INSERT INTO restore_points VALUES (?, ?)");
    insert.run("north", "/copies/north.db");
    insert.run("north", "");
    insert.run("south", "/copies/south.db");
  } finally {
    journal.close();
  }

  assert.deepEqual([...(await listProtected())].sort(), ["/copies/north.db", "/copies/south.db"]);
  assert.deepEqual(handles.map(db => db.open), [false]);
});

test("a present journal missing the protection table fails closed and releases its handle", async t => {
  const db = new Database(":memory:");
  t.after(() => { if (db.open) db.close(); });
  const journalPath = "/fixture/database-journal.db";
  const { listProtected } = sqliteCopyPorts({
    journalPath, copies: createCopyCoordinator({}, {}),
    exists: requested => {
      assert.equal(requested, journalPath);
      return true;
    },
    open: (requested, options) => {
      assert.equal(requested, journalPath);
      assert.deepEqual(options, { readonly: true, fileMustExist: true });
      return db;
    },
  });
  await assert.rejects(listProtected(), { code: "SQLITE_ERROR", message: "no such table: restore_points" });
  assert.equal(db.open, false);
});

test("a backup failure that is not disk-full refuses the boot instead of skipping the copy", async t => {
  const { file, db } = fixture(t);
  t.mock.method(db.$client, "backup", async () => { throw Object.assign(new Error("permission denied"), { code: "EACCES" }); });
  await assert.rejects(migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) }), { code: "EACCES" });
  assert.equal((db.$client.prepare("SELECT count(*) AS n FROM tovu_migrations WHERE id = '0037_media_source_metadata'").get() as { n: number } | undefined)?.n, 0);
});

test("a disk-full backup failure that is not an Error is logged by its string form", async t => {
  const { dir, file, db } = fixture(t);
  t.mock.method(db.$client, "backup", async () => { throw { code: "SQLITE_FULL", toString: () => "plain disk-full" }; });
  const warnings = t.mock.method(console, "warn", () => {});
  const report = await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) });
  assert.ok(report.applied.includes("0037_media_source_metadata"));
  assert.ok(warnings.mock.calls.some(c => c.arguments[0] === "[migrations] Skipping pre-migration backup: plain disk-full"));
  assert.deepEqual(fs.readdirSync(path.join(dir, "ops")).filter(n => n.startsWith("pre-migrations-")), []);
});

test("an in-memory database publishes on the :memory: lane and writes no copy", async t => {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  const lanes: string[] = [];
  const copies = { runExclusive: <T>({ opsDir, work }: { opsDir: string; work: () => Promise<T> }) => { lanes.push(opsDir); return work(); }, held: () => new Set<string>() };
  const report = await migrateSqliteContentFile({ db, filePath: ":memory:", copies, verify: async () => true, listProtected: async () => [] });
  assert.deepEqual([lanes, report.applied], [[":memory:"], []]);
});

test("site migration ports use the process coordinator and the site's journal unless another is named", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-migration-ports-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "content.db");
  const writeJournal = (journal: string, ref: string) => {
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    const handle = new Database(journal);
    handle.exec("CREATE TABLE restore_points (artifact_ref TEXT NOT NULL)");
    handle.prepare("INSERT INTO restore_points VALUES (?)").run(ref);
    handle.close();
  };
  const ports = siteMigrationCopyPorts({ filePath: file });
  assert.equal(ports.copies, processCopyCoordinator);
  assert.deepEqual(await ports.listProtected(), [], "no journal yet protects nothing");
  writeJournal(path.join(dir, "ops", "database-journal.db"), "/copies/site.db");
  assert.deepEqual(await ports.listProtected(), ["/copies/site.db"]);
  const other = path.join(dir, "elsewhere", "journal.db");
  writeJournal(other, "/copies/named.db");
  assert.deepEqual(await siteMigrationCopyPorts({ filePath: file }, { journalPath: other }).listProtected(), ["/copies/named.db"]);
});

test("openContentDb closes its connection when an existing file cannot be brought to head", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-db-refused-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "content.db");
  const seed = new Database(file);
  seed.exec("CREATE TABLE media (unrelated TEXT)");
  seed.close();
  let opened: NativeSqliteDatabase | undefined;
  const open: typeof openNativeSqlite = (filePath, options) => (opened = openNativeSqlite(filePath, options));
  assert.throws(() => openContentDb({ filePath: file }, { open }), /Failed to run the query[^]*CREATE TABLE `media`/);
  assert.equal(opened?.open, false);
});
