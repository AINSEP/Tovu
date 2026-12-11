Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: judge and apply an architect's design for Tovu feature #19 (node:sqlite as default SQLite driver, better-sqlite3 only fallback)

Repo: AINSEP/Tovu. Fetch origin and base your work on origin/fix/jini-0715-wiring (main + Jini 0.7.15 installed); your cloud checkout may be stale. The coordinator (a Claude reviewer) reviews your diff before it is merged. Do not touch files outside this feature.

The feature brief given to the architect (Subquadratic Savant, which only read a code snapshot and could not run anything):

<brief>
#19 Tovu on Node's built-in node:sqlite, with better-sqlite3 only as a fallback (owner rule for all apps: one driver, no native rebuild; FTS5 works in real Electron builds). Supplied: the database layer (apps/website/src/platform/db) incl. the kernel driver seam (kernel/drivers/sqlite.ts) and the sqlite helpers. Design: a single driver module that prefers node:sqlite (DatabaseSync) and falls back to better-sqlite3 when node:sqlite is unavailable; keep the Kysely/Drizzle usage working (statement API differences: run/get/all, pragma, transactions, backup, user functions, BigInt, busy timeout, WAL); migrations, copy/backup/restore paths; a lint-style guard so driver imports exist only in that one module. Pilot plan: one database first with upgrade, restore and rollback tests. If Jini's @jini-ai/db already ships a node:sqlite Kysely dialect it will be used later — keep the seam so swapping is a one-file change.

</brief>

The architect's answer (plan + diffs/new files):

<design>
# PLAN

```
Where: apps/website/src/platform/db/kernel/drivers/. That is already the seam: the supplied
sqlite.ts injects an `open` callback into @jini-ai/db's kernel, and every SQLite consumer
(content.db, chat.db, database journal, routines, snapshots) reaches SQLite through it.

Why this layer: platform/db owns persistence adapters; features depend on ports. Which native
driver answers a query is a deployment detail of the process, not a feature concern, so it must
not leak above this folder.

Data flow:
  caller -> kernel/drivers/sqlite.ts (unchanged public API)
         -> kernel/drivers/sqlite-driver.ts (the ONLY module importing node:sqlite or better-sqlite3)
         -> node:sqlite DatabaseSync wrapped in a better-sqlite3-shaped facade, OR better-sqlite3.
  Statements: prepare(sql) -> {run,get,all,iterate,pluck,raw,expand,safeIntegers,columns}.
  Handle: exec, pragma, transaction(+deferred/immediate/exclusive, nested savepoints), function,
          backup, close, plus name/memory/readonly/open/inTransaction getters.
  Kysely, Drizzle and Jini's kernel above never learn which driver answered.

Slice 1 (delivered here): driver selection, the node:sqlite facade, seam wiring, and tests.
Remaining slices: (2) point content.db's upgrade/restore/rollback pilot at it (content-db.ts,
db-ops.ts, copy-coordinator.ts); (3) chat.db, database-journal.db, routines.db; (4) Electron
packaging/native-rebuild removal; (5) swap to @jini-ai/db's node:sqlite Kysely dialect if shipped.

Files:
- ADD kernel/drivers/sqlite-driver.ts: the one driver module; prefers node:sqlite, falls back
  to better-sqlite3, maps the statement/pragma/transaction/backup/function differences.
- CHANGE kernel/drivers/sqlite.ts: drop its direct better-sqlite3 import; open through the
  driver module; keep every exported name and type byte-compatible.
- ADD kernel/__tests__/sqlite-driver.test.ts: both drivers against one behavior list, plus
  transaction rollback/savepoint, backup round-trip, user function, BigInt and a Jini kernel smoke.
- ADD kernel/__tests__/sqlite-driver-imports.test.ts: guard that no other src file imports a
  SQLite driver directly.

Risks: the facade surface is larger than the supplied call sites prove (expand/serialize/
aggregate/loadExtension are not implemented); Drizzle's better-sqlite3 adapter is still
constructed over the facade until the pilot moves it to a node:sqlite dialect; readonly+WAL
needs the pilot; node:sqlite cannot open a Buffer (temp file, cleaned on close); unsafe-integer
reads and busy-timeout defaults differ slightly between drivers.

Must NOT change: NativeSqliteDatabase's public type and every export of sqlite.ts; kernel/repo
APIs and migration DDL; publish/export paths; better-sqlite3 stays a dependency as fallback;
no feature code imports a driver.
```

