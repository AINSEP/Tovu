import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";

import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { optimisticConcurrencyVersions } from "../0042_optimistic_concurrency_versions.js";
import { blobGcJournal } from "../0048_blob_gc_journal.js";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";

const ID = "0051_postgres_bigint_counters";
const VERSION_TABLES = ["webhook_subscriptions", "external_mcp_servers", "identity_users", "roles", "policies", "workspaces"];
const COUNTERS = [...VERSION_TABLES.map(table => ({ table, column: "version", defaultValue: "1" })),
  { table: "blob_gc_journal", column: "attempts", defaultValue: "0" }];

async function seedHistoricalCounters({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}): Promise<void> {
  for (const table of VERSION_TABLES) await kernel.execute(sql`CREATE TABLE ${sql.table(table)} (id text PRIMARY KEY)`);
  await kernel.execute(sql`CREATE TABLE asset_blobs (id text PRIMARY KEY)`);
  const steps = [
    optimisticConcurrencyVersions({ checksum: MIGRATION_CHECKSUMS["0042_optimistic_concurrency_versions"] }, {}),
    blobGcJournal({ checksum: MIGRATION_CHECKSUMS["0048_blob_gc_journal"] }, {}),
  ];
  await runMigrations({ kernel, steps }, { ledgerTable: "counter_fixture_migrations" });
  for (const table of VERSION_TABLES) await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id, version) VALUES ('legacy', 2147483647)`);
  await kernel.execute(sql`INSERT INTO blob_gc_journal
    (workspace_id, storage_key, sha256, kind, reason, journaled_at, attempts)
    VALUES ('workspace', 'legacy', 'hash', 'original', 'manual', '2026-11-30', 2147483647)`);
}

async function counterType({ kernel, table, column }: { kernel: KyselyKernel<unknown>; table: string; column: string }, _optional = {}): Promise<string> {
  const rows = kernel.dialect === "postgres"
    ? await kernel.query<{ type: string }>(sql`SELECT data_type AS type FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`)
    : await kernel.query<{ type: string }>(sql`SELECT type FROM pragma_table_info(${table}) WHERE name = ${column}`);
  assert.equal(rows.length, 1);
  return rows[0]!.type.toLowerCase();
}

async function verifyCounterValues({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}): Promise<void> {
  for (const table of VERSION_TABLES) await kernel.execute(sql`INSERT INTO ${sql.table(table)} (id) VALUES ('default')`);
  await kernel.execute(sql`INSERT INTO blob_gc_journal
    (workspace_id, storage_key, sha256, kind, reason, journaled_at)
    VALUES ('workspace', 'default', 'hash', 'original', 'manual', '2026-11-30')`);
  for (const { table, column, defaultValue } of COUNTERS) {
    const key = table === "blob_gc_journal" ? "storage_key" : "id";
    const read = () => kernel.query(sql`SELECT ${sql.ref(key)} AS id, CAST(${sql.ref(column)} AS text) AS value FROM ${sql.table(table)} ORDER BY ${sql.ref(key)}`);
    assert.deepEqual(await read(), [{ id: "default", value: defaultValue }, { id: "legacy", value: "2147483647" }]);
    await kernel.execute(sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = 2147483648 WHERE ${sql.ref(key)} = 'legacy'`);
    assert.deepEqual(await read(), [{ id: "default", value: defaultValue }, { id: "legacy", value: "2147483648" }]);
    await assert.rejects(kernel.execute(sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = NULL WHERE ${sql.ref(key)} = 'legacy'`),
      { code: kernel.dialect === "postgres" ? "23502" : "SQLITE_CONSTRAINT_NOTNULL" });
  }
}

// owner decision 2026-11-30: test the real frozen DDL upgrade and the int4 boundary without masking type drift.
for (const dialect of ["postgres", "sqlite"] as const) {
  test(`[${dialect}] 0051 preserves counters and defaults, allows int8 values, and applies once`, async t => {
    const kernel = dialect === "postgres" ? openPgliteKernel<unknown>() : openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await seedHistoricalCounters({ kernel });
    for (const counter of COUNTERS) assert.equal(await counterType({ kernel, ...counter }), "integer");
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === ID);
    assert.ok(step, "the bigint correction must be registered");
    assert.equal(CONTENT_MIGRATIONS[CONTENT_MIGRATIONS.indexOf(step) - 1]?.id, "0050_ledger_actor_kind");
    assert.equal(step.checksum, MIGRATION_CHECKSUMS[ID]);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, [ID]);
    for (const counter of COUNTERS) assert.equal(await counterType({ kernel, ...counter }), dialect === "postgres" ? "bigint" : "integer");
    await verifyCounterValues({ kernel });
    assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, []);
  });
}
