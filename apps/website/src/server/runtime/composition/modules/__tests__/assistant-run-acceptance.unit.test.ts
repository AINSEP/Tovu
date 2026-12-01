import assert from "node:assert/strict";
import test from "node:test";

import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { acceptOwnedAssistantRun, assistantRunAcceptancePorts, cancelOwnedRun, createOwnerChatAcceptance, ownerChatAcceptanceFor, sanitizeBrowserRunContext, type AssistantAcceptanceRouteDeps } from "../assistant-run-acceptance.js";
import { assistantRunFinalizerFor } from "../run-finalizer/shared.js";

/**
 * @file Owner-chat acceptance seam. The marker tests are the security-relevant ones: a routine marker
 * exists only when the TRUSTED optional `routine` supplies it, never from the browser context.
 */

const MARKER = { routineId: "r1", runId: "run1", catchUp: false, slotAt: 5 } as const;

function harness(options: { polls?: Array<{ cursor: string; messageJson?: string } | null> } = {}) {
  const accepted: Array<{ request: { agentId?: string; contextRef: string }; principalId: string; conversationId: string; messageId: string }> = [];
  const launched: string[] = [];
  const attached: string[] = [];
  const cancels: Array<{ runId: string; reason: string }> = [];
  const recovered: string[] = [];
  const sleeps: number[] = [];
  const pollCalls: unknown[][] = [];
  const polls = [...(options.polls ?? [])];
  const store = {
    accept: async (input: never) => {
      const i = input as { request: { agentId?: string; contextRef: string }; principalId: string; conversationId: string; messageId: string; runId: string };
      accepted.push(i);
      return { runId: i.runId, messageId: i.messageId, conversationId: i.conversationId, request: i.request, message: { runStatus: "queued" }, recoveryCount: 0, cancelReason: null, principalId: i.principalId, workspaceId: "ws" };
    },
    poll: async (...args: unknown[]) => { pollCalls.push(args); return polls.shift() ?? null; },
    head: async () => ({ runId: "run-x", messageId: "m1", conversationId: "c1", principalId: "owner", workspaceId: "ws" }),
    cancel: async (input: { runId: string; reason: string }) => { cancels.push(input); },
    cancelPending: async () => null,
  };
  const acceptance = createOwnerChatAcceptance({
    store: store as never, now: () => 1, mintRunId: () => "run-x",
    launch: async ({ run }) => { launched.push(run.messageId); },
    attach: (run) => { attached.push(run.messageId); },
    recover: async ({ messageId }) => { recovered.push(messageId); },
    sleep: async ({ ms }) => { sleeps.push(ms); },
  }, {});
  return { acceptance, accepted, launched, attached, cancels, recovered, sleeps, pollCalls };
}

const base = { principalId: "owner", workspaceId: "ws", conversationId: "c1", messageId: "m1" };

test("browser-supplied context.routine is stripped", async () => {
  const h = harness();
  await h.acceptance.acceptOwnerChatRun({ ...base, context: { prompt: "hi", routine: { routineId: "evil", runId: "x", catchUp: true, slotAt: 1 } } }, {});
  const context = JSON.parse(h.accepted[0]!.request.contextRef) as Record<string, unknown>;
  assert.equal("routine" in context, false);
  assert.equal(context.principalId, "owner");
  // The browser proxy fallback shares the same strip.
  const forwarded = sanitizeBrowserRunContext({ decoded: { prompt: "hi", routine: MARKER, recoveryMode: "native", recoverySessionId: "s" } }, {});
  assert.deepEqual(forwarded, { prompt: "hi" });
});

test("a trusted routine option replaces any browser marker with the trusted values", async () => {
  const h = harness();
  await h.acceptance.acceptOwnerChatRun({ ...base, context: { prompt: "p", routine: { routineId: "evil" } } }, { agentId: "claude", routine: MARKER });
  const context = JSON.parse(h.accepted[0]!.request.contextRef) as Record<string, unknown>;
  assert.deepEqual(context.routine, MARKER);
  assert.equal(h.accepted[0]!.request.agentId, "claude");
});

test("acceptance commits before launch and the launch and attach use the accepted message", async () => {
  const h = harness();
  const run = await h.acceptance.acceptOwnerChatRun({ ...base, context: { prompt: "p" } }, {});
  assert.equal(run?.messageId, "m1");
  assert.deepEqual(h.launched, ["m1"]);
  assert.deepEqual(h.attached, ["m1"]);
});

