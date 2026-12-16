import assert from "node:assert/strict";
import test from "node:test";
import { runChatHistoryCompaction, startChatHistoryCompaction } from "../chat-history-compaction";

const result = { scanned: 1, rewritten: 1, skipped: 0, charsBefore: 9, charsAfter: 3 };
const kernel = () => ({}) as never;
type Compactor = (...args: unknown[]) => Promise<typeof result>;
function fakes(events?: Compactor) {
  const calls: { name: string; batch: unknown }[] = [];
  const compactEvents = (async (_deps: unknown, batch: unknown) => { calls.push({ name: "events", batch }); return events ? events() : result; }) as never;
  const compactBases = (async (_deps: unknown, batch: unknown) => { calls.push({ name: "bases", batch }); return result; }) as never;
  return { calls, seam: { compactEvents, compactBases } };
}

test("compacts events then attempt bases in small bounded batches", async () => {
  const { calls, seam } = fakes();
  await runChatHistoryCompaction({ kernel: kernel(), enabled: async () => true, log: () => {} }, seam);
  assert.deepEqual(calls, [{ name: "events", batch: { batchSize: 25 } }, { name: "bases", batch: { batchSize: 25 } }]);
});

test("does nothing when the setting is off", async () => {
  const { calls, seam } = fakes();
  await runChatHistoryCompaction({ kernel: kernel(), enabled: async () => false, log: () => {} }, seam);
  assert.equal(calls.length, 0);
});

test("joins a run already in flight instead of starting a second", async () => {
  let release!: () => void;
  const { calls, seam } = fakes(() => new Promise(resolve => { release = () => resolve(result); }));
  const k = kernel();
  const first = runChatHistoryCompaction({ kernel: k, enabled: async () => true, log: () => {} }, seam);
  const second = runChatHistoryCompaction({ kernel: k, enabled: async () => true, log: () => {} }, seam);
  await new Promise(resolve => setImmediate(resolve));
  release();
  await Promise.all([first, second]);
  assert.equal(calls.filter(call => call.name === "events").length, 1);
});

test("logs a failure instead of throwing, and a later run may start", async () => {
  let fail = true;
  const { calls, seam } = fakes(async () => { if (fail) { fail = false; throw new Error("disk"); } return result; });
  const logs: string[] = [];
  const k = kernel();
  await runChatHistoryCompaction({ kernel: k, enabled: async () => true, log: line => logs.push(line) }, seam);
  assert.match(logs[0]!, /retry next start/);
  await runChatHistoryCompaction({ kernel: k, enabled: async () => true, log: () => {} }, seam);
  assert.equal(calls.filter(call => call.name === "events").length, 2);
});

test("defers the start, and a closing store waits for the run and blocks later starts", async () => {
  let drain!: () => Promise<void>; let start!: () => void;
  const { calls, seam } = fakes();
  startChatHistoryCompaction({ kernel: kernel(), enabled: async () => true, log: () => {},
    defer: ({ start: s }) => { start = s; }, beforeStoreClose: ({ drain: d }) => { drain = d; } }, seam);
  assert.equal(calls.length, 0);
  start();
  await drain();
  assert.equal(calls.filter(call => call.name === "events").length, 1);
  start();
  assert.equal(calls.filter(call => call.name === "events").length, 1);
});
