import { contentKernel } from "#src/platform/db/content-kernel";
/**
 * @file Tests for the core-mediated plugin dataModule engine (ADR-023, SPEC-032).
 *
 * This is the never-brick seam: a plugin DECLARES a table (data), CORE snapshots the whole db
 * file FIRST (ADR-023 §4, SQLite online backup), then core runs the DDL inside a transaction so a
 * failure rolls back to a working state. This engine ships ahead of §12's "seams only" v1
 * schedule per §12's own "ship the engine v-next against a concrete demand plugin" clause —
 * Newsletter is that demand. See `migration-journal.test.ts`, `disk-headroom.test.ts`,
 * `plugin-identity.test.ts`, and `migration-recovery.test.ts` for the T2-T8 mechanics' own
 * dedicated coverage; this file covers the end-to-end `declareDataModule` orchestration.
 */
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { declareDataModule } from "@jini-ai/db/data-modules";
import type { DataModuleDecl } from "@jini-ai/core/contracts/site/db-data-modules";
import { pluginKernel, type PluginKernel } from "@jini-ai/db/data-modules";
import { staleColumnsOnSecondRead } from "./stale-columns-proxy.js";

function openWithCore(): { db: Database.Database; dbPath: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-dm-"));
  const dbPath = path.join(dir, "content.db");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT)`).run(); // stand-in core content
  db.prepare(`INSERT INTO posts VALUES ('p1', 'hello')`).run();
  return { db, dbPath, dir };
}

/** The engine answers with a fixed sentence; the database's own error goes to the `report` port only. */
function capturingReport() {
  const causes: string[] = [];
  const report = {
    warn: () => {},
    error: (_event: { message: string }, optional: { error?: unknown } = {}) => { causes.push(String(optional.error)); },
  };
  return { causes, report };
}
const ddlFailed = (pluginId: string) => `The tables for plugin ${pluginId} could not be created or altered; the change was rolled back.`;

const tableExists = (db: Database.Database, name: string): boolean =>
  !!db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`).get(name);

const productsDecl = {
  pluginId: "hello",
  pluginTier: "tier-2" as const,
  provenance: { sourceUrl: "test://hello", publisher: "test" },
  tables: [
    {
      name: "products",
      columns: [
        { name: "id", type: "TEXT" as const, primaryKey: true },
        { name: "title", type: "TEXT" as const, notNull: true },
        { name: "price", type: "INTEGER" as const },
        { name: "version", type: "INTEGER" as const, notNull: true },
      ],
    },
  ],
};

test("dataModule: declares a namespaced table and records a migration-journal entry", async () => {
  const { db, dbPath, dir } = openWithCore();
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: productsDecl });

  assert.equal(result.ok, true);
  assert.deepEqual(result.created, ["p_hello__products"]);
  // A snapshot WAS taken (the path is reported), and is deleted once the migration commits —
  // ADR-023 §4 amendment 2026-08-02. Its only reader is boot recovery, which acts solely on
  // non-terminal journal entries, so a COMMITTED entry's snapshot is unreachable and was
  // previously kept forever: one whole-database copy per plugin, per install.
  assert.ok(result.snapshotPath, "a snapshot path is still reported");
  assert.equal(
    fs.existsSync(result.snapshotPath!),
    false,
    "the snapshot is discarded once the migration is committed",
  );
  assert.ok(tableExists(db, "p_hello__products"), "the plugin table now exists");
  assert.ok(tableExists(db, "posts"), "core content is untouched");
  const journal = db
    .prepare(`SELECT plugin_id, table_name FROM _plugin_migrations WHERE table_name = ?`)
    .get("p_hello__products") as { plugin_id: string } | undefined;
  assert.equal(journal?.plugin_id, "hello");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: a dbPath naming a different real file warns, still installs, and snapshots the open database", async (t) => {
  // A wrong configured path must not block the schema install (no boot refusals); the snapshot and
  // headroom check bind to the database the connection actually uses, never to the named file.
  const { db, dbPath, dir } = openWithCore();
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-dm-other-"));
  const wrongPath = path.join(otherDir, "other.db");
  new Database(wrongPath).close();
  const warn = t.mock.method(console, "warn", () => {});
  const measured: string[] = [];
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: wrongPath, decl: productsDecl }, {
    checkHeadroom: ({ dbPath }) => { measured.push(dbPath); return { ok: true, requiredBytes: 0, freeBytes: 0 }; },
  });

  assert.deepEqual({ ok: result.ok, created: result.created, measured: measured.map(file => fs.realpathSync(file)) }, { ok: true, created: ["p_hello__products"], measured: [fs.realpathSync(dbPath)] });
  assert.equal(fs.realpathSync(path.dirname(result.snapshotPath!)), fs.realpathSync(dir), "the snapshot is taken beside the open database");
  assert.deepEqual(fs.readdirSync(otherDir), ["other.db"], "nothing is written beside the wrong file");
  assert.equal(warn.mock.callCount(), 1);
  const line = String(warn.mock.calls[0]!.arguments[0]);
  assert.match(line, /the configured database path is not the database this connection has open \(another file is open\).*Fix the configured database path/);
  // Paths can name private locations, so the engine leaves both out of the line.
  assert.doesNotMatch(line, /other\.db|content\.db/);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(otherDir, { recursive: true, force: true });
});

