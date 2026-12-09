import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { optimisticConcurrencyVersions, OPTIMISTIC_CONCURRENCY_VERSIONS_ID, OPTIMISTIC_CONCURRENCY_VERSIONS_STATEMENTS, OPTIMISTIC_CONCURRENCY_VERSION_TABLES } from "../0042_optimistic_concurrency_versions.js";
import { runMigrations } from "../runner.js";

test("0042 bootstrap exports initialize exactly the six editable version counters", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  assert.equal(OPTIMISTIC_CONCURRENCY_VERSIONS_ID, "0042_optimistic_concurrency_versions");
  assert.deepEqual(OPTIMISTIC_CONCURRENCY_VERSION_TABLES, ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"]);
  for (const table of ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"]) {
    await kernel.execute(sql`CREATE TABLE ${sql.table(table)} (id text PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO ${sql.table(table)} VALUES ('legacy')`);
  }
  for (const statement of OPTIMISTIC_CONCURRENCY_VERSIONS_STATEMENTS) await kernel.execute(sql.raw(statement));
  for (const table of ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"]) {
    assert.deepEqual(await kernel.query(sql`SELECT * FROM ${sql.table(table)}`), [{ id: "legacy", version: 1 }]);
  }
});

test("0042 propagates a mid-list failure, rolls back earlier versions and can retry", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  for (const table of ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"]) {
    await kernel.execute(sql`CREATE TABLE ${sql.table(table)} (id text PRIMARY KEY)`);
  }
  await kernel.execute(sql`ALTER TABLE roles ADD COLUMN version integer`);
  const step = optimisticConcurrencyVersions({ checksum: "d".repeat(64) }, {});
  assert.equal(step.id, "0042_optimistic_concurrency_versions");
  assert.equal(step.checksum, "d".repeat(64));
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: assert.fail })), { code: "SQLITE_ERROR", message: "duplicate column name: version" });
  assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_table_info('webhook_subscriptions') ORDER BY cid`), [{ name: "id" }]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_table_info('workspaces') ORDER BY cid`), [{ name: "id" }]);
  await kernel.execute(sql`ALTER TABLE roles DROP COLUMN version`);
  await kernel.transaction(() => step.up(kernel, { note: assert.fail }));
  await kernel.execute(sql`INSERT INTO workspaces (id) VALUES ('retry')`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM workspaces`), [{ id: "retry", version: 1 }]);
});

test("0042 gives all six legacy and new editable rows a non-null version of one", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  const tables = ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"] as const;
  for (const table of tables) {
    await kernel.execute(sql`CREATE TABLE ${sql.table(table)} (id TEXT PRIMARY KEY, label TEXT NOT NULL)`);
    await kernel.execute(sql`INSERT INTO ${sql.table(table)} VALUES ('legacy', ${`Original ${table}`})`);
  }
  const steps = [optimisticConcurrencyVersions({ checksum: "a".repeat(64) })];
  assert.deepEqual((await runMigrations({ kernel, steps })).applied, ["0042_optimistic_concurrency_versions"]);

  for (const table of tables) {
    await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, label) VALUES ('new', 'New row')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, label, version) VALUES ('bad', 'No version', NULL)`), {
      code: "SQLITE_CONSTRAINT_NOTNULL",
      message: `NOT NULL constraint failed: ${table}.version`,
    });
    assert.deepEqual(await kernel.query(sql`SELECT id, label, version FROM ${sql.table(table)} ORDER BY id`), [
      { id: "legacy", label: `Original ${table}`, version: 1 },
      { id: "new", label: "New row", version: 1 },
    ]);
  }
  assert.deepEqual((await runMigrations({ kernel, steps })).alreadyApplied, ["0042_optimistic_concurrency_versions"]);
});
