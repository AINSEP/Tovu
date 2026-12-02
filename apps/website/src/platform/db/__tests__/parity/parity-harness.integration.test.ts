import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { openMemorySqliteKernel, sqliteConnectionOf } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { countingKernel, explainPlan, legacyParityFixture, migratedParityFixture } from "./parity-harness.js";

interface HarnessDatabase {
  harness_records: { id: number; label: string };
}

test("counting kernel records compiled SQL and parameters while preserving real write and read results", async (t) => {
  const kernel = openMemorySqliteKernel<HarnessDatabase>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE harness_records (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`);
  const counted = countingKernel(kernel);
  await counted.kernel.run(db => db.insertInto("harness_records").values({ id: 7, label: "written" }).execute());
  const rows = await counted.kernel.run(db => db.selectFrom("harness_records").select("label").where("id", "=", 7).execute());
  assert.deepEqual(rows, [{ label: "written" }]);
  assert.deepEqual(counted.statements, [
    { kind: "InsertQueryNode", sql: 'insert into "harness_records" ("id", "label") values (?, ?)', parameters: [7, "written"] },
    { kind: "SelectQueryNode", sql: 'select "label" from "harness_records" where "id" = ?', parameters: [7] },
  ]);
  assert.deepEqual(await kernel.query(sql`SELECT id, label FROM harness_records`), [{ id: 7, label: "written" }]);
});

test("counting kernel forwards raw parameters and returns rows while recording both raw operations", async (t) => {
  const kernel = openMemorySqliteKernel<HarnessDatabase>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE harness_records (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`);
  const counted = countingKernel(kernel);
  await counted.kernel.execute(sql`INSERT INTO harness_records (id, label) VALUES (${9}, ${"raw-written"})`);
  assert.deepEqual(await counted.kernel.query(sql`SELECT id, label FROM harness_records WHERE id = ${9}`), [
    { id: 9, label: "raw-written" },
  ]);
  assert.deepEqual(await counted.kernel.query(sql`SELECT id FROM harness_records WHERE id = ${8}`), []);
  assert.deepEqual(counted.statements, [
    { kind: "Raw", sql: "", parameters: [] }, { kind: "Raw", sql: "", parameters: [] }, { kind: "Raw", sql: "", parameters: [] },
  ]);
});

test("counting kernel preserves transaction rollback and a later successful commit", async (t) => {
  const kernel = openMemorySqliteKernel<HarnessDatabase>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE harness_records (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`);
  const counted = countingKernel(kernel);
  const failure = new Error("rollback harness write");
  await assert.rejects(() => counted.kernel.transaction(async () => {
    await counted.kernel.execute(sql`INSERT INTO harness_records VALUES (1, 'rolled back')`);
    throw failure;
  }), failure);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM harness_records`), []);
  const committed = await counted.kernel.transaction(async () => {
    await counted.kernel.execute(sql`INSERT INTO harness_records VALUES (2, 'committed')`);
    return "transaction-result";
  });
  assert.equal(committed, "transaction-result");
  assert.deepEqual(await kernel.query(sql`SELECT * FROM harness_records`), [{ id: 2, label: "committed" }]);
  assert.deepEqual(counted.statements, [{ kind: "Raw", sql: "", parameters: [] }, { kind: "Raw", sql: "", parameters: [] }]);
});