test("dataModule: a different path to the same database file (a second mount, a hard link) installs without a warning", async (t) => {
  // Path strings do not establish file identity: the same site directory behind two bind mounts
  // gives one file two canonical paths. A hard link reproduces that here: same (dev, ino), other path.
  const { db, dbPath, dir } = openWithCore();
  const aliasDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-dm-alias-"));
  const alias = path.join(aliasDir, "content.db");
  fs.linkSync(dbPath, alias);
  const warn = t.mock.method(console, "warn", () => {});
  const measured: string[] = [];
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: alias, decl: productsDecl }, {
    checkHeadroom: ({ dbPath }) => { measured.push(dbPath); return { ok: true, requiredBytes: 0, freeBytes: 0 }; },
  });

  assert.deepEqual({ ok: result.ok, created: result.created, error: result.error, warnings: warn.mock.callCount() }, { ok: true, created: ["p_hello__products"], error: undefined, warnings: 0 });
  assert.equal(measured.length, 1);
  assert.equal(fs.statSync(measured[0]!).ino, fs.statSync(dbPath).ino, "headroom measures the open database");
  assert.ok(tableExists(db, "p_hello__products"));

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(aliasDir, { recursive: true, force: true });
});

test("dataModule: a FAILED migration keeps its snapshot, and that snapshot is the pre-DDL state (never-brick proof)", async () => {
  // Proven on the failure path deliberately. A committed migration now discards its snapshot
  // (ADR-023 §4 amendment 2026-08-02), so success is the one case where the file is legitimately
  // gone — and it is also the case where nothing could ever need it. Failure is where the
  // never-brick guarantee actually has to hold, so that is where it is asserted.
  //
  // The DDL is made to fail *after* the snapshot is taken by declaring the same table twice:
  // `declareDataModule` emits CREATE TABLE without IF NOT EXISTS precisely so a malformed manifest
  // fails loudly, and both entries survive the `toCreate` filter because neither exists yet.
  const { db, dbPath, dir } = openWithCore();
  const result = await declareDataModule({
    db: contentKernel({ store: db }),
    dbPath,
    decl: { ...productsDecl, tables: [productsDecl.tables[0]!, productsDecl.tables[0]!] },
  });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  assert.ok(result.snapshotPath && fs.existsSync(result.snapshotPath), "a failed migration retains its snapshot");
  assert.equal(result.recoveryPoint, result.snapshotPath, "the snapshot is reported as the recovery point");

  // Open the snapshot as its own db: it must be the PRE-state — core content present, plugin table absent.
  const snap = new Database(result.snapshotPath!);
  assert.ok(tableExists(snap, "posts"), "snapshot captured pre-existing core content");
  assert.equal(tableExists(snap, "p_hello__products"), false, "snapshot predates the new table");
  snap.close();

  // And the live db was rolled back, so the failed attempt left nothing behind.
  assert.equal(tableExists(db, "p_hello__products"), false, "the rolled-back table is absent from the live db");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: rejects a table outside the p_{pluginId}__* namespace / bad declaration (no DDL)", async () => {
  const { db, dbPath, dir } = openWithCore();
  const bad = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: {
    ...productsDecl,
    pluginId: "Bad-Id", // invalid: not a stable lowercase id
  } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, "BAD_PLUGIN_ID");
  assert.equal(bad.snapshotPath, null, "no snapshot wasted on an invalid declaration");
  assert.equal(tableExists(db, "p_Bad-Id__products"), false);

  const badType = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: {
    ...productsDecl,
    tables: [{ name: "x", columns: [{ name: "c", type: "DROP TABLE" as never }] }],
  } });
  assert.equal(badType.ok, false);
  assert.equal(badType.error?.code, "BAD_TYPE");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: a failing DDL rolls back to a working state (never-brick), snapshot kept as recovery point", async () => {
  const { db, dbPath, dir } = openWithCore();
  // Two tables with the same name in one call: the second CREATE fails → whole tx rolls back.
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: {
    pluginId: "hello",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://hello", publisher: "test" },
    tables: [
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
    ],
  } });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  assert.ok(result.recoveryPoint && fs.existsSync(result.recoveryPoint), "recovery snapshot kept");
  assert.equal(tableExists(db, "p_hello__dup"), false, "no partial table left behind — rolled back");
  assert.ok(tableExists(db, "posts"), "core content still intact");
  assert.equal(
    (db.prepare(`SELECT COUNT(*) AS n FROM posts`).get() as { n: number }).n,
    1,
    "site is fully recoverable to a working state"
  );

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * POST-COMMIT DATA-LOSS WINDOW (BUG FIX, 2026-08-12): see `data-module.ts`'s header comment for the
 * full reasoning. This test complements "a failing DDL rolls back to a working state" above with an
 * explicit journal-phase assertion it didn't previously make; the fault-injected test immediately
 * below proves the FIX for the case that used to leave a live-but-unverified DDL and a mislabeled
 * journal entry behind (`ROLLED_BACK` is now truthful in every reachable case, not just this one).
 */