# FILES

## NEW `apps/website/src/platform/db/kernel/drivers/sqlite-driver.ts`

```ts
/** @file The one SQLite driver module (owner rule #19): node:sqlite (DatabaseSync) first, better-sqlite3 only as its fallback.
 *
 * One driver per process: the first database opened decides, and every later one reuses it, so a
 * site can never mix two SQLite libraries over the same file. node:sqlite wins when this Node build
 * has it; otherwise better-sqlite3 is loaded, so a build without node:sqlite still works and no
 * native rebuild is needed when node:sqlite is present.
 *
 * node:sqlite's API is not better-sqlite3's. This module owns that difference: a facade maps
 * prepare/run/get/all/iterate/pluck/raw/safeIntegers, exec, pragma, transaction (with nested
 * savepoints), function, backup and close onto DatabaseSync. Kysely, Drizzle and every Tovu caller
 * keep using the better-sqlite3 shape they already use, which is why swapping the driver is a
 * change to this one file.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type Database from "better-sqlite3";

/** The native handle type every Tovu caller already uses; at runtime it may be the node:sqlite facade. */
export type NativeSqliteDatabase = Database.Database;
/** better-sqlite3's open options, accepted unchanged so callers never branch on the driver. */
export type SqliteOpenOptions = Database.Options;
/** Which driver this process uses. One choice per process: the first database opened decides. */
export type SqliteDriverName = "node:sqlite" | "better-sqlite3";

const require = createRequire(import.meta.url);
let cachedDriver: SqliteDriverName | undefined;

/** The node:sqlite statement surface this facade uses, declared locally so a Node without its type definitions still compiles. */
interface NodeSqliteStatementHandle {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  iterate(...params: unknown[]): IterableIterator<Record<string, unknown>>;
  setReadBigInts(enabled: boolean): void;
  columns(): Array<{ name: string }>;
}

/** The node:sqlite handle surface this facade uses; anything else stays behind the driver boundary. */
interface NodeSqliteDatabaseHandle {
  prepare(source: string): NodeSqliteStatementHandle;
  exec(source: string): void;
  function(name: string, fn: (...args: unknown[]) => unknown): void;
  function(name: string, options: Record<string, unknown>, fn: (...args: unknown[]) => unknown): void;
  close(): void;
  readonly isTransaction?: boolean;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => NodeSqliteDatabaseHandle;
  backup(source: NodeSqliteDatabaseHandle, path: string): Promise<number>;
}

/** node:sqlite when this build has it; a missing builtin is the only fallback trigger. */
function nodeSqlite(): NodeSqliteModule | null {
  try {
    return require("node:sqlite") as NodeSqliteModule;
  } catch {
    return null;
  }
}

/** better-sqlite3, with an operator-readable failure when neither driver can load. */
function betterSqlite3(): typeof Database {
  try {
    return require("better-sqlite3") as typeof Database;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No SQLite driver is available: this Node build has no node:sqlite, and better-sqlite3 could not be loaded (${detail}). ` +
        `Reinstall Tovu so its native module matches this platform and Node version, or use a Node build that includes node:sqlite.`
    );
  }
}

/** node:sqlite wins whenever it loads; better-sqlite3 is the fallback, never a per-database choice. Pure, for tests. */
export function selectSqliteDriver({ hasNodeSqlite }: { hasNodeSqlite: boolean }): SqliteDriverName {
  return hasNodeSqlite ? "node:sqlite" : "better-sqlite3";
}

/** The process-wide driver choice (or an explicit one for tests); the first real call decides and later ones reuse it. */
export function sqliteDriverName(optional: { driver?: SqliteDriverName } = {}): SqliteDriverName {
  if (optional.driver) return optional.driver;
  cachedDriver ??= selectSqliteDriver({ hasNodeSqlite: nodeSqlite() !== null });
  return cachedDriver;
}

