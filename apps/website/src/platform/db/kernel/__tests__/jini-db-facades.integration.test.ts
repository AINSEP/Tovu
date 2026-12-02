import { ensurePrivateDir, pgliteLowMemoryStartParams } from "@jini-ai/db/pglite";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel as jiniSqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { openMemorySqliteKernel, openNativeSqlite, openSqliteSnapshot, sqliteKernel, sqliteClientOf, sqliteConnectionOf } from "../drivers/sqlite.js";
import { openPgliteKernel } from "../drivers/pglite.js";
import { openPostgresKernel } from "../drivers/postgres.js";
import { defaultPgliteSocketDir, acquireOwnerLock, OWNER_LOCK_FILE, PgliteOwnerLockedError } from "../drivers/pglite-owner.js";
import { storageOps, StorageOpNotSupportedError } from "../ops.js";
import { LEDGER_TABLE, runMigrations } from "../../migrations/runner.js";
import { type MigrationStep } from "@jini-ai/core/contracts/storage";
import { hasLedger, MigrationChecksumError, UnknownAppliedMigrationError } from "@jini-ai/db/migrate";
import { kernelSessionPoolMax, withKernelSessionLock, type KyselyKernel } from "@jini-ai/db/kernel";
import { contentKernel, schemaErasedKernel } from "../../content-kernel.js";

test("the native SQLite opener supports default options and independent serialized copies", () => {
  const source = openNativeSqlite(":memory:");
  try {
    source.exec("CREATE TABLE probe (id TEXT PRIMARY KEY, value INTEGER); INSERT INTO probe VALUES ('source', 17)");
    const copy = openNativeSqlite(source.serialize());
    try {
      assert.deepEqual(copy.prepare("SELECT id, value FROM probe").all(), [{ id: "source", value: 17 }]);
      copy.exec("UPDATE probe SET value = 29 WHERE id = 'source'");
      assert.deepEqual(copy.prepare("SELECT id, value FROM probe").all(), [{ id: "source", value: 29 }]);
      assert.deepEqual(source.prepare("SELECT id, value FROM probe").all(), [{ id: "source", value: 17 }]);
    } finally { copy.close(); }
  } finally { source.close(); }
});

test("the native SQLite opener forwards readonly and fileMustExist without creating a missing file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-sqlite-options-"));
  try {
    const file = path.join(dir, "source.db");
    const source = openNativeSqlite(file);
    try { source.exec("CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('kept')"); }
    finally { source.close(); }
    const reader = openNativeSqlite(file, { readonly: true, fileMustExist: true });
    try {
      assert.deepEqual(reader.prepare("SELECT value FROM probe").all(), [{ value: "kept" }]);
      assert.throws(() => reader.prepare("INSERT INTO probe VALUES ('lost')").run(), {
        name: "SqliteError", code: "SQLITE_READONLY", message: "attempt to write a readonly database",
      });
      assert.deepEqual(reader.prepare("SELECT value FROM probe").all(), [{ value: "kept" }]);
    } finally { reader.close(); }
    const missing = path.join(dir, "missing.db");
    assert.throws(() => openNativeSqlite(missing, { fileMustExist: true }), {
      name: "SqliteError", code: "SQLITE_CANTOPEN", message: "unable to open database file",
    });
    assert.equal(fs.existsSync(missing), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the snapshot driver preserves ordered raw cells, exact integers and the captured database state", () => {
  const source = new Database(":memory:");
  try {
    source.exec(`CREATE TABLE probe (id INTEGER PRIMARY KEY, label TEXT, payload BLOB, note TEXT);
      INSERT INTO probe VALUES (9007199254740993, 'last', X'00ff', NULL), (2, 'middle', X'0102', 'kept'), (1, 'first', X'', NULL)`);
    const bytes = source.serialize();
    const before = Buffer.from(bytes);
    source.exec("UPDATE probe SET label = 'changed after capture'");
    const snapshot = openSqliteSnapshot({ data: bytes });
    try {
      const statement = snapshot.prepare("SELECT id, label, payload, note FROM probe ORDER BY id").raw().safeIntegers();
      assert.deepEqual([...statement.iterate()], [
        [1n, "first", Buffer.alloc(0), null],
        [2n, "middle", Buffer.from([1, 2]), "kept"],
        [9007199254740993n, "last", Buffer.from([0, 255]), null],
      ]);
      assert.deepEqual(bytes, before, "opening and reading a snapshot must not mutate the caller's bytes");
    } finally { snapshot.close(); }
  } finally { source.close(); }
});

