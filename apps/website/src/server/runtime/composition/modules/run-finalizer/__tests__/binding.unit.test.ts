import assert from "node:assert/strict";
import test from "node:test";
import type { ChatRunLedger } from "#src/assistant/persistence/run-ledger";
import {
  end, ended, manualScheduler, recordingLedger, runningMessage, text, until,
} from "#src/server/__tests__/run-finalizer-characterization.fixture";
import { createAssistantRunFinalizer } from "../entry.js";
import type { RunDaemonClient } from "../../run-daemon-http-client.js";

/**
 * @file The four settings this site fixes when it hands the engine's run finalizer its options
 * (see `../options.ts`): a dropped stream resumes after the last frame applied, a terminal write
 * is tried three times, no timing summary is saved, and a launched attempt is remembered while a
 * successor watch is live. The last is pinned by C9 in the finalizer characterization suite. The
 * engine's own suite covers each setting with its other values; these tests cover what this site
 * chose and the console wording it prints.
 */

const RUN = "run-1";
const RETRY_LINE = `[assistant-run-finalizer] write for run ${RUN} failed; trying again`;
const WATCH_LINE = `[assistant-run-finalizer] watching run ${RUN} failed`;
const watchInput = () => ({ principalId: "owner", conversationId: "chat", message: runningMessage(RUN) });
/** The scheduler fires the reconnect delay at once and leaves every deadline timer armed. */
const reconnectScheduler = () => manualScheduler({ auto: (entry) => entry.delayMs === 7 }).scheduler;

/** A frame as the daemon stamps it when it keeps the run's clock. */
const stamped = (kind: string, ts: number, payload: unknown): string =>
  `event: ${kind}\ndata: ${JSON.stringify({ runId: RUN, kind, ts, payload })}\n\n`;

test("a dropped stream is resumed after the last frame applied, and keeps what was collected", async () => {
  const { ledger, calls } = recordingLedger();
  const asked: Array<string | undefined> = [];
  const daemon: RunDaemonClient = {
    openEvents: async (_request, optional = {}) => {
      asked.push(optional.afterCursor);
      return asked.length === 1
        ? ended(`id: 1\n${text(RUN, "first ")}`)
        : ended(`id: 2\n${text(RUN, "second")}`, end(RUN));
    },
    runStatus: async () => 200,
  };
  const finalizer = createAssistantRunFinalizer({ ledger, daemon, scheduler: reconnectScheduler(), reconnectDelayMs: 7, checkpointIntervalMs: 0 });
  finalizer.watch(watchInput());
  await until(() => finalizer.activeCount() === 0, "the watch ends");
  assert.deepEqual(asked, [undefined, "1"]);
  assert.deepEqual(calls.filter((call) => call.op === "settle"), [{ op: "settle", runId: RUN, content: "first second", status: "succeeded" }]);
});

test("a terminal write is tried exactly three times; each retry and the final failure is logged", async (t) => {
  const { ledger, calls, hooks } = recordingLedger();
  hooks.onSettle = async () => { throw new Error("database is locked"); };
  const warning = t.mock.method(console, "warn", () => undefined);
  const error = t.mock.method(console, "error", () => undefined);
  const daemon: RunDaemonClient = { openEvents: async () => ended(text(RUN, "Done"), end(RUN)), runStatus: async () => 200, release: () => undefined };
  const finalizer = createAssistantRunFinalizer({ ledger, daemon, scheduler: reconnectScheduler(), reconnectDelayMs: 7, checkpointIntervalMs: 0 });
  finalizer.watch(watchInput());
  await until(() => finalizer.activeCount() === 0, "the failed watch ends");
  assert.equal(calls.filter((call) => call.op === "settle").length, 3);
  assert.deepEqual(warning.mock.calls.map((call) => call.arguments[0]), [RETRY_LINE, RETRY_LINE]);
  assert.deepEqual(error.mock.calls.map((call) => call.arguments[0]), [WATCH_LINE]);
});

test("saved events carry no timing summary when the daemon stamps its frames", async () => {
  const base = recordingLedger().ledger;
  const saved: unknown[] = [];
  const ledger: ChatRunLedger = { ...base, settle: async (input) => { saved.push(...(input.events ?? [])); return base.settle(input); } };
  const frames = [stamped("start", 100, {}), stamped("agent", 110, { type: "text_delta", delta: "Answer" }), stamped("end", 120, { status: "succeeded", code: 0 })];
  const daemon: RunDaemonClient = { openEvents: async () => ended(...frames), runStatus: async () => 200 };
  const finalizer = createAssistantRunFinalizer({ ledger, daemon, scheduler: reconnectScheduler(), reconnectDelayMs: 7, checkpointIntervalMs: 0 });
  finalizer.watch(watchInput());
  await until(() => finalizer.activeCount() === 0, "the watch ends");
  assert.deepEqual(saved, [{ kind: "text", text: "Answer" }]);
});