test("settlement maps the saved run status, backing off 1 to 5 seconds and sharing one read per tick", async () => {
  const running = JSON.stringify({ runStatus: "running", content: "", events: [] });
  const done = JSON.stringify({ runStatus: "succeeded", content: "All  done.\nThanks", events: [{ kind: "x" }] });
  const h = harness({ polls: [{ cursor: "a", messageJson: running }, { cursor: "a" }, { cursor: "a" }, { cursor: "a" }, { cursor: "b", messageJson: done }] });
  const seen: unknown[][] = [];
  const result = await h.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, { onEvents: (events) => { seen.push([...events]); } });
  assert.deepEqual(result, { status: "completed", text: "All  done.\nThanks" });
  assert.deepEqual(h.sleeps, [1000, 2000, 4000, 5000]);
  assert.equal(seen.length, 2);
});

test("settlement preserves failed and canceled and treats a missing run as failed", async () => {
  const failed = harness({ polls: [{ cursor: "a", messageJson: JSON.stringify({ runStatus: "failed", content: "boom" }) }] });
  assert.equal((await failed.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, {})).status, "failed");
  const canceled = harness({ polls: [{ cursor: "a", messageJson: JSON.stringify({ runStatus: "canceled", content: "" }) }] });
  assert.equal((await canceled.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, {})).status, "canceled");
  const missing = harness({ polls: [null] });
  assert.equal((await missing.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, {})).status, "failed");
});

test("settlement stops when the signal aborts", async () => {
  const h = harness({ polls: [{ cursor: "a", messageJson: JSON.stringify({ runStatus: "running", content: "" }) }] });
  const controller = new AbortController();
  controller.abort();
  const result = await h.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, { signal: controller.signal });
  assert.equal(result.status, "canceled");
});

test("cancelChatRun cancels the owned run by saved message id and recovers it once", async () => {
  const h = harness();
  assert.equal(await h.acceptance.cancelChatRun({ ...base }, { reason: "routine-interrupted" }), true);
  assert.deepEqual(h.cancels, [{ runId: "run-x", reason: "routine-interrupted" }]);
  assert.deepEqual(h.recovered, ["m1"]);
  // Another owner's run is not cancelable through this seam.
  assert.equal(await h.acceptance.cancelChatRun({ ...base, principalId: "other" }, {}), false);
  assert.equal(h.cancels.length, 1);
});

/** Codex FIX 14: P6's AG-UI entry (`acceptOwnedAssistantRun`) and P3's trusted routine acceptance share one seam. */
function agUiPorts(h: ReturnType<typeof harness>) {
  const store = { accept: async (input: never) => { const i = input as { runId: string; messageId: string; principalId: string; conversationId: string; request: unknown };
    h.accepted.push(i as never); return { ...i, workspaceId: "ws", message: { runStatus: "queued" }, recoveryCount: 0, cancelReason: null }; } };
  return { store: store as never, now: () => 1, mintRunId: () => "run-x", onAccepted: () => {}, launch: async ({ run }: { run: { messageId: string } }) => { h.launched.push(run.messageId); }, watch: () => {} } as never;
}

test("the AG-UI entry strips a browser routine marker: no browser path can stamp routine authority", async () => {
  const h = harness();
  const run = await acceptOwnedAssistantRun({ ...base, request: { contextRef: JSON.stringify({ prompt: "hi", routine: MARKER, recoveryMode: "native" }) }, ports: agUiPorts(h) }, {});
  assert.ok(run);
  const context = JSON.parse(h.accepted[0]!.request.contextRef) as Record<string, unknown>;
  assert.equal("routine" in context, false);
  assert.equal("recoveryMode" in context, false);
  assert.equal(context.prompt, "hi");
});

test("Stop from the owner-chat seam reaches the SAME run the AG-UI entry accepted", async () => {
  const h = harness();
  const run = await acceptOwnedAssistantRun({ ...base, request: { contextRef: "{}" }, ports: agUiPorts(h) }, {});
  const store = { head: async () => run, cancel: async (input: { runId: string; reason: string }) => { h.cancels.push(input); } };
  assert.equal(await cancelOwnedRun({ ...base, ports: { store: store as never, recover: async ({ messageId }) => { h.recovered.push(messageId); } } }), true);
  assert.deepEqual(h.cancels, [{ runId: run!.runId, reason: "user-stop" }]);
  assert.deepEqual(h.recovered, ["m1"]);
});

