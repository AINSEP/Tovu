import assert from "node:assert/strict";
import test from "node:test";

import { flush, unhandledRejections } from "../../../../../__tests__/run-finalizer-characterization.fixture.js";
import type { RunDaemonClient } from "../../run-daemon-http-client.js";
import { createCheckpointer, type CheckpointerPorts } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/checkpointer.js";
import type { RunLogPort, RunTimerPort } from "@jini-ai/chat/core/durable-runs/run-finalizer";
import { interruptionEvents, makeWatch, stopWatch } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/watch-state.js";

/**
 * @file The checkpointer against fakes of its four ports (ledger, clock, timer, log). The cadence
 * and backoff rules are covered through the finalizer in
 * `server/__tests__/assistant-run-finalizer.checkpoint-backoff.unit.test.ts`; this file covers what
 * only a port fake can reach: a host log that fails.
 */

const RUN = "run-1";
const NOW = 50_000;
const unusedDaemon: RunDaemonClient = {
  openEvents: async () => { throw new Error("the checkpointer never opens a stream"); },
  runStatus: async () => { throw new Error("the checkpointer never probes"); },
};

/** The timer port with manual firing, so a retry is observed as an armed entry, not by waiting. */
function manualTimers() {
  const entries: { delayMs: number; run: () => void; state: "armed" | "fired" | "canceled" }[] = [];
  const timers: RunTimerPort = {
    schedule({ delayMs, run }) {
      const entry = { delayMs, run, state: "armed" as "armed" | "fired" | "canceled" };
      entries.push(entry);
      return () => { if (entry.state === "armed") entry.state = "canceled"; };
    },
  };
  const armed = () => entries.filter((entry) => entry.state === "armed");
  return { timers, armed, fire() { const [entry] = armed(); assert.ok(entry, "a timer is armed"); entry.state = "fired"; entry.run(); } };
}

/** A ledger whose first checkpoint rejects with `storageError`; later ones are saved. */
function failingOnceLedger(storageError: Error) {
  const contents: string[] = [];
  const ledger: CheckpointerPorts["ledger"] = {
    checkpoint: async ({ content }) => {
      contents.push(content);
      if (contents.length === 1) throw storageError;
      return true;
    },
  };
  return { ledger, contents };
}

function quietWatch() {
  return makeWatch({
    principalId: "owner", conversationId: "chat", runId: RUN, daemon: unusedDaemon, attemptBase: [], now: NOW, resolutionTimeoutMs: 60_000,
    message: { id: "answer", role: "assistant", content: "", events: [], runId: RUN, runStatus: "running" },
  });
}

const failingLogs: { name: string; error: RunLogPort["error"] }[] = [
  { name: "throws an Error", error: () => { throw new Error("log sink is down"); } },
  { name: "throws a value that is not an Error", error: () => { throw "log sink is down"; } },
  { name: "returns a rejected promise", error: () => Promise.reject(new Error("log sink is down")) },
];

for (const failingLog of failingLogs) {
  test(`a log that ${failingLog.name} does not stop the backed-off retry of a failed checkpoint`, async (t) => {
    const unhandled = unhandledRejections(t);
    const storageError = new Error("storage temporarily unavailable");
    const { ledger, contents } = failingOnceLedger(storageError);
    const { timers, armed, fire } = manualTimers();
    const reported: Parameters<RunLogPort["error"]>[0][] = [];
    const log: CheckpointerPorts["log"] = { error: (required) => { reported.push(required); return failingLog.error(required); } };
    const clock = { now: NOW };
    const checkpointer = createCheckpointer({ ledger, now: () => clock.now, checkpointTimers: timers, log, checkpointIntervalMs: 0 });
    const watch = quietWatch();

    watch.events.push({ kind: "text", text: "partial" });
    checkpointer.onFrame({ watch });
    await flush();

    // Jini 0.7.43 hands the log its fixed sentence, never the storage error itself.
    assert.deepEqual(reported, [{ operation: "checkpoint", runId: RUN, error: "Could not save the run checkpoint. The next checkpoint can still save the pending progress." }]);
    assert.doesNotMatch(JSON.stringify(reported), /storage temporarily unavailable/);
    assert.deepEqual(contents, ["partial"]);
    // The retry is armed although the log failed: never sooner than one second, and exactly one.
    assert.deepEqual(armed().map((entry) => entry.delayMs), [1_000]);
    assert.equal(watch.checkpointRetryAt, NOW + 1_000);
    assert.equal(watch.checkpointPending, false);

    clock.now = NOW + 1_000;
    fire();
    await flush();

    assert.deepEqual(contents, ["partial", "partial"]);
    assert.equal(watch.checkpointedTextCharacters, "partial".length);
    assert.equal(armed().length, 0);
    assert.deepEqual(unhandled, []);
  });
}

