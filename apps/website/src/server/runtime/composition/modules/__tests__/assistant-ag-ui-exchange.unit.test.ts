import { bindDaemonApprovalAnswer, createDaemonApprovalAnswer } from "../assistant-ag-ui.js";
import { createNoopObservabilityPort, type OutboundCallTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { askOnce, createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createAdminAgUiApprovals } from "#src/assistant/admin-ag-ui-approvals";
import { createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { RUN_PRINCIPAL_HEADER } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

const ANSWER = { owner: "owner-1", toolId: "posts.delete", exchangeId: "exchange-1", allow: true };

test("redemption uses injected HTTP, endpoint and credentials with the parked principal", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = createDaemonApprovalAnswer({
    endpoint: () => "http://daemon/api/admin/v1/mcp-ui/tool-calls", token: () => "host-token",
    post: async ({ url, init }) => { calls.push({ url, init }); return new Response(null, { status: 202 }); },
  });
  assert.equal(await answer(ANSWER), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://daemon/api/admin/v1/mcp-ui/tool-calls");
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer host-token");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
    toolName: "posts.delete", params: { __exchangeId: "exchange-1", decision: "confirm" },
  });
});

test("a site-parked exchange is answered from this process's own store, never the daemon route", async () => {
  const deliveries: unknown[] = [];
  let posted = 0;
  const answer = createDaemonApprovalAnswer({
    endpoint: () => "http://daemon/api/admin/v1/mcp-ui/tool-calls", token: () => "host-token",
    post: async () => { posted += 1; return new Response(null, { status: 202 }); },
    deliver: (required, optional) => { deliveries.push({ required, optional }); return { ok: true } as const; },
  });
  assert.equal(await answer(ANSWER), true);
  assert.equal(posted, 0, "the daemon cannot see a site tool's exchange");
  assert.deepEqual(deliveries, [{ required: { exchangeId: "exchange-1", principalId: "owner-1",
    params: { __exchangeId: "exchange-1", decision: "confirm" } }, optional: { toolId: "posts.delete" } }]);
});

test("a local binding mismatch is refused, not forwarded to the daemon", async () => {
  let posted = 0;
  const answer = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer", token: () => undefined,
    post: async () => { posted += 1; return new Response(null, { status: 202 }); },
    deliver: () => ({ ok: false, reason: "binding-mismatch" }) });
  assert.equal(await answer({ ...ANSWER, allow: false }), false);
  assert.equal(posted, 0, "the local store owns this id; another store must not be asked");
});

test("a local exception or unrecognized refusal never triggers a daemon delivery", async () => {
  for (const throws of [false, true]) {
    let posted = 0;
    const answer = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer", token: () => undefined,
      post: async () => { posted++; return new Response(null, { status: 202 }); },
      deliver: () => {
        if (throws) throw new Error("local delivery interrupted");
        return { ok: false, reason: "unavailable" };
      } });
    assert.equal(await answer(ANSWER), false);
    assert.equal(posted, 0);
  }
});

test("an exchange the local store does not know still reaches the daemon route", async () => {
  const posts: string[] = [];
  const answer = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer", token: () => undefined,
    post: async ({ url }) => { posts.push(url); return new Response(null, { status: 202 }); },
    deliver: () => ({ ok: false, reason: "unknown-or-closed" }) });
  assert.equal(await answer(ANSWER), true);
  assert.deepEqual(posts, ["http://daemon/answer"], "a frontend tool's exchange lives in the daemon");
});