test("dataModule: a pre-commit DDL failure still journals a truthful ROLLED_BACK", async () => {
  const { db, dbPath, dir } = openWithCore();
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: {
    pluginId: "journaltest",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://journaltest", publisher: "test" },
    tables: [
      // Same table declared twice in one call — the second CREATE fails (no IF NOT EXISTS),
      // before db.transaction() ever resolves, so SQLite's own rollback really did undo it all.
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
    ],
  } });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  const journalRow = db.prepare(`SELECT phase FROM _plugin_migration_journal ORDER BY id DESC LIMIT 1`).get() as { phase: string } | undefined;
  assert.ok(journalRow, "a journal entry exists");
  assert.equal(journalRow!.phase, "ROLLED_BACK", "SQLite's own transaction rollback really did undo everything, so ROLLED_BACK is truthful here");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: FAULT INJECTION — a verification failure now rolls back the DDL atomically, so the journal is truthfully ROLLED_BACK and no drift survives", async () => {
  const { db, dbPath, dir } = openWithCore();
  const v1 = {
    pluginId: "committest",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://committest", publisher: "test" },
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] }],
  };
  await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: v1 });

  const v2 = {
    ...v1,
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }, { name: "sku", type: "TEXT" as const }] }],
  };

  // Wrap `db` so the FIRST `PRAGMA table_info("p_committest__widgets")` call (planning, strictly
  // BEFORE the DDL transaction opens) passes through untouched, but the SECOND one (`verifyPostDdl`,
  // now called from INSIDE the same DDL transaction, immediately after the ALTER runs but before the
  // transaction returns) returns a stale column list missing "sku" — this injects "verification
  // can't confirm what was just applied" without needing an unreachable SQLite-level failure to
  // trigger it. Every other `prepare()` call, and every other db method (`.transaction`, `.pragma`,
  // etc.), goes straight through to the real connection.
  const proxiedDb = staleColumnsOnSecondRead(db, "p_committest__widgets");

  const { causes, report } = capturingReport();
  const result = await declareDataModule({ db: contentKernel({ store: proxiedDb }), dbPath, decl: v2 }, { report });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  assert.equal(result.error?.message, ddlFailed("committest"));
  assert.equal(causes.length, 1);
  assert.match(causes[0]!, /post-DDL verification failed/);

  // POST-COMMIT DATA-LOSS WINDOW FIX (2026-08-12): verification now runs INSIDE the DDL transaction,
  // so a verification failure rolls the ALTER back right along with it — confirmed via a plain,
  // unproxied read. Before this fix, this same fault injection left "sku" live (see this file's git
  // history for the prior version of this test, which asserted exactly that as the then-accepted
  // tradeoff).
  const liveCols = (db.prepare(`PRAGMA table_info("p_committest__widgets")`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.deepEqual(liveCols, ["id"], "verification failing now rolls the ALTER back too — no drift between live state and the reported failure");

  // The load-bearing assertion: the journal entry must be terminal AND truthful. Leaving it
  // non-terminal (the pre-fix behavior) is what let next-boot recovery wrongly discard every write
  // accepted after a non-crash, in-process failure like this one (see the end-to-end reproduction
  // below). A real ROLLED_BACK is now safe to write unconditionally, because the rollback really did
  // happen.
  const journalRow = db.prepare(`SELECT phase FROM _plugin_migration_journal ORDER BY id DESC LIMIT 1`).get() as { phase: string };
  assert.equal(journalRow.phase, "ROLLED_BACK", "the whole attempt (DDL + verification + journal write) rolled back together, so ROLLED_BACK is truthful");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * DATA-LOSS REPRODUCTION, END TO END (2026-08-12): this is the actual scenario both external
 * auditors flagged against the pre-fix code (see `data-module.ts`'s header comment, POST-COMMIT
 * DATA-LOSS WINDOW) — not a unit-level check of one internal flag, but the full chain: a post-commit
 * verification failure occurs, the site (not simulated here as crashing — nothing about an in-process
 * caught exception crashes anything) keeps accepting writes, and a LATER, non-crash restart runs the
 * exact boot-time recovery function real boot uses. Against the pre-fix code, this test fails: the
 * whole-file restore silently destroys the write made after the failure. Against the fix, it must
 * fail to even trigger a restore, because the journal never ends up non-terminal for an in-process,
 * non-crash failure any more.
 */
test("dataModule: DATA-LOSS REPRODUCTION — writes accepted after a post-commit verification failure survive a later (non-crash) boot recovery pass", async () => {
  const { db, dbPath, dir } = openWithCore();
  const v1 = {
    pluginId: "dataloss",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://dataloss", publisher: "test" },
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] }],
  };
  await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: v1 });

  const v2 = {
    ...v1,
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }, { name: "sku", type: "TEXT" as const }] }],
  };

  // Same fault-injection technique as the test above: the SECOND `PRAGMA table_info` call for this
  // table (verification) sees stale, pre-ALTER data.
  const proxiedDb = staleColumnsOnSecondRead(db, "p_dataloss__widgets");

  const declareResult = await declareDataModule({ db: contentKernel({ store: proxiedDb }), dbPath, decl: v2 });
  assert.equal(declareResult.ok, false, "the injected verification failure is reported");

  // The site does NOT crash — this is the whole point of the bug. It keeps serving and accepting
  // writes on the SAME live connection, same as production would.
  db.prepare(`INSERT INTO posts VALUES ('p2', 'written after the failed declare')`).run();
  db.close();

  // Some time later, a NON-crash restart happens (a deploy, a routine restart — not a crash). Real
  // boot runs `recoverIncompleteDataModuleMigrations` on a fresh connection before migrating,
  // exactly like this (`openSiteContentDb`).
  const { recoverIncompleteDataModuleMigrations, restoreSqliteSnapshots } = await import("@jini-ai/db/data-modules");
  const scan = new Database(dbPath);
  await recoverIncompleteDataModuleMigrations({
    store: contentKernel({ store: scan }),
    restoreSnapshots: (entries) => {
      scan.close();
      restoreSqliteSnapshots({ dbPath, entries });
    },
  });
  if (scan.open) scan.close();

  // Re-open the (possibly just-restored) file and check whether the write made after the failed
  // declare survived. Pre-fix, it does not: the journal was left at `VERIFYING` (non-terminal), so
  // recovery treated this exactly like a crash-interrupted attempt and restored the WHOLE file to
  // its pre-DDL snapshot, silently destroying `p2` along with everything else written since.
  const reopened = new Database(dbPath);
  const survivingPost = reopened.prepare(`SELECT id FROM posts WHERE id = 'p2'`).get();
  assert.ok(survivingPost, "the write accepted after the failed declare must survive a later non-crash restart");
  reopened.close();

  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: declaring the same table twice is idempotent (no error, no double-create)", async () => {
  const { db, dbPath, dir } = openWithCore();
  const first = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: productsDecl });
  assert.equal(first.ok, true);
  assert.deepEqual(first.created, ["p_hello__products"]);

  const second = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: productsDecl });
  assert.equal(second.ok, true);
  assert.deepEqual(second.created, [], "nothing re-created");
  assert.equal(second.snapshotPath, null, "no snapshot taken when there's nothing to do");

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * BUG FIX regression coverage (2026-07-28): `declareDataModule` against an in-memory (`:memory:`)
 * db used to call `snapshotDb` with that literal string, which resolved to a REAL file named
 * `:memory:.snapshot-<label>-<ts>` written into the process's cwd (the repo root in this suite) —
 * this is exactly the codepath `src/newsletter/__tests__/repo.contract.test.ts` and other
 * `:memory:`-backed contract-test suites exercise on every run. These tests are the actual
 * regression test that would have caught the original bug: they prove no such file appears, that
 * the DDL still succeeds/rolls back correctly, and that the phase-journal (meaningless for a db
 * with no "next boot" to recover at) is skipped entirely rather than crashing on a null-into-
 * NOT-NULL write.
 */