test("SQLite explain converts boolean parameters for the native driver and keeps numeric parameters", async (t) => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE harness_records (id INTEGER PRIMARY KEY, enabled INTEGER, label TEXT)`);
  await kernel.execute(sql`CREATE INDEX harness_enabled ON harness_records (enabled, id)`);
  const plan = await explainPlan(kernel, {
    kind: "SelectQueryNode", sql: "SELECT label FROM harness_records WHERE enabled = ? AND id > ?", parameters: [true, 0],
  });
  assert.match(plan, /SEARCH harness_records USING INDEX harness_enabled/);
  assert.doesNotMatch(plan, /SCAN harness_records/);
  assert.deepEqual(await kernel.query(sql`SELECT count(*) AS n FROM harness_records`), [{ n: 0 }]);
});

test("Postgres explain restores sequential-scan settings after success and query failure", async (t) => {
  const kernel = openPgliteKernel<unknown>();
  t.after(() => kernel.close());
  assert.deepEqual(await kernel.query(sql`SHOW enable_seqscan`), [{ enable_seqscan: "on" }]);
  const plan = JSON.parse(await explainPlan(kernel, {
    kind: "SelectQueryNode", sql: "SELECT $1::integer AS value", parameters: [7],
  })) as Array<{ "QUERY PLAN": Array<{ Plan: { "Node Type": string } }> | string }>;
  const queryPlan = plan[0]["QUERY PLAN"];
  const decoded = typeof queryPlan === "string" ? JSON.parse(queryPlan) : queryPlan;
  assert.equal(decoded[0].Plan["Node Type"], "Result");
  assert.deepEqual(await kernel.query(sql`SHOW enable_seqscan`), [{ enable_seqscan: "on" }]);
  await assert.rejects(() => explainPlan(kernel, {
    kind: "SelectQueryNode", sql: "SELECT * FROM missing_harness_relation", parameters: [],
  }), { code: "42P01", message: /relation "missing_harness_relation" does not exist/ });
  assert.deepEqual(await kernel.query(sql`SHOW enable_seqscan`), [{ enable_seqscan: "on" }]);
  assert.deepEqual(await kernel.query(sql`SELECT 11 AS value`), [{ value: 11 }]);
});

test("legacy parity fixture retains the pre-vault schema and decryptable historical seed rows", async (t) => {
  const fixture = await legacyParityFixture("sqlite");
  t.after(() => fixture.kernel.close());
  assert.deepEqual(await fixture.kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('secrets_vault', 'site_assistant_credentials', 'admin_execution_credentials') ORDER BY name`), [
    { name: "admin_execution_credentials" }, { name: "site_assistant_credentials" },
  ]);
  assert.deepEqual(await fixture.kernel.query(sql`SELECT id FROM workspaces ORDER BY id`), [
    { id: "ws" }, { id: "ws-empty" }, { id: "ws2" },
  ]);
  const rows = await fixture.kernel.query<{
    sealed_key_id: string; sealed_ciphertext: string; sealed_nonce: string; sealed_alg: string;
  }>(sql`SELECT sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg FROM site_assistant_credentials WHERE workspace_id = 'ws'`);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(await fixture.sealer.open({ sealed: {
    keyId: row.sealed_key_id, ciphertext: row.sealed_ciphertext, nonce: row.sealed_nonce, alg: row.sealed_alg,
  } }, { aad: "site-assistant-credential:v1:ws" }), "long-token-1234567890");
});

test("migrated parity fixture propagates a seed write failure and closes its supplied kernel", async (t) => {
  const kernel = openMemorySqliteKernel<unknown>();
  const native = sqliteConnectionOf({ kernel });
  assert.ok(native);
  t.after(() => { if (native.open) native.close(); });
  // Install the fault after schema transactions, before seedParityRows adds ws2. The real
  // SQLite constraint rejects only that seed write; migrations and base fixture rows stay real.
  const faulting: KyselyKernel<unknown> = {
    ...kernel,
    transaction: async (work) => {
      const result = await kernel.transaction(work);
      if (native.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspaces'").get()) {
        native.exec(`CREATE TRIGGER IF NOT EXISTS refuse_parity_seed BEFORE INSERT ON workspaces
          WHEN NEW.id = 'ws2' BEGIN SELECT RAISE(ABORT, 'parity seed deliberately refused'); END;`);
      }
      return result;
    },
  };
  await assert.rejects(() => migratedParityFixture("sqlite", { kernel: faulting }), {
    code: "SQLITE_CONSTRAINT_TRIGGER", message: "parity seed deliberately refused",
  });
  assert.equal(native.open, false, "failed fixture construction must release the supplied connection");
});