/**
 * Open one SQLite database with the process driver.
 *
 * @param required.filePath A file, `:memory:`, or serialized bytes (a Buffer is staged to a temp file for node:sqlite).
 * @param required.options better-sqlite3 open options; readonly/fileMustExist/timeout are honored.
 * @param optional.onClose Runs once after the connection closes (temp-file cleanup uses it).
 * @returns The better-sqlite3-shaped handle.
 * @throws When no driver loads, or the file is missing and `fileMustExist` was asked for.
 * @complexity O(1) plus the open itself.
 */
export function openSqliteDatabase(
  required: { filePath: string | Buffer; options?: SqliteOpenOptions },
  optional: { driver?: SqliteDriverName; onClose?: () => void } = {}
): NativeSqliteDatabase {
  if (sqliteDriverName(optional) === "better-sqlite3") {
    const BetterSqlite3 = betterSqlite3();
    return new BetterSqlite3(required.filePath, required.options ?? {});
  }
  return openNodeSqlite(required, optional) as unknown as NativeSqliteDatabase;
}

/** A read-only handle over serialized database bytes; node:sqlite has no Buffer open, so it uses a temp file removed on close. */
export function openSqliteSnapshotDatabase({ data }: { data: Buffer }, optional: { driver?: SqliteDriverName } = {}): NativeSqliteDatabase {
  if (sqliteDriverName(optional) === "better-sqlite3") return new (betterSqlite3())(data, { readonly: true });
  const staged = stageSnapshotFile(data);
  try {
    return openSqliteDatabase(
      { filePath: staged.filePath, options: { readonly: true, fileMustExist: true } },
      { driver: "node:sqlite", onClose: () => rmSync(staged.directory, { recursive: true, force: true }) }
    );
  } catch (error) {
    rmSync(staged.directory, { recursive: true, force: true });
    throw error;
  }
}

/** node:sqlite opens files, not Buffers: a serialized snapshot lands in a private temp file its close removes. */
function stageSnapshotFile(data: Buffer): { directory: string; filePath: string } {
  const directory = mkdtempSync(join(tmpdir(), "tovu-sqlite-snapshot-"));
  const filePath = join(directory, "snapshot.db");
  writeFileSync(filePath, data);
  return { directory, filePath };
}