test("the snapshot driver refuses writes and closing it invalidates its prepared statements", () => {
  const source = new Database(":memory:");
  try {
    source.exec("CREATE TABLE probe (id TEXT); INSERT INTO probe VALUES ('kept')");
    const snapshot = openSqliteSnapshot({ data: source.serialize() });
    const read = snapshot.prepare("SELECT id FROM probe");
    try {
      assert.throws(() => snapshot.prepare("INSERT INTO probe VALUES ('lost') RETURNING id").all(), {
        name: "SqliteError", code: "SQLITE_READONLY", message: "attempt to write a readonly database",
      });
      assert.deepEqual(read.all(), [{ id: "kept" }]);
    } finally { snapshot.close(); }
    assert.throws(() => read.all(), { name: "TypeError", message: "The database connection is not open" });
  } finally { source.close(); }
});

test("the configured Postgres pool limit is part of session-owner admission", async t => {
  const kernel = openPostgresKernel<unknown>({ connectionString: "postgres://unused:unused@127.0.0.1:1/unused", max: 1 });
  t.after(() => kernel.close());
  assert.equal(kernelSessionPoolMax({ kernel }), 1);
  await assert.rejects(withKernelSessionLock({ kernel, key: "pool-capacity-probe", run: async () => assert.fail("a one-connection pool cannot run the owner") }), {
    message: "A database session owner requires a PostgreSQL pool with at least 2 connections.",
  });
});

test("erasing the content schema preserves the kernel and its transaction boundary", async t => {
  const raw = new Database(":memory:");
  t.after(() => { raw.close(); });
  raw.exec("CREATE TABLE probe (value TEXT PRIMARY KEY)");
  const kernel = contentKernel({ store: raw });
  const erased = schemaErasedKernel({ store: kernel });
  assert.equal(contentKernel({ store: kernel }), kernel);
  assert.equal(erased, kernel);
  assert.equal(schemaErasedKernel({ store: { $client: raw } }), erased);
  await assert.rejects(kernel.transaction(async () => {
    await erased.run(db => sql`INSERT INTO probe VALUES ('rolled-back')`.execute(db));
    assert.deepEqual(await kernel.query(sql`SELECT value FROM probe`), [{ value: "rolled-back" }]);
    throw new Error("cancel seed");
  }), { message: "cancel seed" });
  assert.deepEqual(raw.prepare("SELECT value FROM probe").all(), []);
});