for (const delayed of [false, true]) {
  test(delayed ? "a late checkpoint never retries an expired exchange" : "the checkpoint cancels a live exchange before its TTL", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const scheduler = createTimeoutScheduler({});
    const clock = { nowMs: Date.now };
    const incidents = createComposedIncidentReporter({ clock });
    const store = createSurfaceExchangeStore({ scheduler, clock, idGenerator: { newId: () => ANSWER.exchangeId },
      defaultChannel: "mcp-ui" }, { idleTtlMs: 10_000 });
    const { owner, toolId } = ANSWER;
    const exchange = store.open({ binding: { principalId: owner, toolId }, emit: async () => {} });
    const waiting = askOnce({ exchange, emission: { channel: "mcp-ui", payload: {} } });
    await new Promise<void>(resolve => setImmediate(resolve));
    let posts = 0;
    const deliver = t.mock.method(store, "deliver");
    const answerExchange = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer", token: () => undefined,
      post: async () => { posts++; return new Response(null, { status: 409 }); }, deliver });
    const approvals = createAdminAgUiApprovals({ ...clock, scheduler, newInterruptId: () => "interrupt-1",
      reportError: incidents.reporter, answerExchange });
    const interruptId = approvals.parkAdminApproval({ owner, threadId: "thread", runId: "run", daemonRunId: "daemon",
      card: { exchangeId: exchange.id, toolId, expiresAtMs: exchange.expiresAtMs(), message: "Delete post?" } });
    assert.ok(interruptId);
    t.mock.timers.tick(delayed ? 10_000 : 9_999);
    assert.deepEqual(await waiting, delayed ? { status: "expired" } :
      { status: "received", params: { __exchangeId: exchange.id, decision: "cancel" } });
    assert.equal(store.size(), 0);
    assert.equal(deliver.mock.callCount(), delayed ? 0 : 1);
    assert.equal(posts, 0);
    assert.equal(incidents.entries.length, 1);
    const errorId = incidents.entries[0]?.meta?.errorId;
    assert.match(String(errorId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.notEqual(errorId, "ERR-0000-0000-0000-0000");
    const result = await approvals.redeemAgUiApproval({ owner, input: { threadId: "thread", parentRunId: "run", runId: "resume",
      messages: [], state: {}, tools: [], context: [], forwardedProps: {}, resume: [{ interruptId, status: "resolved", payload: "allow" }] } });
    assert.deepEqual(result, { kind: "timed-out", errorId });
  });
}

test("failed HTTP or credential resolution returns refusal without throwing", async () => {
  for (const failToken of [false, true]) {
    const answer = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer",
      token: () => { if (failToken) throw new Error("credential unavailable"); return undefined; },
      post: async () => { throw new Error("connection refused"); },
    });
    assert.equal(await answer({ ...ANSWER, allow: false }), false);
  }
});

test("deny retains the guarded exchange address and a daemon refusal is not acceptance", async () => {
  const answer = createDaemonApprovalAnswer({ endpoint: () => "http://daemon/answer", token: () => undefined,
    post: async ({ init }) => {
      assert.equal(new Headers(init.headers).has("authorization"), false);
      assert.deepEqual(JSON.parse(String(init.body)), {
        toolName: "posts.delete", params: { __exchangeId: "exchange-1", decision: "cancel" },
      });
      return new Response(null, { status: 409 });
    },
  });
  assert.equal(await answer({ ...ANSWER, allow: false }), false);
});

test("the mounted approval answer observes a rejected POST and retains parked-owner headers", async t => {
  const original = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = "http://127.0.0.1:7890";
  t.after(() => {
    if (original === undefined) delete process.env.JINI_AGENT_DAEMON_URL;
    else process.env.JINI_AGENT_DAEMON_URL = original;
  });
  const expected = new Error("daemon disconnected");
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get(RUN_PRINCIPAL_HEADER), ANSWER.owner);
    throw expected;
  });
  const observations: unknown[] = [];
  const outcomes: OutboundCallTrackingOutcome[] = [];
  const answer = bindDaemonApprovalAnswer({ observability: {
    ...createNoopObservabilityPort({}),
    trackOutboundCall: input => {
      observations.push(input);
      return { run: fn => fn(), end: outcome => { outcomes.push(outcome); } };
    },
  } });
  assert.equal(await answer(ANSWER), false);
  assert.deepEqual(observations, [{ method: "POST", url: "http://127.0.0.1:7890/api/admin/v1/mcp-ui/tool-calls" }]);
  assert.deepEqual(outcomes, [{ error: expected }]);
});