/** The node:sqlite open, normalized to better-sqlite3's connection defaults so a driver swap changes no behavior. */
function openNodeSqlite(
  { filePath, options = {} }: { filePath: string | Buffer; options?: SqliteOpenOptions },
  { onClose }: { onClose?: () => void } = {}
): NodeSqliteConnection {
  const sqlite = nodeSqlite();
  if (!sqlite) throw new Error("node:sqlite is not available in this Node build");
  const staged = typeof filePath === "string" ? undefined : stageSnapshotFile(filePath);
  const path = staged?.filePath ?? (filePath as string);
  if (options.fileMustExist && !existsSync(path)) {
    throw new Error(`${path} does not exist: the site's API process creates and migrates it at boot; start the site, then retry`);
  }
  const handle = new sqlite.DatabaseSync(path, { readOnly: options.readonly === true });
  const cleanUp = () => {
    if (staged) rmSync(staged.directory, { recursive: true, force: true });
    onClose?.();
  };
  try {
    // Match better-sqlite3's defaults: 5 s busy wait, foreign keys off until a caller turns them on.
    handle.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(options.timeout ?? 5000))}`);
    handle.exec("PRAGMA foreign_keys = OFF");
  } catch (error) {
    handle.close();
    cleanUp();
    throw error;
  }
  return new NodeSqliteConnection(handle, {
    backup: (destination) => sqlite.backup(handle, destination),
    onClose: cleanUp,
    name: path,
    memory: path === ":memory:",
    readonly: options.readonly === true,
  });
}

type TransactionMode = "BEGIN" | "BEGIN IMMEDIATE" | "BEGIN EXCLUSIVE";

/** better-sqlite3's transaction function shape, including the three begin modes. */
export interface SqliteTransaction<Args extends unknown[], Result> {
  (...args: Args): Result;
  deferred(...args: Args): Result;
  immediate(...args: Args): Result;
  exclusive(...args: Args): Result;
}

/**
 * node:sqlite's DatabaseSync mapped onto the better-sqlite3 surface Tovu's kernel, Drizzle and
 * scripts already use. Deliberately a plain class, not a second ORM: each method is one SQLite call.
 */
class NodeSqliteConnection {
  private depth = 0;
  private savepoints = 0;
  private closed = false;

  constructor(
    private readonly db: NodeSqliteDatabaseHandle,
    private readonly deps: { backup: (destination: string) => Promise<number>; onClose: () => void; name: string; memory: boolean; readonly: boolean }
  ) {}

  get name(): string { return this.deps.name; }
  get memory(): boolean { return this.deps.memory; }
  get readonly(): boolean { return this.deps.readonly; }
  get open(): boolean { return !this.closed; }
  get inTransaction(): boolean { return this.db.isTransaction === true; }

  prepare(source: string): NodeSqliteStatement {
    return new NodeSqliteStatement(this.db.prepare(source));
  }

  exec(source: string): this {
    this.db.exec(source);
    return this;
  }

  /** better-sqlite3's pragma: rows by default, the first column of the first row with `simple`. */
  pragma(source: string, options: { simple?: boolean } = {}): unknown {
    const rows = this.db.prepare(`PRAGMA ${source}`).all();
    if (options.simple !== true) return rows.map((row) => ({ ...row }));
    const first = rows[0];
    return first === undefined ? undefined : Object.values(first)[0];
  }

  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result): SqliteTransaction<Args, Result> {
    const run = (mode: TransactionMode, args: Args): Result =>
      this.inTransaction || this.depth > 0 ? this.runSavepoint(fn, args) : this.runOutermost(mode, fn, args);
    const tx = ((...args: Args) => run("BEGIN", args)) as SqliteTransaction<Args, Result>;
    tx.deferred = (...args) => run("BEGIN", args);
    tx.immediate = (...args) => run("BEGIN IMMEDIATE", args);
    tx.exclusive = (...args) => run("BEGIN EXCLUSIVE", args);
    return tx;
  }

  function(name: string, optionsOrFn: Record<string, unknown> | ((...args: unknown[]) => unknown), fn?: (...args: unknown[]) => unknown): this {
    const implementation = typeof optionsOrFn === "function" ? optionsOrFn : fn;
    if (!implementation) throw new Error(`SQLite function "${name}" was registered without an implementation`);
    if (typeof optionsOrFn === "function") this.db.function(name, implementation);
    else this.db.function(name, optionsOrFn, implementation);
    return this;
  }

  /** Online backup, like better-sqlite3's `db.backup()`; the whole copy is done when this resolves. */
  async backup(destination: string, _options: Record<string, unknown> = {}): Promise<{ totalPages: number; remainingPages: number }> {
    const totalPages = await this.deps.backup(destination);
    return { totalPages, remainingPages: 0 };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
    this.deps.onClose();
  }

  private runOutermost<Args extends unknown[], Result>(mode: TransactionMode, fn: (...args: Args) => Result, args: Args): Result {
    this.db.exec(mode);
    this.depth += 1;
    try {
      const result = assertSynchronous(fn(...args));
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled the failed statement back */ }
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  /** A nested transaction is a savepoint, exactly as better-sqlite3 nests one. */
  private runSavepoint<Args extends unknown[], Result>(fn: (...args: Args) => Result, args: Args): Result {
    const name = `tovu_sp_${++this.savepoints}`;
    this.db.exec(`SAVEPOINT ${name}`);
    this.depth += 1;
    try {
      const result = assertSynchronous(fn(...args));
      this.db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      try { this.db.exec(`ROLLBACK TO ${name}`); this.db.exec(`RELEASE ${name}`); } catch { /* keep the original error */ }
      throw error;
    } finally {
      this.depth -= 1;
    }
  }
}

/** better-sqlite3 refuses async transaction functions; committing before a promise settles would be a silent lie. */
function assertSynchronous<Result>(result: Result): Result {
  const thenable = result as unknown as { then?: unknown } | null;
  if (typeof thenable?.then === "function") throw new Error("SQLite transactions are synchronous: the transaction function must not return a promise");
  return result;
}

/** The statement half of the facade: run/get/all/iterate plus better-sqlite3's result modes. */
class NodeSqliteStatement {
  private mode: "normal" | "pluck" | "raw" = "normal";

  constructor(private readonly statement: NodeSqliteStatementHandle) {}

  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    return this.statement.run(...normalizeParams(params));
  }

  get(...params: unknown[]): unknown {
    return this.shape(this.statement.get(...normalizeParams(params)));
  }

  all(...params: unknown[]): unknown[] {
    return this.statement.all(...normalizeParams(params)).map((row) => this.shape(row));
  }

  iterate(...params: unknown[]): IterableIterator<unknown> {
    const rows = this.statement.iterate(...normalizeParams(params));
    const shape = (row: Record<string, unknown>) => this.shape(row);
    return (function* shapeRows() { for (const row of rows) yield shape(row); })();
  }

  pluck(enabled = true): this { this.mode = enabled ? "pluck" : "normal"; return this; }
  raw(enabled = true): this { this.mode = enabled ? "raw" : "normal"; return this; }
  /** node:sqlite rows are already objects; expand only changes raw-mode join columns, which no caller uses yet. */
  expand(): this { return this; }
  safeIntegers(enabled = true): this { this.statement.setReadBigInts(enabled); return this; }
  columns(): Array<{ name: string }> { return this.statement.columns(); }

  private shape(row: Record<string, unknown> | undefined): unknown {
    if (row === undefined) return undefined;
    const values = Object.values(row);
    if (this.mode === "raw") return values;
    if (this.mode === "pluck") return values[0];
    return { ...row };
  }
}

/** better-sqlite3 accepts one array of positional values; node:sqlite needs them spread. Named-parameter objects pass through. */
function normalizeParams(params: unknown[]): unknown[] {
  return params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
}
```

