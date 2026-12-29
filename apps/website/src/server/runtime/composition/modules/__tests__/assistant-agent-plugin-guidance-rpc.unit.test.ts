import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test, { type TestContext } from "node:test";
import { createRouteDeps } from "../../app.js";
import { attemptScopeOf, commitGuidanceOffer, prepareGuidanceOffer, type GuidanceRpcPorts } from "../assistant-agent-plugin-guidance-rpc.js";

/** Real accepted heads keep this fixture aligned with the durable-store contract. */
async function guidanceFixture({ t, id }: { t: TestContext; id: string }, _optional = {}) {
  t.mock.method(console, "warn", () => {});
  const deps = createRouteDeps();
  const runId = `guidance-${id}`;
  const conversationId = `${runId}-chat`;
  await deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: "member" }).create({ id: conversationId });
  await deps.chatRunLedger.durable!.accept({ runId, conversationId, messageId: `${runId}-answer`, principalId: "member",
    workspaceId: deps.workspaceId, now: 1_791_504_000_000,
    request: { contextRef: JSON.stringify({ prompt: "Read notes", principalId: "forged", pluginRefIds: ["notes"] }) } }, {});
  const head = await deps.chatRunLedger.durable!.find({ runId }, {});
  assert.ok(head);
  type LiveHead = Awaited<ReturnType<GuidanceRpcPorts["findLive"]>>;
  let current: LiveHead = head;
  const forgotten: unknown[] = [];
  const ports: GuidanceRpcPorts = {
    findLive: async input => input.runId === runId ? current : undefined,
    controller: { forget: (required, optional) => { forgotten.push({ required, optional }); } },
    pinnedPrefix: async () => "Pinned notes",
    refusalPrefix: () => "Withheld tools",
    contextFor: ({ run, context, signal }) => ({ principal: { id: run.principalId }, conversationId: run.conversationId,
      state: context.agentPluginState, query: context.prompt, pinned: context.pluginRefIds, signal,
      emitSurface: async () => {}, publish: async () => {} }),
  };
  return { head, ports, runId, forgotten, setHead: ({ value }: { value: LiveHead }) => { current = value; } };
}

const NOT_LIVE = { ok: false, error: { code: "NOT_FOUND", message: "a live site run is required" } };
const UNAVAILABLE = { ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "plugin preflight is unavailable" } };

test("guidance refuses a missing run or a head with no principal before resolving pinned text", async t => {
  const f = await guidanceFixture({ t, id: "missing-owner" });
  let pins = 0;
  f.ports.pinnedPrefix = async () => { pins++; return "must not load"; };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: "unknown" }), NOT_LIVE);
  f.setHead({ value: { ...f.head, principalId: null } });
  assert.equal(attemptScopeOf({ head: { ...f.head, principalId: null } }), undefined);
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }), NOT_LIVE);
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: f.runId, offerId: "old", deliveredIds: [] }), NOT_LIVE);
  assert.equal(pins, 0);
});

test("a live run without offer or commit capabilities returns service unavailable", async t => {
  const f = await guidanceFixture({ t, id: "unavailable" });
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }), UNAVAILABLE);
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: f.runId, offerId: "old", deliveredIds: [] }), UNAVAILABLE);
});

test("an unavailable explicit pick fails closed without drafting optional guidance", async t => {
  const f = await guidanceFixture({ t, id: "missing-pin" });
  const picked: unknown[] = [];
  let offers = 0;
  f.ports.pinnedPrefix = async required => { picked.push(required); return { refusal: "Agent Plugin 'notes' is not installed" }; };
  f.ports.controller.offer = async () => { offers++; throw new Error("must not draft"); };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }),
    { ok: true, value: { prefix: null, refusalPrefix: "Withheld tools", pluginIds: [], offer: null, pinRefusal: "Agent Plugin 'notes' is not installed" } });
  assert.deepEqual(picked, [{ pluginRefIds: ["notes"] }]);
  assert.equal(offers, 0);
});

test("a live offer preserves the controller's draft and reads delivered ids for that run", async t => {
  const f = await guidanceFixture({ t, id: "successful-offer" });
  const draft = { offerId: "draft-9", fullSections: [{ pluginId: "notes", text: "Use the notes API" }],
    fullPrefix: "Complete notes guidance", catalogPrefix: "Notes catalog row" };
  const offered: unknown[] = [];
  const idsFor: unknown[] = [];
  const abort = new AbortController();
  f.ports.controller.offer = async ({ runId, messageId, scope, offerId }) => {
    offered.push({ runId, messageId, scope, offerId });
    return draft;
  };
  f.ports.controller.guidanceIds = required => { idsFor.push(required); return ["calendar", "notes"]; };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }, { signal: abort.signal }),
    { ok: true, value: { prefix: "Pinned notes", refusalPrefix: "Withheld tools", pluginIds: ["calendar", "notes"], offer: draft } });
  assert.equal(offered.length, 1);
  const call = offered[0] as { runId: string; messageId: string; scope: unknown; offerId: string };
  assert.deepEqual({ runId: call.runId, messageId: call.messageId, scope: call.scope },
    { runId: f.runId, messageId: `${f.runId}-answer`, scope: { runId: f.runId, attempt: f.head.recoveryCount, principalId: "member" } });
  assert.match(call.offerId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(idsFor, [{ runId: f.runId }]);
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
  abort.abort();
  assert.deepEqual(f.forgotten, [], "a completed offer has released its request abort listener");
});

