import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { sql } from "kysely";

import { openMemorySqliteKernel, openNativeSqlite, openSqliteFileKernel, openSqliteSnapshot, sqliteConnectionOf } from "../drivers/sqlite.js";

function tempFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tovu-driver-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "content.db");
}

const builtin = isBuiltin("node:sqlite");
if (builtin) {
  test("the same contract passes with the builtin disabled", () => {
    // Separate processes keep the two SQLite libraries away from each other's file locks.
    const child = spawnSync(process.execPath, ["--no-experimental-sqlite", "--import", "tsx", import.meta.filename], {
      encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
  });
}

test("native, file and memory opens use the builtin when available", async t => {
  const filePath = tempFile(t);
  const db = openNativeSqlite(":memory:");
  db.close();
  assert.throws(() => db.prepare("SELECT 1"), { name: "TypeError", message: "The database connection is not open" });
  assert.throws(() => openNativeSqlite(filePath, { readonly: true }), { code: "SQLITE_CANTOPEN" });
  const memory = openMemorySqliteKernel();
  const file = openSqliteFileKernel({ filePath });
  try {
    assert.equal(sqliteConnectionOf({ kernel: memory })?.memory, true);
    assert.equal(sqliteConnectionOf({ kernel: file })?.name, filePath);
    const loaded = Object.keys(createRequire(import.meta.url).cache);
    assert.equal(loaded.some(path => path.includes("better-sqlite3") && path.endsWith(".node")), !builtin);
  } finally {
    await memory.close();
    await file.close();
  }
});

test("statements preserve ordered cells, bindings, blobs, exact integers and user functions", t => {
  const db = openNativeSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
  const insert = db.prepare("INSERT INTO t (name) VALUES (?)");
  assert.equal(insert.reader, false);
  assert.deepEqual(insert.run(["a"]), { changes: 1, lastInsertRowid: 1 });
  db.prepare("INSERT INTO t (name) VALUES ($name)").run({ name: "b" });
  insert.run("c");
  const names = db.prepare("SELECT name FROM t ORDER BY id");
  assert.equal(names.reader, true);
  assert.deepEqual(names.pluck().all(), ["a", "b", "c"]);
  assert.deepEqual([...names.pluck(false).iterate()], [{ name: "a" }, { name: "b" }, { name: "c" }]);
  assert.deepEqual(db.prepare("SELECT id AS x, name AS x, X'ff' FROM t WHERE id = ?").raw().get(1), [1, "a", Buffer.from([255])]);
  db.function("twice", (n: number) => n * 2);
  assert.equal(db.prepare("SELECT twice(21)").pluck().get(), 42);
  db.function("exact", { safeIntegers: true, deterministic: true }, (n: bigint) => n + 1n);
  assert.equal(db.prepare("SELECT exact(?)").safeIntegers().pluck().get(9007199254740993n), 9007199254740994n);
});

test("nested rollback, explicit begin modes and synchronous callbacks", t => {
  const db = openNativeSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE t (name TEXT UNIQUE)");
  const insert = db.transaction((name: string) => db.prepare("INSERT INTO t VALUES (?)").run(name));
  insert.deferred("first");
  assert.throws(() => db.transaction(() => { insert("lost"); throw new Error("cancel"); }).exclusive(), /cancel/);
  db.transaction(() => {
    assert.equal(db.inTransaction, true);
    assert.throws(() => db.transaction(() => { insert("nested"); insert("first"); })(), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    insert("kept");
  }).immediate();
  assert.throws(() => db.transaction(() => { insert("early"); return Promise.resolve(); })(), /promise/);
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.prepare("SELECT name FROM t ORDER BY rowid").pluck().all(), ["first", "kept"]);
});

test("WAL, lock timeout, readonly, no-create and online backup", async t => {
  const file = tempFile(t);
  assert.throws(() => openNativeSqlite(file, { fileMustExist: true }), { code: "SQLITE_CANTOPEN" });
  assert.equal(existsSync(file), false);
  const db = openNativeSqlite(file);
  try {
    assert.equal(db.pragma("journal_mode = WAL", { simple: true }), "wal");
    assert.equal(db.pragma("busy_timeout", { simple: true }), 5000);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
    db.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (9007199254740993)");
    const other = openNativeSqlite(file, { fileMustExist: true, timeout: 0 });
    try {
      assert.equal(other.pragma("busy_timeout", { simple: true }), 0);
      db.exec("BEGIN IMMEDIATE");
      assert.throws(() => other.exec("BEGIN IMMEDIATE"), { code: "SQLITE_BUSY" });
      db.exec("ROLLBACK");
    } finally { other.close(); }
    const copy = file + ".copy";
    const result = await db.backup(copy);
    assert.ok(result.totalPages > 0);
    assert.equal(result.remainingPages, 0);
    const reader = openNativeSqlite(copy, { readonly: true, fileMustExist: true });
    try {
      assert.equal(reader.prepare("SELECT n FROM t").safeIntegers().pluck().get(), 9007199254740993n);
      assert.throws(() => reader.exec("DELETE FROM t"), { code: "SQLITE_READONLY" });
    } finally { reader.close(); }
  } finally { db.close(); }
});

test("serialized copies are independent and transfer snapshots are readonly", t => {
  const db = openNativeSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE t (n INTEGER, b BLOB); INSERT INTO t VALUES (9007199254740993, X'00ff')");
  const bytes = db.serialize();
  const copy = openNativeSqlite(bytes);
  try { copy.exec("DELETE FROM t"); } finally { copy.close(); }
  // Isolate the OS temp root so this check can run concurrently with other snapshot tests.
  const root = mkdtempSync(join(tmpdir(), "tovu-transfer-test-"));
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR";
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    rmSync(root, { recursive: true, force: true });
  });
  process.env[key] = root;
  const snapshot = openSqliteSnapshot({ data: bytes });
  const read = snapshot.prepare("SELECT n, b FROM t").raw().safeIntegers();
  try {
    assert.deepEqual([...read.iterate()], [[9007199254740993n, Buffer.from([0, 255])]]);
    assert.throws(() => snapshot.prepare("DELETE FROM t RETURNING n").all(), { code: "SQLITE_READONLY" });
  } finally { snapshot.close(); }
  assert.throws(() => read.all(), /connection is not open/);
  assert.deepEqual(readdirSync(root), []);
});

test("Jini reads RETURNING rows, rolls back failed writes and queries FTS5", async t => {
  const kernel = openSqliteFileKernel({ filePath: tempFile(t) });
  try {
    await kernel.execute(sql`CREATE VIRTUAL TABLE posts USING fts5(title)`);
    await kernel.execute(sql`INSERT INTO posts VALUES (${"quiet river"})`);
    await assert.rejects(kernel.transaction(async () => {
      await kernel.execute(sql`INSERT INTO posts VALUES (${"wide river"})`);
      throw new Error("rollback");
    }), /rollback/);
    assert.deepEqual(await kernel.query(sql`SELECT title FROM posts WHERE posts MATCH ${"river"}`), [{ title: "quiet river" }]);
    await kernel.execute(sql`CREATE TABLE t (n INTEGER)`);
    assert.deepEqual(await kernel.query(sql`INSERT INTO t VALUES (${true}) RETURNING n`), [{ n: 1 }]);
  } finally { await kernel.close(); }
});