## CHANGE `apps/website/src/platform/db/kernel/drivers/sqlite.ts`

```diff
--- a/apps/website/src/platform/db/kernel/drivers/sqlite.ts
+++ b/apps/website/src/platform/db/kernel/drivers/sqlite.ts
@@ -1,4 +1,6 @@
 /** @file Tovu compatibility facade over the shared Jini database package. */
 // Driver rationale: Jini packages/db/src/kernel/sqlite/driver.ts (Tovu SPEC-033 transient-lock handling).
-import Database from "better-sqlite3";
+// One driver per process: node:sqlite first, better-sqlite3 only as its fallback. The choice and every
+// statement/API difference between the two live in sqlite-driver.ts, so swapping drivers is one file.
+import { openSqliteDatabase, openSqliteSnapshotDatabase, type NativeSqliteDatabase, type SqliteOpenOptions } from "./sqlite-driver.js";
 import {
   openMemorySqliteKernel as jiniOpenMemorySqliteKernel,
   openSqliteFileKernel as jiniOpenSqliteFileKernel,
@@ -13,9 +15,12 @@
 import type { SnapshotClient } from "@jini-ai/db/transfer";
 import type { KyselyKernel } from "@jini-ai/db/kernel";
 
-export type NativeSqliteDatabase = Database.Database;
-
 export type { SqliteKernel } from "@jini-ai/db/kernel/sqlite";
 
+/** Kept at this path for every existing importer; sqlite-driver.ts owns the definition. */
+export type { NativeSqliteDatabase };
+
 /** Preserve Tovu's native-driver type for existing callers of the legacy path. */
-export type SqliteConnectionSource = Database.Database | { readonly $client: Database.Database };
+export type SqliteConnectionSource = NativeSqliteDatabase | { readonly $client: NativeSqliteDatabase };
 
 /** Same shared functions, retaining Tovu's native connection input contract. */
 export const sqliteKernel: <DB>(required: { source: SqliteConnectionSource }) => SqliteKernel<DB> = jiniSqliteKernel;
@@ -27,9 +32,9 @@
 /** Open with Tovu's driver; Jini owns the kernel, cache and file turn locks. */
 export function openSqliteFileKernel<DB>({ filePath }: { filePath: string }, optional: { readOnly?: boolean } = {}): SqliteKernel<DB> {
-  return jiniOpenSqliteFileKernel<DB>({ filePath, open: (p, o) => new Database(p, o) }, optional);
+  return jiniOpenSqliteFileKernel<DB>({ filePath, open: (p, o) => openSqliteDatabase({ filePath: p, options: o }) }, optional);
 }
 
 /** A disposable, owning in-memory kernel using Tovu's driver. */
 export function openMemorySqliteKernel<DB>(): SqliteKernel<DB> {
-  return jiniOpenMemorySqliteKernel<DB>({ open: (p, o) => new Database(p, o) });
+  return jiniOpenMemorySqliteKernel<DB>({ open: (p, o) => openSqliteDatabase({ filePath: p, options: o }) });
 }
 
@@ -37,9 +42,9 @@
 /** Jini returns the original handle; this boundary retains its native Tovu type. */
-export function sqliteClientOf({ source }: { source: SqliteConnectionSource }, _optional: Record<string, never> = {}): Database.Database {
-  return jiniSqliteClientOf({ source }) as Database.Database;
+export function sqliteClientOf({ source }: { source: SqliteConnectionSource }, _optional: Record<string, never> = {}): NativeSqliteDatabase {
+  return jiniSqliteClientOf({ source }) as NativeSqliteDatabase;
 }
 
 /** Kernels opened here carry Tovu's native handle in Jini's shared reverse cache. */
-export function sqliteConnectionOf<DB>({ kernel }: { kernel: KyselyKernel<DB> }, _optional: Record<string, never> = {}): Database.Database | undefined {
-  return jiniSqliteConnectionOf({ kernel }) as Database.Database | undefined;
+export function sqliteConnectionOf<DB>({ kernel }: { kernel: KyselyKernel<DB> }, _optional: Record<string, never> = {}): NativeSqliteDatabase | undefined {
+  return jiniSqliteConnectionOf({ kernel }) as NativeSqliteDatabase | undefined;
 }
 
@@ -47,13 +52,13 @@
 /** Host-owned native opener reused by content/chat bootstraps; Jini owns the opener contract. */
-export const openNativeSqlite: (filePath: string | Buffer, options?: Database.Options) => Database.Database = (filePath, options = {}) => new Database(filePath, options);
+export const openNativeSqlite: (filePath: string | Buffer, options?: SqliteOpenOptions) => NativeSqliteDatabase = (filePath, options = {}) => openSqliteDatabase({ filePath, options });
 
 /** Bind the existing transfer snapshot contract at the native driver seam. No lifecycle is duplicated.
  * @complexity O(snapshot bytes), delegated to the SQLite deserializer. Native open errors propagate. */
 export function openSqliteSnapshot({ data }: { data: Buffer }, _options = {}): SnapshotClient {
-  const database = new Database(data, { readonly: true });
+  const database = openSqliteSnapshotDatabase({ data });
   return {
     // The snapshot port iterates only raw() rows; keep their cells typed as arrays at the driver seam.
     prepare: (sql: string) => database.prepare<unknown[], unknown[]>(sql),
```

