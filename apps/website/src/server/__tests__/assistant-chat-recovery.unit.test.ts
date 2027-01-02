import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { ChatRunLedger } from "#src/assistant/index";
import { recoveryLedgerFixture } from "./durable-ledger.fixture.js";
import { createInMemoryChatHistory } from "#src/assistant/persistence/store-factory";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { CONCURRENT_RUN_REFUSAL_MESSAGE } from "../../assistant/agent-session-preset.js";
import { createLiveRunTracker, failRunBeforeStart, wouldForcedColdStartLoseConversationContext } from "@jini-ai/daemon/session-coordination";
import { createAssistantChatsModule } from "../runtime/composition/modules/assistant-chats.js";
import { createAssistantRunFinalizer } from "../runtime/composition/modules/run-finalizer/entry.js";
import { assistantRunFinalizerFor } from "../runtime/composition/modules/run-finalizer/shared.js";
import { createHttpRunDaemonClient, type RunDaemonClient } from "../runtime/composition/modules/run-daemon-http-client.js";
import type { RouteDeps } from "../routes/types.js";

/** Spec/decision: only a serving boot reconciles transcripts. A surviving daemon run is adopted
 * through its replayable stream, so the row remains running until its answer is persisted and
 * the daemon releases the conversation. A 404 proves interruption; transport/auth errors start
 * bounded resolution. Fresh live proof renews the watch. Ports and fakes keep this contract
 * independent of processes or HTTP listeners. */
function harness(required: { status: number | null }, optional: { events?: ChatMessage["events"] } = {}) {
  const message: ChatMessage = { id: "answer", role: "assistant", content: "partial", events: optional.events ?? [], runId: "run-old", runStatus: "running" };
  const tracker = createLiveRunTracker({}, {});
  tracker.register({ conversationId: "chat", runId: "run-old" }, {});
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const calls: unknown[] = [];
  let repairs = 0;
  const base = recoveryLedgerFixture({ message, now: () => 1234 }, {}).ledger;
  const ledger: ChatRunLedger = {
    ...base,
    settle: async (input) => { calls.push(input); return base.settle(input); },
    reconcileInterrupted: async (required, options) => { repairs++; return base.reconcileInterrupted(required, options); },
  };
  const daemon: RunDaemonClient = {
    runStatus: async ({ runId, principalId }) => { calls.push({ runId, principalId }); return required.status; },
    openEvents: async ({ runId, principalId }) => {
      calls.push({ stream: runId, principalId });
      return required.status === 404 ? new Response(null, { status: 404 }) : new Response(body);
    },
  };
  const finalizer = createAssistantRunFinalizer({ ledger, daemon, now: () => 1234, checkpointIntervalMs: 0, reconnectDelayMs: 0 });
  function finish() {
    // The real daemon releases its tracker on waitForTerminal, independently of the API finalizer.
    tracker.unregister({ conversationId: "chat", runId: "run-old" }, {});
    const frames = [
      ["agent", { type: "text_delta", delta: "Recovered answer" }],
      ["end", { status: "succeeded", code: 0 }],
    ].map(([kind, payload]) => `event: ${kind}\ndata: ${JSON.stringify({ runId: "run-old", kind, payload })}\n\n`).join("");
    stream.enqueue(new TextEncoder().encode(frames));
    stream.close();
  }
  async function send() {
    const errors: string[] = [];
    let status = "running";
    tracker.register({ conversationId: "chat", runId: "run-next" }, {});
    if (wouldForcedColdStartLoseConversationContext({
      storedSessionId: "session", carriesOwnMemory: true,
      hasConcurrentLiveRun: tracker.hasConcurrentLiveRun({ conversationId: "chat", runId: "run-next" }, {}),
    }, {})) {
      await failRunBeforeStart({ lifecycle: {
        emit: async ({ input }) => { errors.push(input.data.message); },
        finish: async (input) => { status = input.status; tracker.unregister({ conversationId: "chat", runId: "run-next" }, {}); },
      }, runId: "run-next", message: CONCURRENT_RUN_REFUSAL_MESSAGE }, {});
    }
    return { status, errors };
  }
  return { message, ledger, tracker, finalizer, finish, send, calls, repairs: () => repairs };
}