test("durable ownership is authorized before Stop: another principal or workspace cannot cancel", async () => {
  for (const [name, scope] of [["principal", { ...base, principalId: "intruder" }], ["workspace", { ...base, workspaceId: "ws-other" }]] as const) {
    const h = harness();
    const run = await acceptOwnedAssistantRun({ ...base, request: { contextRef: "{}" }, ports: agUiPorts(h) }, {});
    const store = { head: async () => run, cancel: async (input: { runId: string; reason: string }) => { h.cancels.push(input); } };
    assert.equal(await cancelOwnedRun({ ...scope, ports: { store: store as never, recover: async () => {} } }), false, name);
    assert.deepEqual(h.cancels, [], name);
  }
});

test("Codex FIX 3: routines stay dark — the release flag is off at the host root", () => {
  assert.equal(ROUTINES_RELEASE_ENABLED, false);
});

test("settlement without a polling port reads a scoped saved message by id", async () => {
  const calls: unknown[] = [];
  const sleepCalls: number[] = [];
  const message = { runStatus: "succeeded", content: "Retained reply", events: [{ type: "text_delta", delta: "Retained reply" }] };
  const scope = { principalId: "owner", workspaceId: "ws", messageId: "m1" };
  const store = { load: async (...args: unknown[]) => {
    calls.push(args);
    return { ...base, message };
  } };
  const acceptance = createOwnerChatAcceptance({
    store: store as unknown as Parameters<typeof createOwnerChatAcceptance>[0]["store"], now: () => 5, mintRunId: () => "attempt-4",
    launch: async () => assert.fail("settlement must not launch"), attach: () => assert.fail("settlement must not attach"),
    recover: async () => assert.fail("settlement must not recover"), sleep: async ({ ms }) => { sleepCalls.push(ms); },
  });
  const events: unknown[] = [];
  assert.deepEqual(await acceptance.watchSettlement(scope, { onEvents: (batch) => { events.push(...batch); } }), { status: "completed", text: "Retained reply" });
  assert.deepEqual(events, [{ type: "text_delta", delta: "Retained reply" }]);
  assert.deepEqual(await acceptance.watchSettlement({ ...scope, workspaceId: "foreign" }, { onEvents: () => assert.fail("foreign events") }), { status: "failed", text: "" });
  assert.deepEqual(await acceptance.watchSettlement({ ...scope, principalId: "foreign" }, { onEvents: () => assert.fail("foreign events") }), { status: "failed", text: "" });
  assert.deepEqual(calls, [[{ messageId: "m1" }, {}], [{ messageId: "m1" }, {}], [{ messageId: "m1" }, {}]]);
  assert.deepEqual(sleepCalls, []);
});

test("the AG-UI entry accepts malformed or non-object stored context only as an empty envelope", async () => {
  for (const contextRef of ["{corrupt", "null", '["array"]', "42"]) {
    const h = harness();
    await acceptOwnedAssistantRun({ ...base, request: { agentId: "claude", contextRef }, ports: agUiPorts(h) }, {});
    assert.deepEqual(h.accepted.map(({ request }) => request), [{ agentId: "claude", contextRef: "{}" }], contextRef);
    assert.deepEqual(h.launched, ["m1"], contextRef);
  }
});

/** Production-assembly deps: only the ledger, tracker and observability ports the assemblers read. */
function productionDeps({ durable, captures }: { durable?: unknown; captures?: unknown[][] }) {
  const tracker = { capture: (...args: unknown[]) => { captures?.push(args); }, error: () => {} };
  return { chatRunLedger: durable === undefined ? {} : { durable }, tracker, observability: {} } as unknown as AssistantAcceptanceRouteDeps;
}

test("without a durable ledger store both production assemblers decline, so the caller keeps its legacy start", () => {
  const deps = productionDeps({});
  assert.equal(ownerChatAcceptanceFor({ deps }), undefined);
  assert.equal(assistantRunAcceptancePorts({ deps, principalId: "owner-7" }), null);
});

test("the production start capture names the verified principal and the accepted message", () => {
  const captures: unknown[][] = [];
  const store = { accept: async () => null, poll: async () => null, cancel: async () => {} };
  const ports = assistantRunAcceptancePorts({ deps: productionDeps({ durable: store, captures }), principalId: "owner-7" });
  assert.equal(ports?.store, store, "the ledger's own durable store is the acceptance store");
  ports!.onAccepted({ run: { messageId: "msg-42", principalId: "someone-else" } } as never, {});
  assert.deepEqual(captures, [[{ name: "assistant_run_started", userId: "owner-7" },
    { properties: { chatSurface: "admin", logicalRunId: "msg-42", eventId: "assistant-start:msg-42" } }]]);
});

