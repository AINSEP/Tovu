import { bindDaemonApprovalAnswer } from "../assistant-ag-ui.js";
import { createNoopObservabilityPort, type OutboundCallTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { RUN_PRINCIPAL_HEADER } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";
import { createDaemonApprovalAnswer } from "../assistant-ag-ui.js";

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