test("restart recovery adopts a live daemon run, persists its reply, and permits the next send", async () => {
  const h = harness({ status: 200 });
  assert.equal(await h.finalizer.reconcileInterrupted({}, {}), 1);
  assert.equal(h.message.runStatus, "running");
  assert.equal(h.finalizer.activeCount(), 1);
  assert.deepEqual(h.calls.slice(0, 2), [{ runId: "run-old", principalId: "owner" }, { stream: "run-old", principalId: "owner" }]);
  // While the adopted answer is actually live, ordinary serialization still applies.
  assert.deepEqual(await h.send(), { status: "failed", errors: [
    "Another answer in this chat is still running. This turn could not start.",
  ] });
  h.finish();
  await h.finalizer.idle();
  assert.deepEqual(h.message, { id: "answer", role: "assistant", runId: "run-old", runStatus: "succeeded", content: "Recovered answer", events: [{ kind: "text", text: "Recovered answer" }], endedAt: 1234 });
  assert.deepEqual(await h.send(), { status: "running", errors: [] });
});

// Forgotten attempts now continue through CAS; assistant-durable-finalizer.unit.test.ts covers
// that incident with real storage. This suite retains live/uncertain adoption and serving-only boot.

for (const status of [null, 401, 403, 503]) {
  test(`restart recovery preserves and watches an unproven run when daemon status is ${status}`, async () => {
    const h = harness({ status });
    assert.equal(await h.finalizer.reconcileInterrupted({}, {}), 1);
    assert.equal(h.message.runStatus, "running");
    h.finish();
    await h.finalizer.idle();
    assert.equal(h.message.content, "Recovered answer");
    assert.equal(h.message.runStatus, "succeeded");
  });
}

test("registering chat routes for a static export never reconciles a live turn", () => {
  const h = harness({ status: 200 });
  const deps = { chatRunLedger: h.ledger } as unknown as RouteDeps;
  createAssistantChatsModule(deps, { finalizer: h.finalizer }).registerRoutes!({ errors: createRouteIncidentReporter().errors, app: express() });
  assert.equal(h.repairs(), 0);
  assert.equal(h.message.runStatus, "running");
  assert.equal(h.finalizer.activeCount(), 0);
});

test("serving chat route registration starts recovery exactly once and tracks its boot work", async () => {
  const h = harness({ status: 200 });
  const work: Promise<void>[] = [];
  createAssistantChatsModule({ chatRunLedger: h.ledger } as unknown as RouteDeps, {
    finalizer: h.finalizer, recoverInterrupted: true, onBootWork: ({ work: promise }) => work.push(promise),
  }).registerRoutes!({ errors: createRouteIncidentReporter().errors, app: express() });
  await Promise.all(work);
  assert.equal(work.length, 1);
  assert.equal(h.repairs(), 1);
  assert.equal(h.message.runStatus, "running");
  h.finish();
  await h.finalizer.idle();
});

test("restart recovery through the lazy history ledger persists the surviving daemon answer", async () => {
  const { chatHistory, chatRunLedger } = createInMemoryChatHistory();
  const store = chatHistory({ kind: "user", workspaceId: "ws", userId: "owner" });
  await store.create({ id: "chat" });
  await store.appendMessage({ conversationId: "chat", message: { id: "answer", role: "assistant", runId: "run-old", runStatus: "running", content: "Partial" } });
  const daemon: RunDaemonClient = {
    runStatus: async () => 200,
    openEvents: async ({ runId, principalId }) => {
      assert.equal(runId, "run-old");
      assert.equal(principalId, "owner");
      return new Response(`event: agent\ndata: ${JSON.stringify({ runId, kind: "agent", payload: { type: "text_delta", delta: "Durable recovered answer" } })}\n\nevent: end\ndata: ${JSON.stringify({ runId, kind: "end", payload: { status: "succeeded", code: 0 } })}\n\n`);
    },
  };
  const finalizer = createAssistantRunFinalizer({ ledger: chatRunLedger, daemon, now: () => 1234 });
  assert.equal(await finalizer.reconcileInterrupted({}, {}), 1);
  await finalizer.idle();
  const [saved] = await store.messages({ conversationId: "chat" });
  assert.equal(saved?.runStatus, "succeeded");
  assert.equal(saved?.content, "Durable recovered answer");
  assert.deepEqual(saved?.events, [{ kind: "text", text: "Durable recovered answer" }]);
  assert.equal(saved?.endedAt, 1234);
});