test("the production settlement back-off wakes as soon as the request is aborted instead of waiting out its delay", async () => {
  const store = { poll: async () => ({ cursor: "c", messageJson: JSON.stringify({ runStatus: "running", content: "" }) }), cancel: async () => {} };
  const acceptance = ownerChatAcceptanceFor({ deps: productionDeps({ durable: store }) });
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 20);
  const result = await acceptance!.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, { signal: controller.signal });
  assert.equal(result.status, "canceled");
  assert.ok(Date.now() - started < 800, `the 1 s back-off was cut short by the abort (took ${Date.now() - started} ms)`);
});

test("the production owner-chat acceptance captures the run's own principal and dispatches each queued run through the daemon client", async () => {
  const captures: unknown[][] = [];
  const readyCalls: string[] = [];
  const runFor = (input: { runId: string; messageId: string; conversationId: string; request: unknown }, principalId: string | null) => ({
    runId: input.runId, messageId: input.messageId, conversationId: input.conversationId, workspaceId: "ws", principalId,
    request: input.request, recoveryCount: 0, cancelReason: null, message: { id: input.messageId, role: "assistant", content: "", runStatus: "queued" },
  });
  // The owner of each accepted row is decided by the store, not the caller: m-anon is a principal-less (legacy) row.
  const store = {
    accept: async (input: { runId: string; messageId: string; conversationId: string; request: unknown }) => runFor(input, input.messageId === "m-anon" ? null : "owner-9"),
    poll: async () => null, cancel: async () => {},
  };
  const deps = {
    ...productionDeps({ durable: store, captures }),
    assistantDaemonDemand: { ensureReady: async () => { readyCalls.push("ensure"); throw new Error("daemon parked"); }, isReady: () => false },
  } as unknown as AssistantAcceptanceRouteDeps;
  const acceptance = ownerChatAcceptanceFor({ deps })!;

  const anon = await acceptance.acceptOwnerChatRun({ principalId: "caller", workspaceId: "ws", conversationId: "c1", messageId: "m-anon", context: {} });
  assert.equal(anon?.principalId, null);
  assert.deepEqual(readyCalls, [], "a principal-less run is refused by the client before it wakes the daemon");
  assert.deepEqual(captures, [[{ name: "assistant_run_started", userId: "" },
    { properties: { chatSurface: "admin", logicalRunId: "m-anon", eventId: "assistant-start:m-anon" } }]]);

  captures.length = 0;
  const owned = await acceptance.acceptOwnerChatRun({ principalId: "caller", workspaceId: "ws", conversationId: "c1", messageId: "m-own", context: {} });
  assert.equal(owned?.messageId, "m-own", "a lost launch leaves the committed run accepted");
  assert.deepEqual(readyCalls, ["ensure"], "the queued owned run is launched through the HTTP daemon client, which wakes the daemon first");
  assert.deepEqual(captures, [[{ name: "assistant_run_started", userId: "owner-9" },
    { properties: { chatSurface: "admin", logicalRunId: "m-own", eventId: "assistant-start:m-own" } }]]);
});

test("settlement reads past an unknown status and malformed events, settling with empty text when the saved content is not a string", async () => {
  const odd = JSON.stringify({ runStatus: 7, content: "partial", events: "not-a-list" });
  const done = JSON.stringify({ runStatus: "succeeded", content: 42 });
  const h = harness({ polls: [{ cursor: "a", messageJson: odd }, { cursor: "b", messageJson: done }] });
  const seen: unknown[][] = [];
  const result = await h.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }, { onEvents: (events) => { seen.push([...events]); } });
  assert.deepEqual(result, { status: "completed", text: "" });
  assert.deepEqual(seen, [[], []], "a non-array events field is observed as no events");
  assert.deepEqual(h.sleeps, [1000], "a numeric status is not terminal, so it waits once");

  const quiet = harness({ polls: [{ cursor: "c", messageJson: JSON.stringify({ runStatus: "failed", content: "boom" }) }] });
  assert.deepEqual(await quiet.acceptance.watchSettlement({ principalId: "owner", workspaceId: "ws", messageId: "m1" }), { status: "failed", text: "boom" },
    "no event observer is needed to settle");
});

