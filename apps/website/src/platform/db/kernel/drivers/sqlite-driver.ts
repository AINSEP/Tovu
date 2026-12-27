/** @file Adapt Node SQLite to the synchronous client shared by Jini, Drizzle and transfer. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import type { SqliteClient } from "@jini-ai/core/contracts/storage";
import { copySqliteInto } from "@jini-ai/db/kernel/sqlite";
import type Database from "better-sqlite3";

// Decide once. An open or query failure must never switch SQLite libraries on a live file.
const sqlite = process.getBuiltinModule("node:sqlite");
const require = createRequire(import.meta.url);

// Node 24.16 added these methods after the project's Node type definitions.
type Handle = DatabaseSync & {
  serialize?(name?: string): Uint8Array;
  deserialize?(data: Uint8Array): void;
};

export function openSqliteDatabase(file: string | Buffer, options: Database.Options = {}): Database.Database {
  if (!sqlite?.DatabaseSync) {
    try {
      const BetterSqlite = require("better-sqlite3") as typeof Database;
      return new BetterSqlite(file, options);
    } catch (error) {
      if (error instanceof Error && "code" in error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_DLOPEN_FAILED")) {
        throw new Error("SQLite could not start. Use a Node build with built-in SQLite or reinstall Tovu.", { cause: error });
      }
      throw error;
    }
  }
  // Jini's positional NodeSqliteConnection hides the statement metadata, raw rows and backup handle.
  const client = checked(() => openNodeDatabase(file, options));
  return client as unknown as Database.Database;
}

/** Where Node opens `file`, and how the connection names itself. */
function nodeDatabaseTarget(file: string | Buffer, options: Database.Options) {
  const { readonly = false, fileMustExist = false, timeout = 5000 } = options;
  const name = typeof file === "string" ? file.trim() : ":memory:";
  const memory = name === ":memory:" || name === "";
  if (memory && readonly && typeof file === "string") throw new TypeError("In-memory/temporary databases cannot be readonly");
  return { name, memory, path: memory ? name : diskPath({ name, fileMustExist, readonly }), readonly, timeout };
}

function diskPath({ name, fileMustExist, readonly }: { name: string; fileMustExist: boolean; readonly: boolean }): string {
  // Node interprets file: URLs. Keep literal filenames literal, and let SQLite enforce no-create atomically.
  const path = resolve(name);
  return fileMustExist && !readonly ? pathToFileURL(path).href + "?mode=rw" : path;
}

/** deserialize always creates a writable database. Use a private, genuinely read-only file for snapshots. */
function needsSnapshotFile(file: string | Buffer, readonly: boolean): file is Buffer {
  return Buffer.isBuffer(file) && (readonly || !("deserialize" in sqlite.DatabaseSync.prototype));
}

