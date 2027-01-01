import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRun } from "@jini-ai/chat/server/durable-runs";
import { createAssistantRunFinalizer } from "../runtime/composition/modules/run-finalizer/entry.js";
import { recoveryLedgerFixture } from "./durable-ledger.fixture.js";
import { end, ended, liveStream, manualScheduler, runningMessage, text, until } from "./run-finalizer-characterization.fixture.js";

const now = () => 2_000_000;
const boot = { messageId: "answer", trigger: "boot" as const };
const input = { principalId: "owner", conversationId: "chat" };

function saved(overrides: Partial<DurableRun> = {}) {
  const message = runningMessage("old", { content: "part", events: [{ kind: "text", text: "part" }] });
  const { ledger, snapshot } = recoveryLedgerFixture({ message, now });
  assert.ok(ledger.durable, "The fixture should use a durable ledger");
  const durable = { ...ledger.durable, load: async () => ({ ...snapshot(), ...overrides }) };
  return { message, ledger: { ...ledger, durable } };
}

test("boot replays a saved prefix once and resumes only after the last applied frame", async () => {
  const { message, ledger } = saved();
  const positions: (string | undefined)[] = [];
  let checkpoint: string | undefined;
  const finalizer = createAssistantRunFinalizer({ ledger, now, reconnectDelayMs: 0, checkpointIntervalMs: 0,
    daemon: { runStatus: async () => 200, openEvents: async (_, options) => {
      positions.push(options?.afterCursor);
      if (positions.length === 1) return ended("id: 7\n", text("old", "part"), "id: 8\n", text("old", "ial"));
      checkpoint = message.content;
      return ended(text("old", " answer"), end("old"));
    } },
  });
  await finalizer.reconcileInterrupted();
  await finalizer.idle();
  assert.deepEqual(positions, [undefined, "8"]);
  assert.equal(checkpoint, "partial");
  assert.equal(message.content, "partial answer");
  assert.deepEqual(message.events, [{ kind: "text", text: "partial answer" }]);
  assert.equal(message.runStatus, "succeeded");
  assert.equal(message.endedAt, now());
});

test("two independent coordinators race a missing attempt and launch once", async () => {
  const { ledger } = saved();
  const launches: string[] = [];
  const create = () => createAssistantRunFinalizer({ ledger, now, daemon: {
    runStatus: async () => 404, launch: async ({ run }) => { launches.push(run.runId); },
    openEvents: async ({ runId }) => ended(text(runId, "done"), end(runId)),
  } });
  const pair = [create(), create()];
  const decisions = await Promise.all(pair.map(engine => engine.recover(boot, {})));
  await Promise.all(pair.map(engine => engine.idle()));
  assert.deepEqual(decisions.sort(), ["continued", "superseded"]);
  assert.equal(launches.length, 1);
});

const stops: [string, Partial<DurableRun>, string, string?][] = [
  ["cancel", { cancelReason: "user" }, "canceled"],
  ["missing owner", { principalId: null }, "canceled"],
  ["other engine", { engine: "external" }, "canceled"],
  ["attempt limit", { recoveryCount: 3 }, "failed", "run_terminal_recovery_exhausted"],
  ["expired window", { recoveryDeadline: now() }, "failed", "run_terminal_recovery_exhausted"],
  ["stale", { lastProgressAt: 0 }, "failed", "run_terminal_recovery_stale"],
  ["pending answer", {}, "failed", "run_terminal_answer_interrupted"],
  ["HTTP 401", {}, "canceled"],
  ["inactivity watchdog", {}, "canceled"],
  ["Invalid request: HTTP 400", {}, "failed", "run_terminal_permanent_failure"],
  ['The assistant\'s tools did not load (MCP bridge "jini" status: unavailable)', {}, "failed", "run_terminal_bridge_unavailable"],
];

for (const [reason, overrides, status, code] of stops) {
  test(`dead attempt stops for ${reason} and records one explanation`, async () => {
    const { ledger, message } = saved(overrides);
    assert.ok(message.events, "The recovered message should retain events");
    message.events.push(reason === "pending answer" ? { kind: "ext", name: "mcp-ui", data: {} } : { kind: "raw", line: reason });
    const launches: string[] = [];
    const engine = createAssistantRunFinalizer({ ledger, now, daemon: {
      runStatus: async () => 404, openEvents: async () => ended(end("old")),
      launch: async ({ run }) => { launches.push(run.runId); },
    } });
    assert.equal(await engine.recover(boot, {}), "finalized");
    assert.deepEqual(launches, []);
    assert.equal(message.runStatus, status);
    assert.equal(message.content, "part");
    const notices = message.events.filter(event => event.kind === "status");
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.code, code);
    assert.ok(notices[0]?.label, "The recovery notice should have a label");
  });
}

test("a transient settlement failure during cancellation still durably stops the run", async () => {
  const { ledger, message } = saved({ cancelReason: "user" });
  let writes = 0;
  const engine = createAssistantRunFinalizer({ ledger: { ...ledger, settle: async input => {
    if (++writes === 1) throw new Error("busy");
    return ledger.settle(input);
  } }, now, reconnectDelayMs: 0, daemon: { runStatus: async () => 404, openEvents: async () => ended() } });
  assert.equal(await engine.recover(boot, {}), "finalized");
  assert.equal(writes, 2);
  assert.equal(message.runStatus, "canceled");
});

test("a live silent reply outlasts the idle deadline and its committed end survives boot", async () => {
  const { ledger, message } = saved({ recoveryCount: 3 });
  const timers = manualScheduler();
  const stream = liveStream();
  let probes = 0;
  let idle = 0;
  const options = { ledger, now, scheduler: timers.scheduler, resolutionTimeoutMs: 10,
    daemon: { runStatus: async () => { probes++; return 200; }, openEvents: async () => stream.response },
    onBecameIdle: () => { idle++; } };
  const engine = createAssistantRunFinalizer(options);
  engine.watch({ ...input, message });
  timers.fireWhere(timer => timer.delayMs === 10);
  await until(() => probes === 1 && timers.armed().some(timer => timer.delayMs === 10), "renewal");
  assert.equal(idle, 0);
  stream.push(text("old", "part done"), end("old"));
  await engine.idle();
  assert.equal(idle, 1);
  assert.equal(await createAssistantRunFinalizer(options).recover(boot, {}), "terminal");
  assert.equal(message.content, "part done");
  assert.equal(probes, 1);
});

test("a persistent recovery write failure stops after three attempts without repeating cancellation", async () => {
  const { ledger, message } = saved({ cancelReason: "user" });
  let writes = 0;
  let cancels = 0;
  const engine = createAssistantRunFinalizer({
    ledger: { ...ledger, settle: async () => { writes++; throw new Error("busy"); } },
    now, reconnectDelayMs: 0, daemon: {
      runStatus: async () => 404, openEvents: async () => ended(), cancel: async () => { cancels++; },
    },
  });
  await assert.rejects(engine.recover(boot, {}), /busy/);
  assert.equal(writes, 3);
  assert.equal(cancels, 1);
  assert.equal(message.runStatus, "running");
});