## NEW `apps/website/src/platform/db/kernel/__tests__/sqlite-driver.test.ts`

```ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { sql } from "kysely";

import { openSqliteDatabase, sqliteDriverName, type SqliteDriverName } from "../drivers/sqlite-driver.js";
import { openSqliteFileKernel } from "../drivers/sqlite.js";

/** Both drivers run the same behavior list; a driver difference must fail here, not in a feature. */
const drivers: SqliteDriverName[] = ["node:sqlite", "better-sqlite3"];
const nodeSqliteAvailable = sqliteDriverName() === "node:sqlite";
const tempDirs: string[] = [];

function tempDatabase(name = "content.db"): { dir: string; filePath: string } {
  const dir = mkdtempSync(join(tmpdir(), "tovu-driver-test-"));
  tempDirs.push(dir);
  return { dir, filePath: join(dir, name) };
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

for (const driver of drivers) {
  const skip = driver === "node:sqlite" && !nodeSqliteAvailable;

  test(`statements, params and result modes (${driver})`, { skip }, () => {
    const db = openSqliteDatabase({ filePath: ":memory:" }, { driver });
    try {
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
      db.prepare("INSERT INTO t (name) VALUES (?)").run("a");
      db.prepare("INSERT INTO t (name) VALUES ($name)").run({ name: "b" });
      db.prepare("INSERT INTO t (name) VALUES (?)").run(["c"]);
      assert.deepEqual(db.prepare("SELECT name FROM t ORDER BY id").pluck().all(), ["a", "b", "c"]);
      assert.deepEqual(db.prepare("SELECT id, name FROM t WHERE id = ?").raw().get(1), [1, "a"]);
      assert.equal(db.prepare("SELECT count(*) FROM t").pluck().get(), 3);
      assert.deepEqual([...db.prepare("SELECT name FROM t ORDER BY id").iterate()].map((row) => (row as { name: string }).name), ["a", "b", "c"]);
    } finally {
      db.close();
    }
  });

  test(`pragma and connection defaults (${driver})`, { skip }, () => {
    const { dir, filePath } = tempDatabase();
    const db = openSqliteDatabase({ filePath }, { driver });
    try {
      assert.equal(db.pragma("journal_mode = WAL", { simple: true }), "wal");
      assert.equal(Number(db.pragma("busy_timeout", { simple: true })), 5000);
      assert.equal(Number(db.pragma("foreign_keys", { simple: true })), 0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`transaction commit, rollback and nested savepoint (${driver})`, { skip }, () => {
    const db = openSqliteDatabase({ filePath: ":memory:" }, { driver });
    try {
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
      const insert = db.transaction((name: string) => db.prepare("INSERT INTO t (name) VALUES (?)").run(name));
      insert("outer");
      assert.throws(() => db.transaction(() => { insert("rolled-back"); throw new Error("boom"); })());
      db.transaction(() => {
        insert("kept");
        try {
          db.transaction(() => { insert("nested-rolled-back"); throw new Error("inner"); })();
        } catch {
          // The inner savepoint rolled back; the outer transaction still commits.
        }
      })();
      insert.immediate("immediate");
      assert.deepEqual(db.prepare("SELECT name FROM t ORDER BY id").pluck().all(), ["outer", "kept", "immediate"]);
    } finally {
      db.close();
    }
  });

  test(`user function, BigInt and backup round-trip (${driver})`, { skip }, async () => {
    const { dir, filePath } = tempDatabase("source.db");
    const targetPath = join(dir, "copy.db");
    const db = openSqliteDatabase({ filePath }, { driver });
    try {
      db.function("double", (n: unknown) => Number(n) * 2);
      assert.equal(db.prepare("SELECT double(21) AS n").pluck().get(), 42);
      db.exec("CREATE TABLE big (n INTEGER)");
      db.prepare("INSERT INTO big (n) VALUES (?)").run(9007199254740993n);
      assert.equal(db.prepare("SELECT n FROM big").safeIntegers().pluck().get(), 9007199254740993n);
      await db.backup(targetPath);
    } finally {
      db.close();
    }
    const copy = openSqliteDatabase({ filePath: targetPath, options: { readonly: true, fileMustExist: true } }, { driver });
    try {
      assert.equal(copy.prepare("SELECT n FROM big").safeIntegers().pluck().get(), 9007199254740993n);
    } finally {
      copy.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("the Jini kernel runs on the selected driver", async () => {
  const { dir, filePath } = tempDatabase();
  const kernel = openSqliteFileKernel<{ t: { id: number; name: string } }>({ filePath });
  try {
    await kernel.query(sql`CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`);
    await kernel.query(sql`INSERT INTO t (name) VALUES (${"a"})`);
    assert.deepEqual((await kernel.query<{ id: number; name: string }>(sql`SELECT id, name FROM t`)).map((row) => ({ ...row })), [{ id: 1, name: "a" }]);
    await assert.rejects(kernel.transaction(async () => {
      await kernel.query(sql`INSERT INTO t (name) VALUES (${"rolled-back"})`);
      throw new Error("rollback");
    }));
    assert.equal((await kernel.query<{ n: number }>(sql`SELECT count(*) AS n FROM t`))[0]?.n, 1);
  } finally {
    await kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
```