for (const field of ["runId", "recoveryCount", "principalId", "workspaceId", "conversationId", "messageId"] as const) {
  test(`a changed ${field} while pinned guidance loads invalidates the offer`, async t => {
    const f = await guidanceFixture({ t, id: `changed-${field}` });
    let offers = 0;
    f.ports.controller.offer = async () => { offers++; throw new Error("must not draft"); };
    f.ports.pinnedPrefix = async () => {
      const changed = field === "recoveryCount" ? { ...f.head, recoveryCount: f.head.recoveryCount + 1 } : { ...f.head, [field]: "replacement" };
      f.setHead({ value: changed });
      return "Late private guidance";
    };
    assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }), NOT_LIVE);
    assert.equal(offers, 0);
  });
}

test("the offer liveness callback fences attempt and principal before consulting the current owner", async t => {
  const f = await guidanceFixture({ t, id: "callback-fence" });
  const live: boolean[] = [];
  const principals: string[] = [];
  f.ports.controller.offer = async ({ scope, isAttemptLive, context }) => {
    if (!scope || !isAttemptLive) throw new Error("offer liveness ports are required");
    principals.push(context.principal.id);
    live.push(await isAttemptLive(scope));
    live.push(await isAttemptLive({ ...scope, attempt: scope.attempt + 1 }));
    live.push(await isAttemptLive({ ...scope, principalId: "other-member" }));
    live.push(await isAttemptLive({ ...scope, runId: "unknown" }));
    f.setHead({ value: undefined });
    live.push(await isAttemptLive(scope));
    f.setHead({ value: f.head });
    throw new Error("optional controller unavailable");
  };
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }),
    { ok: true, value: { prefix: "Pinned notes", refusalPrefix: "Withheld tools", pluginIds: [], offer: null } });
  assert.deepEqual(live, [true, false, false, false, false]);
  assert.deepEqual(principals, ["member"], "the accepted principal replaces contextRef's forged principal");
});

for (const when of ["before", "during", "after"] as const) {
  test(`request abort ${when} drafting releases pending guidance only while the offer is active`, async t => {
    const f = await guidanceFixture({ t, id: `abort-${when}` });
    const abort = new AbortController();
    if (when === "before") abort.abort();
    const signals: Array<AbortSignal | undefined> = [];
    const observed: boolean[] = [];
    f.ports.controller.offer = async ({ context }) => {
      signals.push(context.signal);
      if (when === "during") abort.abort();
      observed.push(context.signal?.aborted ?? false);
      throw new Error("optional controller unavailable");
    };
    const result = await prepareGuidanceOffer({ ...f.ports, runId: f.runId }, { signal: abort.signal });
    assert.deepEqual(result, { ok: true, value: { prefix: "Pinned notes", refusalPrefix: "Withheld tools", pluginIds: [], offer: null } });
    assert.deepEqual(observed, [when !== "after"]);
    assert.ok(signals[0] instanceof AbortSignal);
    assert.equal(getEventListeners(abort.signal, "abort").length, 0);
    if (when === "after") abort.abort();
    assert.equal(signals[0]?.aborted, when !== "after");
    assert.deepEqual(f.forgotten, when === "after" ? [] : [{ required: { runId: f.runId }, optional: { preservePending: true } }]);
  });
}

test("losing the run during optional drafting discards the prepared prefix and ids", async t => {
  const f = await guidanceFixture({ t, id: "lost-after-draft" });
  f.ports.controller.offer = async () => { f.setHead({ value: undefined }); throw new Error("offline"); };
  f.ports.controller.guidanceIds = () => ["previously-delivered"];
  assert.deepEqual(await prepareGuidanceOffer({ ...f.ports, runId: f.runId }), NOT_LIVE);
});

for (const withSignal of [false, true]) {
  test(`commit forwards the accepted scope, selection and ${withSignal ? "supplied" : "absent"} signal`, async t => {
    const f = await guidanceFixture({ t, id: `commit-${withSignal}` });
    const calls: unknown[] = [];
    const abort = new AbortController();
    f.ports.controller.commit = async (required, optional) => { calls.push({ required, optional }); return { guidanceIds: ["notes", "calendar"] }; };
    assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: f.runId, offerId: "offer-7", deliveredIds: ["calendar"] }, withSignal ? { signal: abort.signal } : {}),
      { ok: true, value: { pluginIds: ["notes", "calendar"] } });
    assert.deepEqual(calls, [{ required: { scope: { runId: f.runId, attempt: f.head.recoveryCount, principalId: "member" }, offerId: "offer-7", deliveredIds: ["calendar"] },
      optional: withSignal ? { signal: abort.signal } : {} }]);
  });
}

test("a successful controller commit cannot return ids after ownership changes", async t => {
  const f = await guidanceFixture({ t, id: "lost-after-commit" });
  f.ports.controller.commit = async () => { f.setHead({ value: { ...f.head, principalId: "replacement" } }); return { guidanceIds: ["private-plugin"] }; };
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: f.runId, offerId: "offer-8", deliveredIds: [] }), NOT_LIVE);
});

test("a controller refusal returns a conflict without echoing private guidance or error text", async t => {
  const f = await guidanceFixture({ t, id: "commit-refused" });
  f.ports.controller.commit = async () => { throw new Error("PRIVATE_GUIDANCE_DIAGNOSTIC"); };
  assert.deepEqual(await commitGuidanceOffer({ ...f.ports, runId: f.runId, offerId: "offer-private", deliveredIds: ["notes"] }),
    { ok: false, error: { code: "CONFLICT", message: "This plugin guidance choice could not be recorded." } });
});
