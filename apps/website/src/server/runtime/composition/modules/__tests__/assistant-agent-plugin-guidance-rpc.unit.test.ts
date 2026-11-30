import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createRouteDeps } from "../../app.js";
import { attemptScopeOf, prepareGuidanceOffer, commitGuidanceOffer, type GuidanceRpcPorts } from "../assistant-agent-plugin-guidance-rpc.js";

async function fixture(_required: Record<string, never>, _optional = {}) {
  const deps = createRouteDeps();
  const store = deps.chatRunLedger.durable!;
  await deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: "owner" }).create({ id: "guidance-chat" });
  await store.accept({ conversationId: "guidance-chat", messageId: "guidance-answer", runId: "guidance-run", principalId: "owner",
    workspaceId: deps.workspaceId, now: 1_791_504_000_000,
    request: { contextRef: JSON.stringify({ prompt: "Read the selected plugin", principalId: "forged", pluginRefIds: ["picked-one"] }) } }, {});
  const head = await store.find({ runId: "guidance-run" }, {});
  assert.ok(head);
  let current: typeof head | undefined = head;
  const calls: unknown[] = [];
  const ports: GuidanceRpcPorts = {
    findLive: async ({ runId }) => runId === "guidance-run" ? current : undefined,
    controller: { forget: (required, optional) => { calls.push({ forget: required, optional }); } },
    pinnedPrefix: async input => { calls.push({ pins: input }); return "pinned text"; },
    refusalPrefix: () => "withheld tools",
    contextFor: () => { throw new Error("context must not be constructed on an early refusal"); },
  };
  return { head, ports, calls, replace: (next: typeof current) => { current = next; } };
}

test("guidance without a stored principal refuses both offer and commit before calling plugin ports", async () => {
  const f = await fixture({});
  const anonymous = { ...f.head, principalId: null };
  assert.equal(attemptScopeOf({ head: anonymous }), undefined);
  f.replace(anonymous);
  const refused = { ok: false, error: { code: "NOT_FOUND", message: "a live site run is required" } };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }), refused);
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: "guidance-run", offerId: "offer", deliveredIds: ["picked-one"] }), refused);
  f.replace(undefined);
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }), refused);
  assert.deepEqual(f.calls, []);
});

test("guidance reports unavailable when the controller lacks the requested operation", async () => {
  const f = await fixture({});
  assert.deepEqual(attemptScopeOf({ head: f.head }), { runId: "guidance-run", attempt: f.head.recoveryCount, principalId: "owner" });
  const unavailable = { ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "plugin preflight is unavailable" } };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }), unavailable);
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: "guidance-run", offerId: "offer", deliveredIds: [] }), unavailable);
  assert.deepEqual(f.calls, []);
});

test("an explicit plugin whose pinned guidance cannot load refuses closed without drafting an automatic offer", async () => {
  const f = await fixture({});
  f.ports.pinnedPrefix = async input => { f.calls.push({ pins: input }); return null; };
  f.ports.controller.offer = async () => { throw new Error("automatic offer must not run for an unreadable explicit pick"); };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }), {
    ok: true, value: { prefix: null, refusalPrefix: "withheld tools", pluginIds: [], offer: null },
  });
  assert.deepEqual(f.calls, [{ pins: { pluginRefIds: ["picked-one"] } }]);
});

test("aborting a guidance offer releases that attempt, forwards cancellation and removes the abort listener", async () => {
  const f = await fixture({});
  const abort = new AbortController();
  let contextSignal: AbortSignal | undefined;
  const contexts: Array<{ principalId: string; contextPrincipalId: string; prompt: string }> = [];
  const offered: unknown[] = [];
  f.ports.contextFor = ({ run, context, signal }) => {
    contexts.push({ principalId: run.principalId, contextPrincipalId: context.principalId, prompt: context.prompt });
    contextSignal = signal;
    return { query: context.prompt } as ReturnType<GuidanceRpcPorts["contextFor"]>;
  };
  f.ports.controller.offer = async ({ runId, messageId, scope, isAttemptLive }) => {
    if (!scope || !isAttemptLive) throw new Error("the offer requires the stored attempt fence");
    offered.push({ runId, messageId, scope, live: [
      await isAttemptLive(scope), await isAttemptLive({ ...scope, attempt: scope.attempt + 1 }),
      await isAttemptLive({ ...scope, principalId: "another-owner" }), await isAttemptLive({ ...scope, runId: "missing-run" }),
    ], listeners: getEventListeners(abort.signal, "abort").length });
    abort.abort();
    return null;
  };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }, { signal: abort.signal }), {
    ok: true, value: { prefix: "pinned text", refusalPrefix: "withheld tools", pluginIds: [], offer: null },
  });
  assert.deepEqual(offered, [{ runId: "guidance-run", messageId: "guidance-answer",
    scope: { runId: "guidance-run", attempt: f.head.recoveryCount, principalId: "owner" }, live: [true, false, false, false], listeners: 1 }]);
  assert.deepEqual(contexts, [{ principalId: "owner", contextPrincipalId: "owner", prompt: "Read the selected plugin" }]);
  assert.equal(contextSignal?.aborted, true);
  assert.deepEqual(f.calls, [{ pins: { pluginRefIds: ["picked-one"] } }, { forget: { runId: "guidance-run" }, optional: { preservePending: true } }]);
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
});

test("a pre-aborted guidance request reaches the controller with cancellation and retains its pending choice", async () => {
  const f = await fixture({});
  const abort = new AbortController();
  abort.abort();
  let contextSignal: AbortSignal | undefined;
  let offers = 0;
  f.ports.contextFor = ({ signal }) => { contextSignal = signal; return { query: "cancelled request" } as ReturnType<GuidanceRpcPorts["contextFor"]>; };
  f.ports.controller.offer = async () => { offers++; return null; };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }, { signal: abort.signal }), {
    ok: true, value: { prefix: "pinned text", refusalPrefix: "withheld tools", pluginIds: [], offer: null },
  });
  assert.equal(offers, 1);
  assert.equal(contextSignal?.aborted, true);
  assert.deepEqual(f.calls, [{ pins: { pluginRefIds: ["picked-one"] } }, { forget: { runId: "guidance-run" }, optional: { preservePending: true } }]);
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
});

test("changing any stored ownership field while pins load prevents an offer for the replaced attempt", async () => {
  const f = await fixture({});
  let offers = 0;
  f.ports.controller.offer = async () => { offers++; return null; };
  for (const replacement of [
    { ...f.head, runId: "replacement-run" },
    { ...f.head, recoveryCount: f.head.recoveryCount + 1 },
    { ...f.head, principalId: "replacement-owner" },
    { ...f.head, workspaceId: "replacement-site" },
    { ...f.head, conversationId: "replacement-chat" },
    { ...f.head, messageId: "replacement-answer" },
  ]) {
    f.replace(f.head);
    f.ports.pinnedPrefix = async () => { f.replace(replacement); return "stale pinned text"; };
    assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "guidance-run" }), {
      ok: false, error: { code: "NOT_FOUND", message: "a live site run is required" },
    });
  }
  assert.equal(offers, 0);
});