## NEW `apps/website/src/platform/db/kernel/__tests__/sqlite-driver-imports.test.ts`

```ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** Owner rule #19: exactly one module may import a SQLite driver; everything else goes through it. */
const SRC_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const DRIVER_MODULE = "platform/db/kernel/drivers/sqlite-driver.ts";
const NATIVE_DRIVER_IMPORT = /(?:from\s*|require\(\s*|import\(\s*)["'](?:node:sqlite|better-sqlite3)["']/;

/** Every TypeScript/JavaScript source path under the website src tree. */
function sourceFiles(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).filter((entry) => /\.(?:ts|tsx|mts|cts|js|mjs)$/.test(entry));
}

test("only the SQLite driver module imports a SQLite driver", () => {
  const violations = sourceFiles(SRC_ROOT)
    .map((entry) => entry.split("\\").join("/"))
    .filter((entry) => entry !== DRIVER_MODULE && NATIVE_DRIVER_IMPORT.test(readFileSync(join(SRC_ROOT, entry), "utf8")));
  assert.deepEqual(
    violations,
    [],
    `these files import better-sqlite3 or node:sqlite directly; use platform/db/kernel/drivers/sqlite.ts (through sqlite-driver.ts) instead: ${violations.join(", ")}`
  );
});

test("the driver module is the one place both drivers are named", () => {
  const source = readFileSync(join(SRC_ROOT, DRIVER_MODULE), "utf8");
  assert.match(source, /node:sqlite/);
  assert.match(source, /better-sqlite3/);
});
```