test("recovery probes the previous live daemon port and switches only after that process dies", async () => {
  let alive = true;
  let discovered = 0;
  const cursors: Array<string | null> = [];
  const calls: string[] = [];
  const client = createHttpRunDaemonClient({ observability: createNoopObservabilityPort({}) }, {
    previousDaemon: async () => { discovered++; return { url: "http://127.0.0.1:4101", pid: 77 }; },
    isAlive: ({ pid }) => { assert.equal(pid, 77); return alive; },
    currentUrl: () => "http://127.0.0.1:4102",
    fetch: async (url, init) => { cursors.push(new Headers(init?.headers).get("Last-Event-ID")); calls.push(String(url)); return new Response(null, { status: String(url).includes(":4101/") ? 200 : 404 }); },
  });
  assert.equal(await client.runStatus({ runId: "run-old", principalId: "owner" }, {}), 200);
  assert.equal((await client.openEvents({ runId: "run-old", principalId: "owner" }, { afterCursor: "event-12" })).status, 200);
  alive = false;
  assert.equal(await client.runStatus({ runId: "run-old", principalId: "owner" }, {}), 404);
  assert.equal(discovered, 1);
  assert.deepEqual(cursors, [null, "event-12", null]);
  assert.deepEqual(calls, ["http://127.0.0.1:4101/api/runs/run-old", "http://127.0.0.1:4101/api/runs/run-old/events", "http://127.0.0.1:4102/api/runs/run-old"]);
});

test("a failed prior-daemon discovery is inconclusive and never falls through to a new daemon's 404", async () => {
  let fetched = 0;
  const client = createHttpRunDaemonClient({ observability: createNoopObservabilityPort({}) }, {
    previousDaemon: async () => { throw new Error("registry read failed"); },
    currentUrl: () => "http://127.0.0.1:4102",
    fetch: async () => { fetched++; return new Response(null, { status: 404 }); },
  });
  assert.equal(await client.runStatus({ runId: "run-old", principalId: "owner" }, {}), null);
  await assert.rejects(client.openEvents({ runId: "run-old", principalId: "owner" }, {}), { message: "registry read failed" });
  assert.equal(fetched, 0);
});

test("adopted watches use the recovery daemon while new sends use the current daemon", async () => {
  const h = harness({ status: 200 });
  const calls: string[] = [];
  const completed = (runId: string) => new Response(`event: end\ndata: ${JSON.stringify({ runId, kind: "end", payload: { status: "succeeded", code: 0 } })}\n\n`);
  const finalizer = createAssistantRunFinalizer({
    ledger: h.ledger,
    // Match the fixture's progress clock for deterministic recovery timestamps.
    now: () => 1234,
    recoveryDaemon: {
      runStatus: async ({ runId }) => { calls.push(`probe:${runId}`); return 200; },
      openEvents: async ({ runId }) => { calls.push(`recovered:${runId}`); return completed(runId); },
    },
    daemon: {
      runStatus: async () => 200,
      openEvents: async ({ runId }) => { calls.push(`current:${runId}`); return completed(runId); },
    },
  });
  assert.equal(await finalizer.reconcileInterrupted({}, {}), 1);
  await finalizer.idle();
  finalizer.watch({ principalId: "owner", conversationId: "chat", message: { id: "next", role: "assistant", content: "", runId: "run-next", runStatus: "running" } }, {});
  await finalizer.idle();
  assert.deepEqual(calls, ["probe:run-old", "recovered:run-old", "current:run-next"]);
});

test("serving composition adds prior-daemon recovery to the coordinator first created by an export app", async () => {
  const message: ChatMessage = { id: "answer", role: "assistant", content: "Partial", runId: "old", runStatus: "running", events: [{ kind: "text", text: "Partial" }] };
  const { ledger } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
  const calls: string[] = [];
  const current: RunDaemonClient = { runStatus: async () => { calls.push("current-probe"); return 404; }, openEvents: async () => { throw new Error("wrong current endpoint"); } };
  const exported = assistantRunFinalizerFor({ ledger, daemon: current, now: () => 1234 }, {});
  const serving = assistantRunFinalizerFor({ ledger, recoveryDaemon: {
    runStatus: async () => { calls.push("prior-probe"); return 200; },
    openEvents: async () => { calls.push("prior-stream"); return new Response('event: end\ndata: {"payload":{"status":"succeeded","code":0}}\n\n'); },
  } }, {});
  assert.equal(serving, exported);
  await serving.reconcileInterrupted({}, {}); await serving.idle();
  assert.deepEqual(calls, ["prior-probe", "prior-stream"]);
  assert.equal(message.runStatus, "succeeded"); assert.equal(message.content, "Partial");
});