test("dataModule: against an in-memory db, snapshotPath is null and NO `:memory:.snapshot-*` file is ever created", async () => {
  const db = new Database(":memory:");
  db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT)`).run();

  const before = new Set(fs.readdirSync(process.cwd()));
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: productsDecl });
  const after = fs.readdirSync(process.cwd());

  assert.equal(result.ok, true);
  assert.deepEqual(result.created, ["p_hello__products"]);
  assert.equal(result.snapshotPath, null, "no file backs an in-memory db — nothing to snapshot");
  assert.ok(tableExists(db, "p_hello__products"), "the DDL still ran and committed in-process");

  const newFiles = after.filter((name) => !before.has(name));
  assert.deepEqual(newFiles, [], "no `:memory:.snapshot-*` (or any other) file leaked into the cwd");

  assert.equal(
    tableExists(db, "_plugin_migration_journal"),
    false,
    "the phase-journal is never even created for an in-memory db — nothing to recover at a next boot that never happens"
  );

  db.close();
});

test("dataModule: an in-memory db's failing DDL still rolls back to a working state, with no journal entry involved", async () => {
  const db = new Database(":memory:");
  db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT)`).run();
  db.prepare(`INSERT INTO posts VALUES ('p1', 'hello')`).run();

  const before = new Set(fs.readdirSync(process.cwd()));
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: {
    pluginId: "hello",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://hello", publisher: "test" },
    tables: [
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
      { name: "dup", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] },
    ],
  } });
  const after = fs.readdirSync(process.cwd());

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  assert.equal(result.snapshotPath, null);
  assert.equal(result.recoveryPoint, undefined, "no snapshot file exists, so there is no recovery point to report");
  assert.equal(tableExists(db, "p_hello__dup"), false, "no partial table left behind — same-process rollback still works");
  assert.equal(
    (db.prepare(`SELECT COUNT(*) AS n FROM posts`).get() as { n: number }).n,
    1,
    "core content is fully intact — the transaction rollback is the complete safety net here"
  );
  assert.deepEqual(after.filter((name) => !before.has(name)), [], "still no stray file, even on the failure path");

  db.close();
});

