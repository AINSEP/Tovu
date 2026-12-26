import { contentKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { declareDataModule } from "@jini-ai/db/data-modules";
import { beginJournalEntry, ensureMigrationJournal } from "@jini-ai/db/data-modules";
import { openPgliteKernel } from "#src/platform/db/kernel/drivers/pglite";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { findIncompleteJournalEntries } from "@jini-ai/db/data-modules";
import { recoverIncompleteDataModuleMigrations, type RecoveryResult, restoreSqliteSnapshots } from "@jini-ai/db/data-modules";
import { snapshotDb } from "@jini-ai/db/data-modules";
import { staleColumnsOnSecondRead } from "./stale-columns-proxy.js";

/**
 * @file ADR-023 §2 — boot-time crash recovery. Simulates a process death mid-DDL (a journal entry
 * left at a non-terminal phase) and proves the mandatory, blocking settle step marks it from the
 * migration ledger without ever copying a snapshot over the database. A snapshot is restored only
 * when a person asks for it (`restoreSqliteSnapshots`).
 *
 * The last test (POST-COMMIT DATA-LOSS WINDOW, BUG FIX 2026-08-12) is a different shape from the
 * ones above it: rather than hand-simulating a crash by calling the journal/snapshot primitives
 * directly, it drives the real `declareDataModule` through a fault-injected post-commit-style
 * failure (see `data-module.test.ts` for the matching unit-level assertions, including the full
 * write-survives-a-later-restart reproduction) and then runs THIS file's actual
 * `recoverIncompleteDataModuleMigrations` against the result — closing the loop the bug was about:
 * not just "the journal phase is terminal" in isolation, but "a real boot recovery pass correctly
 * finds nothing to do," since a non-crash, in-process failure must never leave behind anything a
 * genuine crash-recovery pass would mistake for its own.
 */

/** What the site opener does: recover on a fresh connection. */
async function recoverAtBoot(dbPath: string): Promise<RecoveryResult> {
  const scan = new Database(dbPath);
  try {
    return await recoverIncompleteDataModuleMigrations({ store: contentKernel({ store: scan }) });
  } finally {
    closeSqliteConnection({ source: scan });
  }
}

const outcomes = (result: RecoveryResult) => result.entries.map(({ pluginId, snapshotPath, action }) => ({ pluginId, snapshotPath, action }));

function makeDbWithCoreContent(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-recovery-"));
  const dbPath = path.join(dir, "content.db");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY)`).run();
  db.prepare(`INSERT INTO posts VALUES ('p1')`).run();
  db.close();
  return { dir, dbPath };
}

test("no journal table yet (fresh db, never ran a dataModule declare) — recovery is a clean no-op", async () => {
  const { dir, dbPath } = makeDbWithCoreContent();
  const result = await recoverAtBoot(dbPath);
  assert.deepEqual(result, { recovered: 0, entries: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an incomplete journal entry (simulated crash mid-DDL) is settled on next boot without overwriting the database", async () => {
  const { dir, dbPath } = makeDbWithCoreContent();
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");

  // Simulate exactly what declareDataModule does up through DDL_IN_PROGRESS, then "crash" —
  // no COMMITTED/ROLLED_BACK ever gets written.
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "crashed-plugin" });
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  // Non-null: `dbPath` here is a real tmpdir file, never `:memory:` — snapshotDb only returns null
  // for SQLite's in-memory/temp identifiers (see snapshot.ts).
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "crashed-plugin", snapshotPath: snapshotPath! });
  // Now actually diverge the live db from the snapshot, exactly as a mid-DDL crash would leave it.
  db.prepare(`CREATE TABLE "p_crashed_plugin__half_created" (id TEXT PRIMARY KEY)`).run();
  db.prepare(`INSERT INTO posts VALUES ('p2')`).run();
  db.close();

  assert.ok(
    (new Database(dbPath).prepare(`SELECT name FROM sqlite_master WHERE name = 'p_crashed_plugin__half_created'`).get()),
    "sanity check: the half-created table exists before recovery runs"
  );

  const result = await recoverAtBoot(dbPath);

  assert.equal(result.recovered, 1);
  assert.equal(result.entries[0].pluginId, "crashed-plugin");

  assert.equal(result.entries[0].action, "rolled-back");
  const settled = new Database(dbPath);
  assert.deepEqual(settled.prepare("SELECT id FROM posts ORDER BY id").all(), [{ id: "p1" }, { id: "p2" }], "writes made after the snapshot survive");
  assert.deepEqual(await findIncompleteJournalEntries({ store: contentKernel({ store: settled }) }), []);
  settled.close();

  fs.rmSync(dir, { recursive: true, force: true });
});

test("a restore a person asks for clears the WAL/SHM sidecars left by the crashed attempt (T8)", async () => {
  const { dir, dbPath } = makeDbWithCoreContent();
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "crashed-plugin" });
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "crashed-plugin", snapshotPath: snapshotPath! }); // real tmpdir file — never null, see above
  db.prepare(`CREATE TABLE "p_crashed_plugin__x" (id TEXT PRIMARY KEY)`).run();
  // Check WAL existence WHILE the connection is still open — a clean close() triggers its own
  // checkpoint, which is not representative of the crash this test simulates (an abrupt process
  // death leaves the WAL sidecar behind; a clean close does not). Close immediately after the
  // check so the file is not held open when recovery's file copy runs.
  assert.ok(fs.existsSync(`${dbPath}-wal`), "sanity check: WAL sidecar exists before recovery (WAL mode)");
  const entries = await findIncompleteJournalEntries({ store: contentKernel({ store: db }) });
  db.close();

  restoreSqliteSnapshots({ dbPath, entries });

  assert.equal(fs.existsSync(`${dbPath}-wal`), false, "the crashed attempt's WAL sidecar must be cleared");
  assert.equal(fs.existsSync(`${dbPath}-shm`), false, "the crashed attempt's SHM sidecar must be cleared");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("multiple incomplete SQLite attempts are settled in one boot, and a later manual restore revives none of them", async (t) => {
  const { dir, dbPath } = makeDbWithCoreContent();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(dbPath);
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  const firstSnapshot = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "first-pending" });
  assert.ok(firstSnapshot);
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "first-pending", snapshotPath: firstSnapshot });
  // A second declaration can snapshot while the first is still pending; its backup then contains
  // the first journal row. Replaying this newer backup last would revive that interrupted attempt.
  const secondSnapshot = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "second-pending" });
  assert.ok(secondSnapshot);
  assert.notEqual(firstSnapshot, secondSnapshot);
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "second-pending", snapshotPath: secondSnapshot });
  assert.deepEqual((await findIncompleteJournalEntries({ store: contentKernel({ store: db }) })).map((entry) => entry.pluginId), ["first-pending", "second-pending"]);
  const pending = await findIncompleteJournalEntries({ store: contentKernel({ store: db }) });
  db.close();

  const result = await recoverAtBoot(dbPath);
  assert.equal(result.recovered, 2);
  assert.deepEqual(outcomes(result), [
    { pluginId: "first-pending", snapshotPath: firstSnapshot, action: "rolled-back" },
    { pluginId: "second-pending", snapshotPath: secondSnapshot, action: "rolled-back" },
  ]);
  restoreSqliteSnapshots({ dbPath, entries: pending });
  const restored = new Database(dbPath);
  try {
    assert.deepEqual(restored.prepare("SELECT * FROM posts").all(), [{ id: "p1" }]);
    assert.deepEqual(await findIncompleteJournalEntries({ store: contentKernel({ store: restored }) }), [], "the older snapshot is applied last, so no pending entry comes back");
  } finally { restored.close(); }
  assert.deepEqual(await recoverAtBoot(dbPath), { recovered: 0, entries: [] });
});

test("a COMMITTED entry is left alone — recovery is a no-op for a successful prior attempt", async () => {
  const { dir, dbPath } = makeDbWithCoreContent();
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "done-plugin" });
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  const id = await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "done-plugin", snapshotPath: snapshotPath! }); // real tmpdir file — never null
  db.prepare(`CREATE TABLE "p_done_plugin__real" (id TEXT PRIMARY KEY)`).run();
  const { advanceJournalPhase } = await import("@jini-ai/db/data-modules");
  await advanceJournalPhase({ db: contentKernel({ store: db }), id, phase: "COMMITTED" });
  db.close();

  const result = await recoverAtBoot(dbPath);
  assert.deepEqual(result, { recovered: 0, entries: [] });

  const stillThere = new Database(dbPath);
  assert.ok(stillThere.prepare(`SELECT name FROM sqlite_master WHERE name = 'p_done_plugin__real'`).get(), "a committed table must not be reverted");
  stillThere.close();

  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST-COMMIT DATA-LOSS WINDOW (BUG FIX, 2026-08-12): a declareDataModule call whose verification fails leaves NOTHING for real boot recovery to act on, and any writes made after it survive", async () => {
  const { dir, dbPath } = makeDbWithCoreContent();
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");

  const v1 = {
    pluginId: "committest2",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://committest2", publisher: "test" },
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] }],
  };
  await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: v1 });

  const v2 = {
    ...v1,
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }, { name: "sku", type: "TEXT" as const }] }],
  };

  // Same fault-injection technique as `data-module.test.ts`'s matching test: let the FIRST
  // `PRAGMA table_info` call (planning, before the DDL transaction opens) through untouched, but
  // make the SECOND one (verifyPostDdl, now called from INSIDE that same transaction) report "sku"
  // as missing — see that file for the fuller comment.
  const proxiedDb = staleColumnsOnSecondRead(db, "p_committest2__widgets");

  const declareResult = await declareDataModule({ db: contentKernel({ store: proxiedDb }), dbPath, decl: v2 });
  assert.equal(declareResult.ok, false, "the fault-injected verification failure is reported");

  // The site does NOT crash — it keeps serving and accepting writes on the same live connection,
  // exactly like production. This write must survive everything below.
  db.prepare(`INSERT INTO posts VALUES ('p2')`).run();
  // Close BEFORE recovery — `recoverIncompleteDataModuleMigrations` opens its own short-lived
  // connection and requires no other connection holds the file open (see this file's header and
  // `migration-recovery.ts`'s own header on why restore only ever runs at boot, before any other
  // connection exists).
  db.close();

  const recovery = await recoverAtBoot(dbPath);

  // The load-bearing assertion: recovery must find NOTHING to do. Before the fix, this same
  // fault-injected failure left a non-terminal `VERIFYING` entry behind, which this exact call used
  // to (wrongly) pick up and restore, discarding every write made after the failed declare — see the
  // git history of this test for the pre-fix version, which asserted `recovery.recovered === 1` as
  // the then-accepted behavior.
  assert.deepEqual(recovery, { recovered: 0, entries: [] }, "verification failing now rolls back inside declareDataModule itself, so there is no non-terminal entry left for boot recovery to ever find");

  const restored = new Database(dbPath);
  const cols = (restored.prepare(`PRAGMA table_info("p_committest2__widgets")`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.deepEqual(cols, ["id"], "the ALTER rolled back atomically at declare time, not via a later restore");
  assert.ok(restored.prepare(`SELECT id FROM posts WHERE id = 'p2'`).get(), "the write made after the failed declare survives, because recovery never touched the file");
  restored.close();

  fs.rmSync(dir, { recursive: true, force: true });
});

test("postgres/PGlite: an incomplete entry is a rolled-back transaction — marked ROLLED_BACK, nothing restored", async () => {
  const kernel = openPgliteKernel<unknown>();
  try {
    await ensureMigrationJournal({ store: kernel });
    await beginJournalEntry({ db: kernel, pluginId: "pg-plugin", snapshotPath: "/nowhere" });
    const result = await recoverIncompleteDataModuleMigrations({
      store: kernel,
      restoreSnapshots: () => assert.fail("a Postgres database has no snapshot to restore"),
    });
    assert.equal(result.recovered, 1);
    assert.deepEqual(outcomes(result), [{ pluginId: "pg-plugin", snapshotPath: "/nowhere", action: "rolled-back" }]);
    assert.deepEqual(await findIncompleteJournalEntries({ store: kernel }), []);
  } finally {
    await kernel.close();
  }
});

test("a missing snapshot does not stop boot: recovery never needs it", async (t) => {
  const { dir, dbPath } = makeDbWithCoreContent();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(dbPath);
  const snapshotPath = await snapshotDb({ db: contentKernel({ store: db }), dbPath, label: "missing-snapshot" });
  assert.ok(snapshotPath);
  await ensureMigrationJournal({ store: contentKernel({ store: db }) });
  await beginJournalEntry({ db: contentKernel({ store: db }), pluginId: "missing-snapshot", snapshotPath });
  db.prepare('CREATE TABLE "p_missing__partial" (id TEXT PRIMARY KEY)').run();
  db.close();
  fs.rmSync(snapshotPath);
  assert.deepEqual(outcomes(await recoverAtBoot(dbPath)), [{ pluginId: "missing-snapshot", snapshotPath, action: "rolled-back" }]);
  const reopened = new Database(dbPath);
  try {
    assert.deepEqual(await findIncompleteJournalEntries({ store: contentKernel({ store: reopened }) }), []);
    assert.deepEqual(reopened.prepare("SELECT * FROM posts").all(), [{ id: "p1" }]);
    assert.ok(reopened.prepare("SELECT name FROM sqlite_master WHERE name='p_missing__partial'").get());
  } finally { reopened.close(); }
});