test("the host binding sends the watch's ids and projection and carries the ledger's persisted state back to the next write", async () => {
  const calls: { progress: unknown; options: { expected?: number; previous?: unknown } }[] = [];
  const persisted = { version: "receipt", length: 42, contentLength: 1, tailLength: 1, tail: "]" } as unknown as NonNullable<ReturnType<typeof quietWatch>["checkpointState"]>;
  const ledger: CheckpointerPorts["ledger"] = {
    checkpoint: async (progress, options = {}) => { calls.push({ progress, options: { expected: options.expected, previous: options.previous } }); options.onPersisted?.(persisted); return true; },
  };
  const { timers } = manualTimers();
  const clock = { now: NOW };
  const checkpointer = createCheckpointer({ ledger, now: () => clock.now, checkpointTimers: timers, log: { error: () => {} }, checkpointIntervalMs: 0 });
  const watch = quietWatch();
  watch.events.push({ kind: "text", text: "one" });
  checkpointer.onFrame({ watch });
  await flush();
  watch.events.push({ kind: "text", text: "two" });
  checkpointer.onFrame({ watch });
  await flush();

  assert.deepEqual(calls[0]!.progress, { conversationId: "chat", messageId: "answer", runId: RUN, content: "one", events: [{ kind: "text", text: "one" }] });
  assert.deepEqual(calls[0]!.options, { expected: undefined, previous: undefined });
  assert.equal(watch.checkpointState, persisted);
  assert.deepEqual(calls[1]!.options, { expected: 42, previous: persisted });
});

test("an interrupted replay cannot replace a longer checkpoint with an equal event count", () => {
  const watch = quietWatch();
  watch.retainedEvents = [{ kind: "text", text: "Draft saved before restart" }];
  watch.events = [{ kind: "text", text: "Draft" }];
  assert.deepEqual(interruptionEvents({ watch }), [{ kind: "text", text: "Draft saved before restart" }]);

  watch.events = [{ kind: "text", text: "Draft saved before restart and replay caught up" }];
  assert.deepEqual(interruptionEvents({ watch }), [{ kind: "text", text: "Draft saved before restart and replay caught up" }]);

  watch.retainedEvents.push({ kind: "text", text: "!" });
  assert.deepEqual(interruptionEvents({ watch }), [{ kind: "text", text: "Draft saved before restart" }, { kind: "text", text: "!" }]);
});

test("stopping a watch cancels its trailing checkpoint and fences a callback already queued", async () => {
  const writes: unknown[] = [];
  const reports: unknown[] = [];
  const ledger: CheckpointerPorts["ledger"] = { checkpoint: async (progress) => { writes.push(progress); return true; } };
  const { timers, armed } = manualTimers();
  const checkpointer = createCheckpointer({ ledger, now: () => NOW, checkpointTimers: timers,
    log: { error: (required) => { reports.push(required); } }, checkpointIntervalMs: 1_000 });
  const watch = quietWatch();
  watch.events.push({ kind: "text", text: "first" });
  checkpointer.onFrame({ watch });
  await flush();
  watch.events.push({ kind: "text", text: " trailing" });
  checkpointer.onFrame({ watch });
  assert.deepEqual(armed().map(({ delayMs }) => delayMs), [1_000]);
  const queued = armed()[0]!;

  stopWatch({ watch });
  assert.deepEqual(armed(), []);
  assert.equal(queued.state, "canceled");
  queued.run();
  checkpointer.onFrame({ watch });
  await flush();

  assert.deepEqual(writes, [{ conversationId: "chat", messageId: "answer", runId: RUN,
    content: "first", events: [{ kind: "text", text: "first" }] }]);
  assert.deepEqual(reports, []);
  assert.deepEqual(armed(), []);
  assert.equal(watch.abortStream.signal.aborted, true);
});