/**
 * FAULT INJECTION, `:memory:` (BUG FIX, 2026-08-12): reproduces the exact case that disproved the
 * earlier assumption that a same-process transaction rollback covers every possible in-memory
 * failure — a post-commit `verifyPostDdl` failure is itself a same-process, non-crash event, so it
 * happens AFTER the transaction (and its rollback opportunity) has already resolved. Before this
 * fix, `declareDataModule` returned `{ ok: false }` while the live `:memory:` db retained the
 * ALTER's new column — a lie regardless of whether any journal exists to disagree with it, since
 * `:memory:` has no journal at all (this file's header comment) and callers only ever see `ok`.
 */
test("dataModule: FAULT INJECTION, :memory: — a post-commit verification failure rolls the ALTER back too, not just the reported result", async () => {
  const db = new Database(":memory:");
  db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT)`).run();

  const v1 = {
    pluginId: "memcommit",
    pluginTier: "tier-2" as const,
    provenance: { sourceUrl: "test://memcommit", publisher: "test" },
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }] }],
  };
  await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: v1 });

  const v2 = {
    ...v1,
    tables: [{ name: "widgets", columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }, { name: "sku", type: "TEXT" as const }] }],
  };

  // Same fault-injection technique as the file-backed tests above: the SECOND `PRAGMA table_info`
  // call for this table (verification, now inside the DDL transaction) sees stale, pre-ALTER data.
  const proxiedDb = staleColumnsOnSecondRead(db, "p_memcommit__widgets");

  const { causes, report } = capturingReport();
  const result = await declareDataModule({ db: contentKernel({ store: proxiedDb }), dbPath: ":memory:", decl: v2 }, { report });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "DDL_FAILED");
  assert.equal(result.error?.message, ddlFailed("memcommit"));
  assert.equal(causes.length, 1);
  assert.match(causes[0]!, /post-DDL verification failed/);

  // The load-bearing assertion — read via the real, unproxied connection.
  const liveCols = (db.prepare(`PRAGMA table_info("p_memcommit__widgets")`).all() as Array<{ name: string }>).map((r) => r.name);
  assert.deepEqual(liveCols, ["id"], "the ALTER rolled back together with the failed verification — no in-memory drift between live state and the reported failure");

  db.close();
});

/**
 * PostgreSQL truncates over-long identifiers silently. SQLite has no limit, so a name that is fine
 * today becomes a defect the day a site runs on Postgres — the catalog name would differ from the
 * computed name, and the `existingTables` idempotency check would try to re-create the object on
 * every activation. These three tests pin the boundary rather than the sentiment.
 */
const longNameDecl = (pluginId: string, tableName: string, indexName?: string) => ({
  pluginId,
  pluginTier: "tier-2" as const,
  provenance: { sourceUrl: "test://long", publisher: "test" },
  tables: [
    {
      name: tableName,
      columns: [{ name: "id", type: "TEXT" as const, primaryKey: true }],
      ...(indexName ? { indexes: [{ name: indexName, columns: ["id"] }] } : {}),
    },
  ],
});

test("dataModule: rejects a table whose namespaced name would exceed PostgreSQL's 63-byte identifier limit", async () => {
  const { db, dbPath, dir } = openWithCore();
  // `p_` + pluginId(30) + `__` + tableName(32) = 66 bytes.
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: longNameDecl("a".repeat(30), "b".repeat(32)) });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "IDENTIFIER_TOO_LONG");
  assert.match(result.error?.message ?? "", /66 bytes/, "reports the actual byte count");
  assert.equal(result.snapshotPath, null, "fails before any I/O — no snapshot was taken");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: rejects an index whose generated name would exceed the identifier limit, even when the table fits", async () => {
  const { db, dbPath, dir } = openWithCore();
  // Table `p_short__t` fits easily; the index `idx_p_short__t__<50 chars>` does not.
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: longNameDecl("short", "t", "i".repeat(50)) });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "IDENTIFIER_TOO_LONG");
  assert.match(result.error?.message ?? "", /^index /, "attributes the failure to the index, not the table");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dataModule: accepts an identifier of exactly 63 bytes — the limit is inclusive", async () => {
  const { db, dbPath, dir } = openWithCore();
  // `p_`(2) + pluginId(30) + `__`(2) + tableName(29) = exactly 63.
  const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: longNameDecl("a".repeat(30), "b".repeat(29)) });

  assert.equal(result.ok, true, result.error?.message);
  assert.deepEqual(result.created, [`p_${"a".repeat(30)}__${"b".repeat(29)}`]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});


test("dataModule refuses an otherwise valid Tier-1 declaration before schema, snapshot or bookkeeping writes", async () => {
  const { db, dbPath, dir } = openWithCore();
  try {
    const schema = db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
    const files = fs.readdirSync(dir).sort();
    const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: { ...productsDecl, pluginTier: "tier-1" } });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "TIER1_NOT_ALLOWED");
    assert.equal(result.snapshotPath, null);
    assert.deepEqual(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all(), schema);
    assert.deepEqual(db.prepare("SELECT * FROM posts").all(), [{ id: "p1", title: "hello" }]);
    assert.deepEqual(fs.readdirSync(dir).sort(), files);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dataModule reports a committed migration as successful despite a post-commit checkpoint failure", async () => {
  const { db, dbPath, dir } = openWithCore();
  let failedCheckpoint = false;
  const fault = new Proxy(db, { get(target, prop) {
    if (prop === "prepare") return (text: string) => {
      if (/PRAGMA wal_checkpoint/i.test(text) && tableExists(db, "p_hello__products") && !db.inTransaction) {
        failedCheckpoint = true;
        throw new Error("post-commit checkpoint failed");
      }
      return target.prepare(text);
    };
    const value = Reflect.get(target, prop);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  try {
    const result = await declareDataModule({ db: contentKernel({ store: fault }), dbPath, decl: productsDecl });
    assert.equal(failedCheckpoint, true, "fault must reach the checkpoint after durable DDL");
    assert.equal(result.ok, true);
    assert.deepEqual(result.created, ["p_hello__products"]);
    assert.equal(tableExists(db, "p_hello__products"), true);
    assert.equal((db.prepare("SELECT phase FROM _plugin_migration_journal ORDER BY id DESC LIMIT 1").get() as { phase: string }).phase, "COMMITTED");
    db.prepare("INSERT INTO posts VALUES ('p2', 'after commit')").run();
    const { recoverIncompleteDataModuleMigrations } = await import("@jini-ai/db/data-modules");
    const recovery = await recoverIncompleteDataModuleMigrations({ store: contentKernel({ store: db }), restoreSnapshots: () => { assert.fail("a committed migration must never restore"); } });
    assert.deepEqual(recovery, { recovered: 0, entries: [] });
    assert.deepEqual(db.prepare("SELECT * FROM posts WHERE id = 'p2'").get(), { id: "p2", title: "after commit" });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const invalidDeclarations: { name: string; decl: DataModuleDecl; code: string; message: string }[] = [
  { name: "an invalid table identifier", decl: { ...productsDecl, tables: [{ name: "bad-table", columns: productsDecl.tables[0].columns }] }, code: "BAD_TABLE_NAME", message: "invalid table name: bad-table" },
  { name: "an empty table list", decl: { ...productsDecl, tables: [] }, code: "EMPTY", message: "declaration lists no tables" },
  { name: "a table with no columns", decl: { ...productsDecl, tables: [{ name: "products", columns: [] }] }, code: "NO_COLUMNS", message: "table products declares no columns" },
  { name: "an invalid column identifier", decl: { ...productsDecl, tables: [{ name: "products", columns: [{ name: "bad-name", type: "TEXT" }] }] }, code: "BAD_COLUMN", message: "invalid column name: bad-name" },
  { name: "an invalid index identifier", decl: { ...productsDecl, tables: [{ ...productsDecl.tables[0], indexes: [{ name: "bad-index", columns: ["id"] }] }] }, code: "BAD_INDEX_NAME", message: "invalid index name: bad-index" },
  { name: "an index without columns", decl: { ...productsDecl, tables: [{ ...productsDecl.tables[0], indexes: [{ name: "empty", columns: [] }] }] }, code: "EMPTY_INDEX", message: "index empty on table products declares no columns" },
];
for (const { name, decl, code, message } of invalidDeclarations) {
  test(`dataModule rejects ${name} before any database writes`, async (t) => {
    const db = new Database(":memory:");
    t.after(() => db.close());
    const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl });
    assert.deepEqual(result, { ok: false, created: [], altered: [], snapshotPath: null, error: { code, message } });
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master").all(), []);
  });
}

for (const freeBytes of [12, null]) {
  test(`dataModule refuses insufficient disk headroom (${freeBytes === null ? "unknown" : freeBytes} free bytes) before snapshots or DDL`, async (t) => {
    const { db, dbPath, dir } = openWithCore();
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const files = fs.readdirSync(dir).sort();
    const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath, decl: productsDecl }, {
      checkHeadroom: ({ dbPath: requestedPath }) => {
        assert.equal(requestedPath, dbPath);
        return { ok: false, requiredBytes: 200, freeBytes };
      },
    });
    assert.deepEqual(result, { ok: false, created: [], altered: [], snapshotPath: null,
      error: { code: "INSUFFICIENT_DISK_HEADROOM", message: `dataModule declare refused: needs ~200 bytes free, only ${freeBytes ?? "unknown"} available` } });
    assert.equal(tableExists(db, "p_hello__products"), false);
    assert.equal(tableExists(db, "_plugin_migrations"), false);
    assert.equal(tableExists(db, "_plugin_migration_journal"), false);
    assert.deepEqual(db.prepare("SELECT * FROM posts").all(), [{ id: "p1", title: "hello" }]);
    assert.deepEqual(fs.readdirSync(dir).sort(), files);
  });
}

test("dataModule skips disk measurement for in-memory declarations and fully reconciled repeats", async (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const options = { checkHeadroom: () => { throw new Error("in-memory declarations must not measure disk space"); } };
  const first = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: productsDecl }, options);
  assert.deepEqual(first, { ok: true, created: ["p_hello__products"], altered: [], snapshotPath: null });
  const second = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: productsDecl }, options);
  assert.deepEqual(second, { ok: true, created: [], altered: [], snapshotPath: null });
  assert.equal(tableExists(db, "p_hello__products"), true);
});

test("dataModule accepts Tier-3 declarations with explicitly false nullable, key and index flags", async (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const decl: DataModuleDecl = { ...productsDecl, pluginTier: "tier-3", tables: [{ name: "products", columns: [
    { name: "id", type: "TEXT", notNull: false, primaryKey: false },
  ], indexes: [{ name: "by_id", columns: ["id"], unique: false }] }] };
  assert.deepEqual(await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl }), {
    ok: true, created: ["p_hello__products"], altered: [], snapshotPath: null,
  });
  // The second declaration compares false (rather than omitted) against the live shape.
  assert.deepEqual(await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl }), {
    ok: true, created: [], altered: [], snapshotPath: null,
  });
  db.prepare("INSERT INTO p_hello__products (id) VALUES (NULL), ('duplicate'), ('duplicate')").run();
  assert.deepEqual(db.prepare("SELECT id FROM p_hello__products ORDER BY rowid").all(), [
    { id: null }, { id: "duplicate" }, { id: "duplicate" },
  ]);
});

test("dataModule rolls back migration bookkeeping when a created table cannot be verified", async (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.prepare("CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT)").run();
  db.prepare("INSERT INTO posts VALUES ('p1', 'keep')").run();
  const kernel = pluginKernel({ store: contentKernel({ store: db }) });
  let droppedCreate = false;
  // A driver that acknowledges CREATE without applying it must not leave committed migration
  // bookkeeping. All other statements, including the transaction/rollback, use the real kernel.
  const fault: PluginKernel = { ...kernel, execute: async statement => {
    const text = await kernel.run(executor => statement.compile(executor).sql);
    if (text.startsWith('CREATE TABLE "p_hello__products" ')) {
      droppedCreate = true;
      return;
    }
    await kernel.execute(statement);
  } };
  const { causes, report } = capturingReport();
  const result = await declareDataModule({ db: fault, dbPath: ":memory:", decl: productsDecl }, { report });
  assert.equal(droppedCreate, true, "the driver fault must intercept the requested CREATE");
  assert.deepEqual(result, { ok: false, created: [], altered: [], snapshotPath: null, recoveryPoint: undefined,
    error: { code: "DDL_FAILED", message: ddlFailed("hello") } });
  assert.deepEqual(causes, ["Error: post-DDL verification failed: p_hello__products not found after DDL"]);
  assert.equal(tableExists(db, "p_hello__products"), false);
  assert.equal(tableExists(db, "_plugin_migrations"), false, "bookkeeping creation rolls back with the unverified DDL");
  assert.deepEqual(db.prepare("SELECT * FROM posts").all(), [{ id: "p1", title: "keep" }]);
});

// TW2-L300 characterization: exercise housekeeping through the public declaration boundary,
// with the real transaction and filesystem; only the post-commit checkpoint is faulted.
for (const checkpointFails of [false, true]) {
  test(`dataModule housekeeping ${checkpointFails ? "retains the snapshot on checkpoint failure" : "checkpoints before discarding the snapshot"}`, async (t) => {
    const { db, dbPath, dir } = openWithCore();
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const kernel = pluginKernel({ store: contentKernel({ store: db }) });
    let committedCheckpoint = false;
    let snapshotAtCheckpoint: string | undefined;
    const fault: PluginKernel = { ...kernel, query: async (statement) => {
      const text = await kernel.run(executor => statement.compile(executor).sql);
      if (text === "PRAGMA wal_checkpoint(FULL)" && tableExists(db, "p_hello__products")) {
        const row = db.prepare("SELECT phase, snapshot_path FROM _plugin_migration_journal ORDER BY id DESC LIMIT 1").get() as { phase: string; snapshot_path: string };
        assert.equal(row.phase, "COMMITTED");
        assert.equal(db.inTransaction, false);
        assert.equal(fs.existsSync(row.snapshot_path), true, "the checkpoint precedes snapshot disposal");
        committedCheckpoint = true;
        snapshotAtCheckpoint = row.snapshot_path;
        if (checkpointFails) throw new Error("characterization: committed checkpoint failed");
      }
      return kernel.query(statement);
    } };
    const result = await declareDataModule({ db: fault, dbPath, decl: productsDecl });
    assert.equal(committedCheckpoint, true, "the fault must reach committed housekeeping");
    assert.deepEqual(result, { ok: true, created: ["p_hello__products"], altered: [], snapshotPath: snapshotAtCheckpoint });
    assert.equal(fs.existsSync(snapshotAtCheckpoint!), checkpointFails, "failed checkpoints skip disposal; successful ones discard");
    assert.equal(tableExists(db, "p_hello__products"), true);
    assert.deepEqual(db.prepare("SELECT phase FROM _plugin_migration_journal").all(), [{ phase: "COMMITTED" }]);
    assert.equal((db.prepare("SELECT snapshot_path FROM _plugin_migrations").get() as { snapshot_path: string }).snapshot_path, snapshotAtCheckpoint);
  });
}

test("dataModule housekeeping skips checkpoints and backups without a file-backed snapshot", async (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const kernel = pluginKernel({ store: contentKernel({ store: db }) });
  const fault: PluginKernel = { ...kernel,
    backupTo: async () => { assert.fail("an in-memory declaration must not create a backup"); },
    query: async (statement) => {
      const text = await kernel.run(executor => statement.compile(executor).sql);
      assert.notEqual(text, "PRAGMA wal_checkpoint(FULL)");
      return kernel.query(statement);
    },
  };
  assert.deepEqual(await declareDataModule({ db: fault, dbPath: ":memory:", decl: productsDecl }), {
    ok: true, created: ["p_hello__products"], altered: [], snapshotPath: null,
  });
  assert.equal(tableExists(db, "p_hello__products"), true);
  assert.equal(tableExists(db, "_plugin_migration_journal"), false);
  assert.deepEqual(db.prepare("SELECT snapshot_path FROM _plugin_migrations").all(), [{ snapshot_path: null }]);
});