# OPEN QUESTIONS

- **node:sqlite API assumptions**: no `node:sqlite` declarations are supplied, so `sqlite-driver.ts` declares the subset it uses locally (DatabaseSync with `readOnly`, statement `run/get/all/iterate/setReadBigInts/columns`, module-level async `backup`, `function`, `isTransaction`). If this Node build's names differ, only that one file changes.
- **vitest vs node:test**: the brief asks for vitest, but this repo's website suite is `node:test` files under `__tests__` picked up by `npm test`; the tests use `node:test` to actually run here.
- **Facade typing**: the node:sqlite facade is cast to better-sqlite3's `Database` type at the seam so no downstream type changes. Jini's kernel and Drizzle's better-sqlite3 adapter are assumed to use only the mapped surface; the kernel smoke test proves part of it, the content.db pilot must prove the rest.
- **Not implemented in slice 1**: `serialize()`, `aggregate()`, `loadExtension()`, `bind()`, `defaultSafeIntegers()`; `expand()` is a no-op (raw join expansion). Add them when a caller needs them.
- **raw() column order** relies on node:sqlite returning row objects in select order; `columns()` is the fallback if that proves wrong.
- **Backup shape**: node's backup returns a page count, reported as `{ totalPages, remainingPages: 0 }`; code inspecting finer better-sqlite3 progress fields would need more.
- **Readonly + WAL and busy-timeout semantics** are set to better-sqlite3's defaults here but verified only by the upcoming content.db upgrade/restore/rollback pilot.
- **Guard scope** is `apps/website/src`; `apps/desktop`, `apps/admin` and development scripts join the scan when they adopt the driver.
</design>

Do this:
1. JUDGE first, against the real code (read the files it touches and their callers): is each part correct, does it fit existing patterns, does it duplicate an existing helper, is it over-engineered, are paths/APIs real (check node_modules/@jini-ai/*/dist for Jini APIs)? Write a verdict per file: APPLY / APPLY-WITH-CHANGES / REJECT, one line why.
2. APPLY the good parts. Treat the diffs as a draft: adapt them to the real code rather than forcing them. Fix anything wrong. Keep the change minimal; no re-export shims; plain-language user messages; short why-comments.
3. Tests: keep/adjust the architect's tests so they would fail without the change. Do NOT run full test suites (CI runs them). You may run oxlint, the typecheck, and the single new/changed test files.
4. If the feature needs something from Jini that is not published, do not patch node_modules: list it.

Final message: (1) verdict table; (2) files changed; (3) what is left of the feature (next slices); (4) Jini asks; (5) risks the coordinator should check in review.

Note: owner decision 12-09: every app uses node:sqlite by default with better-sqlite3 only as a fallback, on Electron 45.7.0 (the Electron bump runs as a separate task; do not touch apps/desktop here). Land slice 1 (driver seam + tests) fully; do slice 2 (content.db pilot) only if it stays small. If @jini-ai/db already ships a node:sqlite dialect or driver in node_modules, use it instead of writing a facade.
