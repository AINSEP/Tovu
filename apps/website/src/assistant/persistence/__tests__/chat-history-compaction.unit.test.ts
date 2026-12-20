import assert from "node:assert/strict";
import test from "node:test";
import { gatedByHistorySetting, type Maintenance } from "../chat-expiry-sweep.js";
import { admitChatHistoryCompaction } from "../chat-history-compaction.js";

const result = { scanned: 4, rewritten: 3, skipped: 1, charsBefore: 90, charsAfter: 30 };
const kernel = () => ({}) as never;

function fakeMaintenance() {
  const calls: unknown[] = [];
  const maintenance = { sweepExpired: async () => 0, compactFinishedRuns: async (_required: unknown, optional: unknown) => { calls.push(optional); return result; } } as unknown as Maintenance;
  return { calls, maintenance };
}

test("waits for composition to admit the setting reader, then compacts when it is on", async () => {
  const { calls, maintenance } = fakeMaintenance();
  const k = kernel();
  const pass = gatedByHistorySetting({ maintenance, kernel: k }).compactFinishedRuns!({}, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0, "nothing compacts before the setting is known");
  admitChatHistoryCompaction({ kernel: k, enabled: async () => true });
  assert.deepEqual(await pass, result);
  assert.equal(calls.length, 1);
});

test("compacts nothing when the owner turned Compact chat history off", async () => {
  const { calls, maintenance } = fakeMaintenance();
  const k = kernel();
  admitChatHistoryCompaction({ kernel: k, enabled: async () => false });
  const done = await gatedByHistorySetting({ maintenance, kernel: k }).compactFinishedRuns!({}, {});
  assert.equal(done.rewritten, 0);
  assert.equal(calls.length, 0);
});

test("a store closing before settings load ends the pass instead of hanging it", async () => {
  const { calls, maintenance } = fakeMaintenance();
  const abort = new AbortController();
  const pass = gatedByHistorySetting({ maintenance, kernel: kernel() }).compactFinishedRuns!({}, { signal: abort.signal });
  abort.abort();
  assert.equal((await pass).rewritten, 0);
  assert.equal(calls.length, 0);
});

test("a maintenance without compaction passes through unchanged", () => {
  const bare = { sweepExpired: async () => 0 } as unknown as Maintenance;
  assert.equal(gatedByHistorySetting({ maintenance: bare, kernel: kernel() }), bare);
});
