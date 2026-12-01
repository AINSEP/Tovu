import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { holdRealPostgresChatDatabase } from "./chat-dialect-matrix.js";

const connectionString = "postgres://tester@127.0.0.1/jini_chat_test_lock_unit";

test("the Postgres chat lock unlocks on its owning client before ending that client", async t => {
  const effects: string[] = [];
  const clients: pg.Client[] = [];
  let finishUnlock!: () => void;
  const unlocked = new Promise<void>(resolve => { finishUnlock = resolve; });
  const requests = [
    { text: "SELECT pg_advisory_lock($1)", done: Promise.resolve() },
    { text: "SELECT pg_advisory_unlock($1)", done: unlocked },
  ];
  t.mock.method(pg.Client.prototype, "connect", async function(this: pg.Client) {
    clients.push(this);
    effects.push("connect");
  });
  t.mock.method(pg.Client.prototype, "query", async function(this: pg.Client, text: string, values: unknown[]) {
    assert.equal(this, clients[0]);
    const expected = requests.shift();
    assert.ok(expected, "only lock and unlock queries are permitted");
    assert.equal(text, expected.text);
    assert.deepEqual(values, [7_402_311]);
    effects.push(text);
    await expected.done;
    return { rows: [] };
  });
  t.mock.method(pg.Client.prototype, "end", async function(this: pg.Client) {
    assert.equal(this, clients[0]);
    effects.push("end");
  });

  const held = await holdRealPostgresChatDatabase({ connectionString });
  assert.equal(clients.length, 1);
  assert.deepEqual(effects, ["connect", "SELECT pg_advisory_lock($1)"]);
  const releasing = held.release();
  try {
    assert.deepEqual(effects, ["connect", "SELECT pg_advisory_lock($1)", "SELECT pg_advisory_unlock($1)"]);
  } finally {
    finishUnlock();
    await releasing;
  }
  assert.deepEqual(effects, ["connect", "SELECT pg_advisory_lock($1)", "SELECT pg_advisory_unlock($1)", "end"]);
  assert.deepEqual(requests, []);
});

test("an advisory unlock refusal still ends its client and preserves the original error", async t => {
  const failure = new Error("advisory unlock refused");
  const effects: string[] = [];
  const clients: pg.Client[] = [];
  t.mock.method(pg.Client.prototype, "connect", async function(this: pg.Client) { clients.push(this); });
  t.mock.method(pg.Client.prototype, "query", async function(this: pg.Client, text: string, values: unknown[]) {
    assert.equal(this, clients[0]);
    assert.deepEqual(values, [7_402_311]);
    effects.push(text);
    if (effects.length === 1) {
      assert.equal(text, "SELECT pg_advisory_lock($1)");
      return { rows: [] };
    }
    assert.equal(text, "SELECT pg_advisory_unlock($1)");
    throw failure;
  });
  const end = t.mock.method(pg.Client.prototype, "end", async function(this: pg.Client) {
    assert.equal(this, clients[0]);
    effects.push("end");
  });

  const held = await holdRealPostgresChatDatabase({ connectionString });
  assert.equal(end.mock.callCount(), 0);
  await assert.rejects(held.release(), failure);
  assert.equal(clients.length, 1);
  assert.deepEqual(effects, ["SELECT pg_advisory_lock($1)", "SELECT pg_advisory_unlock($1)", "end"]);
  assert.equal(end.mock.callCount(), 1);
});

test("an advisory lock refusal ends the already connected client before rejecting", async t => {
  const failure = new Error("advisory lock refused");
  const effects: string[] = [];
  t.mock.method(pg.Client.prototype, "connect", async () => { effects.push("connect"); });
  t.mock.method(pg.Client.prototype, "query", async (text: string, values: unknown[]) => {
    assert.equal(text, "SELECT pg_advisory_lock($1)");
    assert.deepEqual(values, [7_402_311]);
    effects.push("lock refused");
    throw failure;
  });
  t.mock.method(pg.Client.prototype, "end", async () => { effects.push("end"); });

  await assert.rejects(holdRealPostgresChatDatabase({ connectionString }), failure);
  assert.deepEqual(effects, ["connect", "lock refused", "end"]);
});
