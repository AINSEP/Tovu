import assert from "node:assert/strict";
import test from "node:test";

import type { RunDaemonClient } from "../../run-daemon-http-client.js";
import { createFollower, probeRun, type FollowerPorts } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/bounded-follow.js";
import { deferred, flush, manualScheduler } from "../../../../../__tests__/run-finalizer-characterization.fixture.js";
import type { StreamResult } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/stream.js";
import { makeWatch, type Watch } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/watch-state.js";

/**
 * @file The bounded follower driven directly: a stream that stays quiet past the resolution
 * deadline, a status probe the test answers, and recording settle/recover/retain ports.
 */

const RUN = "run-1";
const realTimers: FollowerPorts["timers"] = {
  schedule: ({ delayMs, run }) => { const handle = setTimeout(run, delayMs); return () => { clearTimeout(handle); }; },
};

function quietRun({ runStatus }: { runStatus: (watch: () => Watch) => Promise<number | null> }) {
  let current!: Watch;
  const daemon: RunDaemonClient = {
    openEvents: async () => { throw new Error("the follower reads through the injected stream port"); },
    runStatus: () => runStatus(() => current),
  };
  current = makeWatch({
    principalId: "owner", conversationId: "chat", runId: RUN, daemon, attemptBase: [], now: Date.now(), resolutionTimeoutMs: 5,
    message: { id: "answer", role: "assistant", content: "", events: [], runId: RUN, runStatus: "running" },
  });
  return current;
}

function recordingPorts(stream: Promise<StreamResult>, { retainLive }: { retainLive: boolean }) {
  const calls: string[] = [];
  const ports: FollowerPorts = {
    stream: { read: () => stream }, now: () => Date.now(), timers: realTimers,
    settings: { reconnectDelayMs: 1, maxReconnects: 3, resolutionTimeoutMs: 5, statusTimeoutMs: 1_000 },
    recoveryAvailable: true,
    settle: async ({ status }) => { calls.push(`settle:${status}`); },
    recoverWatch: async ({ trigger }) => { calls.push(`recover:${trigger}`); },
    retainLive: async () => { calls.push("retain"); return retainLive; },
  };
  return { ports, calls };
}

test("a quiet stream whose live daemon recovery will not retain is stopped and resolved by the timeout recovery", async () => {
  const watch = quietRun({ runStatus: async () => 200 });
  const { ports, calls } = recordingPorts(new Promise<StreamResult>(() => {}), { retainLive: false });
  const outcome = await createFollower(ports).follow({ watch });
  assert.equal(outcome, "interrupted");
  assert.deepEqual(calls, ["retain", "recover:timeout"]);
  assert.equal(watch.abortStream.signal.aborted, true, "the relinquished watch's stream is aborted");
  assert.equal(watch.terminal, true);
});

test("an end frame that lands during the deadline probe outranks the probe's failed answer", async () => {
  let finish!: (result: StreamResult) => void;
  const stream = new Promise<StreamResult>((resolve) => { finish = resolve; });
  const watch = quietRun({ runStatus: async (current) => {
    current().terminal = true;
    finish({ kind: "ended", status: "succeeded" });
    return 503;
  } });
  const { ports, calls } = recordingPorts(stream, { retainLive: true });
  const outcome = await createFollower(ports).follow({ watch });
  assert.equal(outcome, "succeeded");
  assert.deepEqual(calls, ["settle:succeeded"]);
});

test("an overdue status probe resolves at a zero-delay deadline and aborts its request", async () => {
  const pending = deferred<number | null>();
  const timer = manualScheduler();
  const requests: unknown[] = [];
  let signal: AbortSignal | undefined;
  const client: RunDaemonClient = {
    openEvents: async () => { throw new Error("a status probe must not open events"); },
    runStatus: (required, optional) => { requests.push(required); signal = optional?.signal; return pending.promise; },
  };
  const result = probeRun({ timers: timer.scheduler, statusTimeoutMs: -7, client, run: { runId: "late/run", principalId: "owner" } });
  assert.deepEqual(requests, [{ runId: "late/run", principalId: "owner" }]);
  assert.deepEqual(timer.armed().map(({ delayMs }) => delayMs), [0]);
  assert.equal(signal?.aborted, false);

  timer.fireWhere(({ delayMs }) => delayMs === 0);
  assert.equal(await result, null);
  assert.equal(signal?.aborted, true);
  assert.deepEqual(timer.armed(), []);
  pending.resolve(200);
  await flush(1);
  assert.equal(await result, null, "a late live response cannot replace the timeout verdict");
});

test("a rejected status probe returns uncertainty and cancels its deadline", async () => {
  const timer = manualScheduler();
  const requests: unknown[] = [];
  let signal: AbortSignal | undefined;
  const client: RunDaemonClient = {
    openEvents: async () => { throw new Error("a status probe must not open events"); },
    runStatus: async (required, optional) => {
      requests.push(required); signal = optional?.signal;
      throw new Error("daemon connection reset");
    },
  };
  assert.equal(await probeRun({ timers: timer.scheduler, statusTimeoutMs: 37, client, run: { runId: "reset/run", principalId: "owner" } }), null);
  assert.deepEqual(requests, [{ runId: "reset/run", principalId: "owner" }]);
  assert.equal(signal?.aborted, true);
  assert.deepEqual(timer.armed(), []);
});