test("the production owner-chat cancel reads a head-less store by load and recovers through the shared finalizer", async () => {
  const cancels: unknown[] = [];
  const store = {
    load: async (input: unknown) => (input as { messageId: string }).messageId === "m1"
      ? { runId: "run-9", messageId: "m1", conversationId: "c1", principalId: "owner", workspaceId: "ws" } : null,
    cancel: async (input: unknown) => { cancels.push(input); },
    poll: async () => null,
  };
  const deps = productionDeps({ durable: store });
  const recovered: unknown[] = [];
  assistantRunFinalizerFor({ ledger: deps.chatRunLedger }, {}).recover = async (...args: unknown[]) => { recovered.push(args); return "finalized"; };
  const acceptance = ownerChatAcceptanceFor({ deps })!;
  assert.equal(await acceptance.cancelChatRun({ principalId: "owner", workspaceId: "ws", messageId: "m1", conversationId: "c1" }), true);
  assert.deepEqual(cancels, [{ runId: "run-9", reason: "user-stop" }]);
  assert.deepEqual(recovered, [[{ messageId: "m1", trigger: "browser" }, {}]]);
  assert.equal(await acceptance.cancelChatRun({ principalId: "owner", workspaceId: "ws", messageId: "m-gone", conversationId: "c1" }), false);
  assert.equal(cancels.length, 1);
});

test("settlement polls keep the owner scope and advance the cursor only with a saved message", async () => {
  const h = harness({ polls: [
    { cursor: "saved-1", messageJson: JSON.stringify({ runStatus: "running", events: [{ id: "partial" }] }) },
    { cursor: "empty-poll" },
    { cursor: "saved-2", messageJson: JSON.stringify({ runStatus: "succeeded", content: "Finished", events: [{ id: "final" }] }) },
  ] });
  const scope = { principalId: "owner", workspaceId: "ws", messageId: "m1" };
  const seen: unknown[][] = [];
  const result = await h.acceptance.watchSettlement(scope, { cursor: "initial", onEvents: events => { seen.push([...events]); } });
  assert.deepEqual(result, { status: "completed", text: "Finished" });
  assert.deepEqual(seen, [[{ id: "partial" }], [{ id: "final" }]]);
  assert.deepEqual(h.pollCalls, [[scope, { cursor: "initial" }], [scope, { cursor: "saved-1" }], [scope, { cursor: "saved-1" }]]);
  assert.deepEqual(h.sleeps, [1000, 2000]);
});

test("settlement passes the observer's signal to sleep and stops before another read after abort", async () => {
  const controller = new AbortController();
  const reads: unknown[][] = [];
  const waits: unknown[][] = [];
  const acceptance = createOwnerChatAcceptance({
    store: { poll: async (...args: unknown[]) => {
      reads.push(args);
      return { cursor: "running", messageJson: JSON.stringify({ runStatus: "running", events: [] }) };
    } } as unknown as Parameters<typeof createOwnerChatAcceptance>[0]["store"],
    now: () => 7, mintRunId: () => "unused",
    launch: async () => assert.fail("watching must not launch"), attach: () => assert.fail("watching must not attach"),
    recover: async () => assert.fail("watching must not recover"),
    sleep: async (...args) => { waits.push(args); controller.abort(); },
  });
  const scope = { principalId: "owner-7", workspaceId: "workspace-7", messageId: "message-7" };
  assert.deepEqual(await acceptance.watchSettlement(scope, { signal: controller.signal }), { status: "canceled", text: "" });
  assert.deepEqual(reads, [[scope, {}]]);
  assert.deepEqual(waits, [[{ ms: 1000, signal: controller.signal }, {}]]);
});

test("settlement prefers the head port to load and refuses a missing head without sleeping", async () => {
  const calls: unknown[][] = [];
  const scope = { principalId: "owner-7", workspaceId: "workspace-7", messageId: "message-7" };
  const acceptance = createOwnerChatAcceptance({
    store: {
      head: async (...args: unknown[]) => { calls.push(args); return null; },
      load: async () => assert.fail("head must be preferred"),
    } as unknown as Parameters<typeof createOwnerChatAcceptance>[0]["store"],
    now: () => 7, mintRunId: () => "unused",
    launch: async () => assert.fail("watching must not launch"), attach: () => assert.fail("watching must not attach"),
    recover: async () => assert.fail("watching must not recover"), sleep: async () => assert.fail("missing runs must not wait"),
  });
  assert.deepEqual(await acceptance.watchSettlement(scope), { status: "failed", text: "" });
  assert.deepEqual(calls, [[{ messageId: "message-7" }, {}]]);
});