function openNodeDatabase(file: string | Buffer, options: Database.Options): NodeConnection {
  const target = nodeDatabaseTarget(file, options);
  const { readonly, timeout } = target;
  let path = target.path;
  let directory: string | undefined;
  let db: Handle | undefined;
  try {
    if (needsSnapshotFile(file, readonly)) {
      directory = mkdtempSync(join(tmpdir(), "tovu-sqlite-"));
      path = join(directory, "snapshot.db");
      writeFileSync(path, file, { mode: 0o600 });
    }
    db = new sqlite.DatabaseSync(path, { readOnly: readonly, timeout });
    if (!directory && Buffer.isBuffer(file)) db.deserialize?.(file);
    return new NodeConnection(db, target.name, target.memory, readonly, directory);
  } catch (error) {
    db?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

// Recovery, lock retries and migration policy branch on SQLite's symbolic result codes.
const codes: Record<number, string> = {
  1: "ERROR", 5: "BUSY", 6: "LOCKED", 8: "READONLY", 10: "IOERR", 11: "CORRUPT",
  13: "FULL", 14: "CANTOPEN", 19: "CONSTRAINT", 26: "NOTADB",
  275: "CONSTRAINT_CHECK", 787: "CONSTRAINT_FOREIGNKEY", 1299: "CONSTRAINT_NOTNULL",
  1555: "CONSTRAINT_PRIMARYKEY", 1811: "CONSTRAINT_TRIGGER", 2067: "CONSTRAINT_UNIQUE",
};

function rethrow(error: unknown): never {
  if (error instanceof Error && "errcode" in error && typeof error.errcode === "number") {
    const code = codes[error.errcode] ?? codes[error.errcode & 255];
    if (code) Object.assign(error, { name: "SqliteError", code: `SQLITE_${code}` });
  }
  throw error;
}

function checked<T>(work: () => T): T {
  try { return work(); } catch (error) { rethrow(error); }
}

type SqlFunction = (...args: SQLOutputValue[]) => SQLInputValue;

// Plain fields: the desktop typecheck enables erasableSyntaxOnly, which forbids parameter properties.
class NodeConnection implements SqliteClient {
  private readonly db: Handle;
  readonly name: string;
  readonly memory: boolean;
  readonly readonly: boolean;
  private readonly directory?: string;

  constructor(db: Handle, name: string, memory: boolean, readonly: boolean, directory?: string) {
    this.db = db;
    this.name = name;
    this.memory = memory;
    this.readonly = readonly;
    if (directory !== undefined) this.directory = directory;
  }

  get open() { return this.db.isOpen; }
  get inTransaction() { return this.open && this.db.isTransaction; }

  assertOpen() {
    if (!this.open) throw new TypeError("The database connection is not open");
  }

  prepare(source: string) {
    this.assertOpen();
    return checked(() => new NodeStatement(this, this.db.prepare(source)));
  }

  exec(source: string) {
    this.assertOpen();
    checked(() => this.db.exec(source));
    return this;
  }

  pragma(source: string, options: Database.PragmaOptions = {}) {
    const statement = this.prepare(`PRAGMA ${source}`);
    return options.simple ? statement.pluck().get() : statement.all();
  }

  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
    const wrap = (begin: string) => (...args: Args) => {
      // SQLite resolves repeated savepoint names to the innermost active one.
      const nested = this.inTransaction;
      this.exec(nested ? "SAVEPOINT tovu_nested" : begin);
      try {
        const result = fn(...args);
        if (typeof (result as { then?: unknown } | null)?.then === "function") {
          throw new TypeError("Transaction function cannot return a promise");
        }
        this.exec(nested ? "RELEASE tovu_nested" : "COMMIT");
        return result;
      } catch (error) {
        if (this.inTransaction) this.exec(nested ? "ROLLBACK TO tovu_nested; RELEASE tovu_nested" : "ROLLBACK");
        throw error;
      }
    };
    const tx = wrap("BEGIN");
    return Object.assign(tx, { default: tx, deferred: tx, immediate: wrap("BEGIN IMMEDIATE"), exclusive: wrap("BEGIN EXCLUSIVE") });
  }

  function(name: string, options: Database.RegistrationOptions | SqlFunction, fn?: SqlFunction) {
    if (typeof options === "function") this.db.function(name, options);
    else {
      if (!fn) throw new TypeError("A SQLite function needs a callback");
      const { safeIntegers = false, ...rest } = options;
      this.db.function(name, { ...rest, useBigIntArguments: safeIntegers }, fn);
    }
    return this;
  }

  async backup(destination: string, options?: Database.BackupOptions) {
    const totalPages = await sqlite.backup(this.db, destination, options ?? {}).catch(rethrow);
    return { totalPages, remainingPages: 0 };
  }

  serialize({ attached = "main" }: Database.SerializeOptions = {}) {
    if (this.db.serialize) return Buffer.from(this.db.serialize(attached));
    if (attached !== "main") throw new Error("Saving an attached database requires Node 24.16 or later.");
    // Older Node 24 builds only support synchronous copies through VACUUM INTO.
    const directory = mkdtempSync(join(tmpdir(), "tovu-sqlite-"));
    const targetPath = join(directory, "snapshot.db");
    try {
      copySqliteInto({ source: this.db, targetPath });
      return readFileSync(targetPath);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  close() {
    if (this.open) {
      this.db.close();
      if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    }
    return this;
  }
}

function cell(value: SQLOutputValue) {
  return value instanceof Uint8Array ? Buffer.from(value) : value;
}

// Kysely supplies one parameter array. Drizzle spreads it and direct callers can use named bindings.
function bindings(params: unknown[]): SQLInputValue[] {
  return (params.length === 1 && Array.isArray(params[0]) ? params[0] : params) as SQLInputValue[];
}

class NodeStatement {
  private plucked = false;
  readonly database: NodeConnection;
  private readonly statement: StatementSync;

  constructor(database: NodeConnection, statement: StatementSync) {
    this.database = database;
    this.statement = statement;
  }

  get reader() { return this.columns().length > 0; }
  columns() { return this.statement.columns(); }

  raw(enabled = true) {
    // Object.values would lose duplicate column names in Drizzle joins.
    this.statement.setReturnArrays(enabled);
    this.plucked = false;
    return this;
  }

  pluck(enabled = true) {
    this.raw(enabled);
    this.plucked = enabled;
    return this;
  }

  safeIntegers(enabled = true) {
    this.statement.setReadBigInts(enabled);
    return this;
  }

  private row(row: Record<string, SQLOutputValue> | undefined) {
    if (row === undefined) return undefined;
    if (Array.isArray(row)) return this.plucked ? cell(row[0]) : row.map(cell);
    const result = { ...row };
    for (const [key, value] of Object.entries(row)) result[key] = cell(value);
    return result;
  }

  private params(params: unknown[]) {
    this.database.assertOpen();
    return bindings(params);
  }

  run(...params: unknown[]) {
    const result = checked(() => this.statement.run(...this.params(params)));
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  get(...params: unknown[]) {
    return this.row(checked(() => this.statement.get(...this.params(params))));
  }

  all(...params: unknown[]) {
    return checked(() => this.statement.all(...this.params(params))).map(row => this.row(row));
  }

  *iterate(...params: unknown[]): IterableIterator<unknown> {
    try {
      for (const row of this.statement.iterate(...this.params(params))) yield this.row(row);
    } catch (error) { rethrow(error); }
  }
}
