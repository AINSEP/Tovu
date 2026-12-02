import assert from "node:assert/strict";
import { test } from "node:test";

import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";

import { openMemorySqliteKernel } from "../drivers/sqlite.js";
import { heldUntil } from "./dialect-matrix.js";

/** Observe delegation without replacing the real kernel's query or transaction semantics. */
function recordCalls({ kernel, calls }: { kernel: KyselyKernel<unknown>; calls: string[] }, _options = {}): KyselyKernel<unknown> {
  return {
    ...kernel,
    run: fn => { calls.push("run"); return kernel.run(fn); },
    transaction: fn => { calls.push("transaction"); return kernel.transaction(fn); },
    query: statement => { calls.push("query"); return kernel.query(statement); },
    execute: statement => { calls.push("execute"); return kernel.execute(statement); },
  };
}

test("heldUntil holds every operation until reset completes, then returns real results and commits writes", async t => {
  const base = openMemorySqliteKernel<unknown>();
  t.after(() => base.close());
  await base.execute(sql`CREATE TABLE reset_probe (id TEXT PRIMARY KEY)`);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const held = heldUntil(recordCalls({ kernel: base, calls }), pending);
  const run = held.run(db => sql<{ source: string }>`SELECT 'run' AS source`.execute(db));
  const query = held.query(sql`SELECT 'query' AS source`);
  const execute = held.execute(sql`INSERT INTO reset_probe VALUES ('execute')`);
  const transaction = held.transaction(() => base.execute(sql`INSERT INTO reset_probe VALUES ('transaction')`));
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.deepEqual(await base.query(sql`SELECT id FROM reset_probe`), []);
  } finally {
    // Always release queued work so a failed assertion cannot strand the kernel's cleanup.
    release();
    await Promise.allSettled([run, query, execute, transaction]);
  }
  await held.ready;
  await Promise.all([execute, transaction]);
  assert.deepEqual((await run).rows, [{ source: "run" }]);
  assert.deepEqual(await query, [{ source: "query" }]);
  assert.deepEqual(calls, ["run", "query", "execute", "transaction"]);
  assert.deepEqual(await base.query(sql`SELECT id FROM reset_probe ORDER BY id`), [
    { id: "execute" }, { id: "transaction" },
  ]);
});

test("heldUntil preserves a reset failure for readiness and every operation without touching the database", async t => {
  const base = openMemorySqliteKernel<unknown>();
  t.after(() => base.close());
  await base.execute(sql`CREATE TABLE reset_probe (id TEXT PRIMARY KEY)`);
  const failure = new Error("table reset failed");
  const calls: string[] = [];
  const held = heldUntil(recordCalls({ kernel: base, calls }), Promise.reject(failure));
  const results = await Promise.allSettled([
    held.ready,
    held.run(db => sql`INSERT INTO reset_probe VALUES ('run')`.execute(db)),
    held.query(sql`SELECT id FROM reset_probe`),
    held.execute(sql`INSERT INTO reset_probe VALUES ('execute')`),
    held.transaction(() => base.execute(sql`INSERT INTO reset_probe VALUES ('transaction')`)),
  ]);
  assert.deepEqual(results, Array.from({ length: 5 }, () => ({ status: "rejected", reason: failure })));
  for (const result of results) {
    assert.ok(result.status === "rejected");
    assert.equal(result.reason, failure);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await base.query(sql`SELECT id FROM reset_probe`), []);
  await assert.rejects(held.execute(sql`INSERT INTO reset_probe VALUES ('retry')`), error => error === failure);
  assert.deepEqual(calls, []);
});