test("same-file locking crosses from a Tovu shim into a direct Jini kernel", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "j02-locks-"));
  const file = path.join(dir, "probe.db");
  const a = new Database(file);
  const b = new Database(file);
  try {
    a.pragma("journal_mode = WAL");
    a.exec("CREATE TABLE probe (value TEXT NOT NULL)");
    const ka = sqliteKernel({ source: a });
    const kb = jiniSqliteKernel({ source: b });
    await ka.transaction(async () => {
      await ka.execute(sql`INSERT INTO probe VALUES ('nested probe')`);
      await assert.rejects(kb.transaction(async () => {}), /another connection to the same database file/);
      await assert.rejects(kb.run(() => undefined), /another connection to the same database file/);
    });
    await Promise.all([
      ka.transaction(() => ka.execute(sql`INSERT INTO probe VALUES ('a')`)),
      kb.transaction(() => kb.execute(sql`INSERT INTO probe VALUES ('b')`)),
    ]);
    assert.deepEqual(await kb.query(sql`SELECT value FROM probe ORDER BY value`), [{ value: "a" }, { value: "b" }, { value: "nested probe" }]);
    // Native types must remain available to old Tovu consumers without a cast.
    const native: Database.Database = sqliteClientOf({ source: { $client: a } });
    const reverse: Database.Database | undefined = sqliteConnectionOf({ kernel: ka });
    assert.equal(native, a);
    assert.equal(reverse, a);
  } finally {
    a.close();
    b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runner defaults preserve separate content and chat ledgers, no-op reruns and Tovu errors", async () => {
  const kernel = openMemorySqliteKernel<unknown>();
  const makeStep = (id: string, table: string): MigrationStep<KyselyKernel<unknown>> => ({
    id, checksum: createHash("sha256").update(id).digest("hex"),
    up: (db) => db.execute(sql`CREATE TABLE ${sql.table(table)} (id INTEGER PRIMARY KEY)`),
  });
  const content = makeStep("0000_content_probe", "content_probe");
  const chat = makeStep("0000_chat_probe", "chat_probe");
  try {
    assert.equal(await hasLedger({ kernel, ledgerTable: LEDGER_TABLE }), false);
    assert.deepEqual(await runMigrations({ kernel, steps: [content] }), { applied: [content.id], alreadyApplied: [], notes: [] });
    assert.equal(await hasLedger({ kernel, ledgerTable: LEDGER_TABLE }), true);
    assert.deepEqual(await runMigrations({ kernel, steps: [chat] }, { ledgerTable: "tovu_chat_migrations" }), { applied: [chat.id], alreadyApplied: [], notes: [] });
    assert.deepEqual(await runMigrations({ kernel, steps: [content] }), { applied: [], alreadyApplied: [content.id], notes: [] });
    assert.deepEqual(await runMigrations({ kernel, steps: [chat] }, { ledgerTable: "tovu_chat_migrations" }), { applied: [], alreadyApplied: [chat.id], notes: [] });
    assert.deepEqual(await kernel.query(sql`SELECT id, checksum FROM tovu_migrations`), [{ id: content.id, checksum: content.checksum }]);
    assert.deepEqual(await kernel.query(sql`SELECT id, checksum FROM tovu_chat_migrations`), [{ id: chat.id, checksum: chat.checksum }]);
    await assert.rejects(runMigrations({ kernel, steps: [{ ...content, checksum: "f".repeat(64) }] }), MigrationChecksumError);
    const expected = "the database has migrations this runtime does not know (0000_content_probe); it was upgraded by a newer Tovu — run that version";
    assert.equal(new UnknownAppliedMigrationError([content.id], "Tovu").message, expected);
    await assert.rejects(runMigrations({ kernel, steps: [] }), (error: unknown) => {
      assert.ok(error instanceof UnknownAppliedMigrationError);
      assert.equal(error.message, expected);
      assert.deepEqual(error.ids, [content.id]);
      return true;
    });
  } finally {
    await kernel.close();
  }
});

