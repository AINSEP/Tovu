import { randomUUID } from "node:crypto";
import { after, describe } from "node:test";

import { sql } from "kysely";

import type { ContentDatabase } from "../../content-database.generated.js";
import { openPgliteKernel, type PgKernel } from "../drivers/pglite.js";
import { openPostgresKernel } from "../drivers/postgres.js";
import { type SqliteKernel, sqliteKernel } from "../drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { StorageDialect } from "@jini-ai/core/contracts/storage";
import { dropDatabase, freshPostgresDatabase } from "../../__tests__/postgres-database.js";
import { migrateContentDatabase } from "../../migrations/index.js";
import { openContentDb } from "../../sqlite/content-db.js";

/**
 * @file The contract-test matrix: run one suite against the content database on EVERY dialect,
 * so a converted repo is proven on SQLite and PGlite by the same assertions (idea from EmDash's
 * `describeEachDialect`). PGlite needs no server, so nothing is gated on an env var.
 *
 * Usage, in a `*.test.ts`:
 *
 * ```ts
 * describeEachDialect("PostRepoPort", {
 *   tables: ["posts", "post_revisions"],
 *   make: (kernel) => postRepoFor(kernel),
 * }, (makeRepo) => {
 *   test("saves", async () => { const repo = makeRepo(); … });
 * });
 * ```
 *
 * Or {@link eachDialect} for suites that already loop over an adapter list.
 *
 * - SQLite: every `make()` opens a fresh in-memory `content.db` (all migrations applied), as the
 *   existing suites do.
 * - PGlite: ONE in-memory instance per test file (instance + migrations cost seconds), with `tables`
 *   emptied before the repo's first call. Suites must make their repo before using it and run
 *   their tests one after another (node:test's default inside a file). Closed after the file.
 * - PostgreSQL (with TEST_CONTENT_POSTGRES=1): one disposable database per test process. It runs
 *   the same migration history and reset as PGlite, using the configured local fixture server.
 */

export type ContentKernel = KyselyKernel<ContentDatabase>;
export type SqliteContentKernel = SqliteKernel<ContentDatabase>;
export type PgContentKernel = PgKernel<ContentDatabase>;

export interface DialectOptions<R> {
  /** Content tables the suite writes; emptied (PGlite) before each `make()`. PostgreSQL likewise. */
  tables: readonly string[];
  /** One factory for every dialect — the point of a single query body. */
  make: (kernel: ContentKernel) => R;
}

export interface DialectCase<R> {
  /** `sqlite` or `pglite`: the label a suite prints. A real PostgreSQL run adds its own. */
  name: string;
  dialect: StorageDialect;
  make: () => R;
}

let sharedPg: PgContentKernel | undefined;
interface PostgresFixture {
  name: string;
  kernel: PgContentKernel;
  ready: Promise<void>;
}

let realPostgres: PostgresFixture | undefined;

// Registered at import (file level): an `after` registered inside a test would run after THAT test.
after(async () => {
  await Promise.all([sharedPg?.close(), closePostgresFixture(realPostgres)]);
});

async function closePostgresFixture(fixture: PostgresFixture | undefined): Promise<void> {
  // Suites that only use embedded stores never open the real fixture.
  if (fixture === undefined) return;
  try {
    // Tests can construct a repo without using it. Let its pending reset return the connection.
    await fixture.ready;
  } finally {
    await fixture.kernel.close().finally(() => dropDatabase({ database: fixture.name }));
  }
}

/** The file's shared in-memory PGlite content kernel, migrated to head (as a site's store is)
 *  before its first call. */
export function sharedPgContentKernel(): PgContentKernel {
  if (sharedPg === undefined) {
    const base = openPgliteKernel<ContentDatabase>();
    sharedPg = migratePgContent(base);
  }
  return sharedPg;
}

/** A fresh in-memory SQLite `content.db` (migrated) behind its kernel. */
export function freshSqliteContentKernel(): SqliteContentKernel {
  return sqliteKernel<ContentDatabase>({ source: openContentDb({ filePath: ":memory:" }) });
}

/** `kernel` with every call held until `pending` settles (the per-test table reset). */
export function heldUntil<DB>(kernel: KyselyKernel<DB>, pending: Promise<void>): KyselyKernel<DB> {
  return {
    ...kernel,
    ready: pending,
    run: async (fn) => (await pending, kernel.run(fn)),
    transaction: async (fn) => (await pending, kernel.transaction(fn)),
    query: async (statement) => (await pending, kernel.query(statement)),
    execute: async (statement) => (await pending, kernel.execute(statement)),
  };
}

function migratePgContent(base: PgContentKernel): PgContentKernel {
  const pending = migrateContentDatabase({ kernel: base as KyselyKernel<unknown> }).then(() => undefined);
  pending.catch(() => {});
  return heldUntil(base, pending);
}

function sharedRealPostgresFixture(): PostgresFixture {
  if (realPostgres === undefined) {
    // Test workers reset independently, including when multiple suites run in parallel.
    const name = `content_test_${randomUUID().replaceAll("-", "")}`;
    const connectionString = freshPostgresDatabase(name);
    const kernel = migratePgContent(openPostgresKernel<ContentDatabase>({ connectionString }));
    realPostgres = { name, kernel, ready: kernel.ready };
  }
  return realPostgres;
}

function emptiedRealPostgresKernel(tables: readonly string[]): PgContentKernel {
  const fixture = sharedRealPostgresFixture();
  // Serialize setup even when a previous test constructed a repo without awaiting a call.
  const kernel = resetPgContent(heldUntil(fixture.kernel, fixture.ready), tables);
  fixture.ready = kernel.ready;
  return kernel;
}

/** The shared PGlite content kernel with `tables` emptied before its first call. */
export function emptiedPgContentKernel(tables: readonly string[]): PgContentKernel {
  return resetPgContent(sharedPgContentKernel(), tables);
}

function resetPgContent(base: PgContentKernel, tables: readonly string[]): PgContentKernel {
  // Read-only suites need the migrated kernel immediately, without a reset.
  if (tables.length === 0) return base;
  // CASCADE: a suite that writes a parent table (`workspaces`) also empties the rows that reference it.
  const pending = base.execute(sql`TRUNCATE ${sql.join(tables.map((table) => sql.table(table)))} CASCADE`);
  pending.catch(() => {});
  return heldUntil(base, pending);
}

export function eachDialect<R>(options: DialectOptions<R>): DialectCase<R>[] {
  const cases: DialectCase<R>[] = [
    { name: "sqlite", dialect: "sqlite", make: () => options.make(freshSqliteContentKernel()) },
    { name: "pglite", dialect: "postgres", make: () => options.make(emptiedPgContentKernel(options.tables)) },
  ];
  // A live server and database-creation permissions are required for the optional third target.
  if (process.env.TEST_CONTENT_POSTGRES === "1") {
    cases.push({
      name: "postgres",
      dialect: "postgres",
      make: () => options.make(emptiedRealPostgresKernel(options.tables)),
    });
  }
  return cases;
}

export function describeEachDialect<R>(
  title: string,
  options: DialectOptions<R>,
  body: (make: () => R, dialect: StorageDialect) => void
): void {
  for (const each of eachDialect(options)) {
    describe(`${title} [${each.name}]`, () => body(each.make, each.dialect));
  }
}