test("PGlite compaction reads the Tovu ledger and copies drop the Tovu owner lock", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "j02-ops-"));
  const dataDir = path.join(dir, "source");
  const kernel = openPgliteKernel<unknown>({ dataDir });
  try {
    await kernel.execute(sql`CREATE TABLE tovu_migrations (id TEXT PRIMARY KEY)`);
    await assert.rejects(storageOps({ kernel }).compactAndVerify(), { message: "the migration ledger tovu_migrations is empty after compacting" });
    await kernel.execute(sql`INSERT INTO tovu_migrations VALUES ('0000_probe')`);
    await storageOps({ kernel }).compactAndVerify();
    fs.writeFileSync(path.join(dataDir, OWNER_LOCK_FILE), String(process.pid));
    const target = path.join(dir, "copy");
    await storageOps({ kernel }).copyTo(target);
    assert.equal(fs.existsSync(path.join(target, OWNER_LOCK_FILE)), false);
    const copy = openPgliteKernel<unknown>({ dataDir: target });
    try {
      assert.deepEqual(await copy.query(sql`SELECT id FROM tovu_migrations`), [{ id: "0000_probe" }]);
    } finally {
      await copy.close();
    }
  } finally {
    await kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unsupported Postgres copies retain Tovu operator guidance without a server connection", async () => {
  const base = openMemorySqliteKernel<unknown>();
  try {
    for (const [transport, reason] of [
      ["node-postgres", "a Postgres site is backed up by its provider; use the move/transfer tools to copy it"],
      ["pglite-socket", "a PGlite socket client copies through its owner's exclusive window (pass pgliteOwner)"],
    ] as const) {
      const kernel = { ...base, dialect: "postgres" as const, transport };
      await assert.rejects(storageOps({ kernel }).copyTo("/never"), (error: unknown) => {
        assert.ok(error instanceof StorageOpNotSupportedError);
        assert.equal(error.message, `storage op copyTo is not supported on the ${transport} driver: ${reason}`);
        return true;
      });
      await assert.rejects(kernel.transaction(async () => storageOps({ kernel }).copyTo("/never")), /must be called outside a transaction/);
    }
  } finally {
    await base.close();
  }
});

test("owner shims preserve Tovu socket names, low-memory settings and private directory checks", () => {
  const dataDir = path.join(os.tmpdir(), "j02-never-opened");
  const key = createHash("sha256").update(path.resolve(dataDir)).digest("hex").slice(0, 8);
  assert.equal(defaultPgliteSocketDir({ dataDir }, { home: "/short" }), path.join("/short", ".tovu", "run", key));
  assert.equal(defaultPgliteSocketDir({ dataDir }, { home: "/" + "deep/".repeat(50) }), path.join("/tmp", `tovu-${process.getuid?.() ?? "user"}`, key));
  assert.deepEqual(pgliteLowMemoryStartParams({ pglite: PGlite }), [
    ...PGlite.defaultStartParams,
    "-c", "shared_buffers=16MB",
    "-c", "work_mem=1MB",
    "-c", "maintenance_work_mem=8MB",
    "-c", "wal_buffers=256kB",
    "-c", "max_connections=1",
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "j02-owner-"));
  try {
    const release = acquireOwnerLock({ dataDir: dir });
    try {
      assert.equal(fs.readFileSync(path.join(dir, OWNER_LOCK_FILE), "utf8").trim(), String(process.pid));
      assert.throws(() => acquireOwnerLock({ dataDir: dir }), PgliteOwnerLockedError);
    } finally {
      release();
    }
    assert.equal(fs.existsSync(path.join(dir, OWNER_LOCK_FILE)), false);
    // Disposable stand-in for the /tmp/tovu-<uid>/<key> fallback; force the same parent check.
    const parent = path.join(dir, "private-parent");
    fs.mkdirSync(parent, { mode: 0o755 });
    fs.chmodSync(parent, 0o755);
    assert.throws(() => ensurePrivateDir({ dir: path.join(parent, "socket") }, { privateParent: true }), /not a 0700 directory owned by this user/);
    fs.chmodSync(parent, 0o700);
    ensurePrivateDir({ dir: path.join(parent, "socket") }, { privateParent: true });
    assert.equal(fs.statSync(path.join(parent, "socket")).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Use lexical /tmp, as the real fallback does, without touching /tmp/tovu-<uid>.
  const fallbackParent = fs.mkdtempSync("/tmp/j02-private-");
  try {
    fs.chmodSync(fallbackParent, 0o755);
    assert.throws(() => ensurePrivateDir({ dir: path.join(fallbackParent, "socket") }), /not a 0700 directory owned by this user/);
    fs.chmodSync(fallbackParent, 0o700);
    ensurePrivateDir({ dir: path.join(fallbackParent, "socket") });
    assert.equal(fs.statSync(path.join(fallbackParent, "socket")).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(fallbackParent, { recursive: true, force: true });
  }
});
