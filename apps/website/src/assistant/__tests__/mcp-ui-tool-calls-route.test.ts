import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import type { Principal, RunRef } from "@jini-ai/core";
import type { ToolExecutionResult, ToolExecutor } from "@jini-ai/daemon";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Route-level tests for the daemon-side half of the MCP-UI confirmation redemption endpoint
 * (`mcp-ui-tool-calls-route.ts`, ADR-053 Decision 3).
 *
 * A fake `ToolExecutor` stands in for the real one, so these assert the route's own contract — the
 * allowlist gate, the principal-header requirement, and the `ToolExecutionResult` -> HTTP mapping —
 * independent of `@jini-ai/daemon`'s actual execution machinery, which `tool-executor.test.ts`
 * (Jini) already covers. The security-critical case per the dispatch's own requirement is the third
 * test: a non-allowlisted `toolName` is rejected, and the fake executor's `execute` is never called.
 */

// `content_post_search` is the reviewed non-exchange callback carve-out, so it exercises the
// legacy execution/result-mapping branch. `settings_set_value` now answers protected setting
// cards only: allowing it to execute without an exchange would bypass the shared approval owner.
// Destructive tools similarly require a parked exchange, even for reversible trash moves.

interface RecordedCall {
  principal: Principal;
  run: RunRef;
  toolId: string;
  input: unknown;
}

function createFakeToolExecutor(
  respond: (call: RecordedCall) => ToolExecutionResult
): { executor: ToolExecutor; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const executor: ToolExecutor = {
    execute: async ({ principal, run, toolId, input }) => {
      const call = { principal, run, toolId, input };
      calls.push(call);
      return respond(call);
    },
    resumeConfirmation: () => undefined,
    cancel: () => undefined,
    getAuditRecord: () => null,
  };
  return { executor, calls };
}

function buildApp(toolExecutor: ToolExecutor, surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })): express.Express {
  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  return app;
}

async function postToolCall(baseUrl: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("rejects a call with no principal header — 401, and the executor is never invoked", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);

  const res = await postToolCall(baseUrl, { toolName: "settings_set_value", params: {} });

  assert.equal(res.status, 401);
  assert.equal(calls.length, 0);
});

test("rejects a non-string or empty toolName — 400, and the executor is never invoked", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);
  const headers = { [RUN_PRINCIPAL_HEADER]: "principal-1" };

  const missing = await postToolCall(baseUrl, { params: {} }, headers);
  const empty = await postToolCall(baseUrl, { toolName: "", params: {} }, headers);

  assert.equal(missing.status, 400);
  assert.equal(empty.status, 400);
  assert.equal(calls.length, 0);
});

test("SECURITY-CRITICAL: rejects a toolName that is not on the allowlist — 403, and the executor is never invoked", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);

  const res = await postToolCall(
    baseUrl,
    { toolName: "collections_execute_cleanup", params: {} },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as { code: string }).code, "TOOL_NOT_ALLOWLISTED");
  assert.equal(calls.length, 0, "an unlisted toolName must never reach ToolExecutor.execute — this endpoint is not a general execution surface");
});

test("executes an allowlisted toolName, passing the header principal, a synthetic run, and the given params through", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({
    executionId: "exec-1",
    status: "completed",
    output: { posts: [] },
  }));
  const baseUrl = await startTestServer(buildApp(executor), t);

  const res = await postToolCall(
    baseUrl,
    { toolName: "content_post_search", params: { query: "post", limit: 3 } },
    { [RUN_PRINCIPAL_HEADER]: "principal-42" }
  );

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { posts: [] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].principal, { id: "principal-42" });
  assert.equal(calls[0].toolId, "content_post_search");
  assert.deepEqual(calls[0].input, { query: "post", limit: 3 });
  assert.ok(calls[0].run.id.length > 0, "a synthetic RunRef must still satisfy the structural {id} contract");
});

test("surfaces a 'failed' execution result as 400 with the tool's own message", async (t) => {
  const { executor } = createFakeToolExecutor(() => ({
    executionId: "exec-2",
    status: "failed",
    error: "content_post_search: the search could not be completed.",
  }));
  const baseUrl = await startTestServer(buildApp(executor), t);

  const res = await postToolCall(
    baseUrl,
    { toolName: "content_post_search", params: { query: "post" } },
    { [RUN_PRINCIPAL_HEADER]: "principal-42" }
  );

  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "content_post_search: the search could not be completed.");
});

test("maps a non-object params to an empty object rather than forwarding an unexpected shape", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);

  await postToolCall(baseUrl, { toolName: "content_post_search", params: "not-an-object" }, { [RUN_PRINCIPAL_HEADER]: "principal-1" });

  assert.deepEqual(calls[0]?.input, {});
});

/**
 * ---- Shape 1: exchange delivery (ADR-055 Decision 1) ----
 *
 * The distinguishing property of this half is a NEGATIVE one: the executor is never touched. The
 * held-open call already passed the registry's authorization gate when the agent made it, so running
 * that gate again here would be authorizing the human's answer as though it were a fresh
 * invocation. Every test below therefore asserts `calls.length === 0` alongside its own subject.
 */

test("a body carrying an exchange id delivers to the held-open call and never invokes the executor", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const exchange = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const answer = exchange.receive({});
  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, plan: "pro", extras: ["a", "b"] } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { delivered: true });
  assert.equal(calls.length, 0, "an exchange delivery must not re-execute the tool");
  assert.deepEqual(await answer, {
    status: "received",
    params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, plan: "pro", extras: ["a", "b"] },
  });
});

test("the delivery response carries no tool output — the agent's own call returns that, to the model", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: { secret: "leaked" } }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const exchange = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  // Echoing the result here would make this response a second copy of an answer the human already
  // gave, and hand the iframe output it has no use for.
  assert.deepEqual(Object.keys((await res.json()) as object), ["delivered"]);
});

test("an unknown, expired or already-closed exchange is 409, not 404 or a silent success", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: "never-minted" } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as { code: string }).code, "SURFACE_NOT_PENDING");
  assert.equal(calls.length, 0);
});

test("an exchange delivery from the wrong principal is refused and leaves the call still waiting", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const exchange = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "alice" }, emit: async () => undefined });
  const answer = exchange.receive({});
  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id } },
    { [RUN_PRINCIPAL_HEADER]: "mallory" }
  );

  assert.equal(res.status, 409);
  assert.equal(calls.length, 0);
  assert.equal(surfaceExchanges.size(), 1, "alice's dialog is still open; her call must not be consumed");
  assert.equal(await Promise.race([answer, Promise.resolve("still-waiting" as const)]), "still-waiting");
});

test("the allowlist gate still applies to an exchange delivery, before the exchange is even looked up", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const exchange = surfaceExchanges.open({ binding: { toolId: "not_allowlisted", principalId: "principal-1" }, emit: async () => undefined });
  const res = await postToolCall(
    baseUrl,
    { toolName: "not_allowlisted", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  // Defence in depth rather than the load-bearing check (the park's own binding is that), but the
  // route must not grow a second entrance that skips a gate the other shape enforces.
  assert.equal(res.status, 403);
  assert.equal(surfaceExchanges.size(), 1);
});

test("SECURITY: a protected setting callback without an exchange never executes", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: { ok: true } }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { id: "post-1", token: "t" } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  // Protected settings can only answer the shared owner's parked call; no callback may start one.
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "'settings_set_value' is not an MCP-UI-redeemable tool", code: "TOOL_NOT_ALLOWLISTED" });
  assert.equal(calls.length, 0);
});

test("SECURITY: an empty or non-string exchange id cannot execute a protected setting", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const empty = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: "" } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );
  const wrongType = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: 42 } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.equal(empty.status, 403);
  assert.equal(wrongType.status, 403);
  assert.equal(calls.length, 0);
});

test("a top-level exchangeId works without any tool-call params — the channel-neutral carrier", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const exchange = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const answer = exchange.receive({});

  // MCP-UI has to smuggle its correlation through tool-call params, because an mcp-ui surface can
  // only answer by issuing a tool call. A channel that can name the exchange directly — A2UI, the
  // protocol's own surface_response, anything later — uses this and never touches that shape. That
  // is what stops this route from being MCP-only.
  const res = await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", exchangeId: exchange.id, params: { action: "submit", value: 7 } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.equal(res.status, 202);
  assert.equal(calls.length, 0);
  assert.deepEqual(await answer, { status: "received", params: { action: "submit", value: 7 } });
});

test("a top-level exchangeId wins over a params-borne one, so one body cannot name two exchanges", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);

  const real = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const other = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const realAnswer = real.receive({});

  await postToolCall(
    baseUrl,
    { toolName: "settings_set_value", exchangeId: real.id, params: { [SURFACE_EXCHANGE_ID_PARAM]: other.id } },
    { [RUN_PRINCIPAL_HEADER]: "principal-1" }
  );

  assert.deepEqual(await realAnswer, { status: "received", params: { [SURFACE_EXCHANGE_ID_PARAM]: other.id } });
  assert.equal(
    await Promise.race([other.receive({}), Promise.resolve("untouched" as const)]),
    "untouched",
    "the params-borne id must not also be delivered to"
  );
});

// F6.2: both IDs are redeemable, so only the exchange's tool binding may refuse this answer.
test("a different allowlisted tool cannot answer another tool's exchange", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);
  const exchange = surfaceExchanges.open({ binding: { toolId: "settings_set_value", principalId: "principal-1" }, emit: async () => undefined });
  const answer = exchange.receive({});
  try {
    const res = await postToolCall(baseUrl,
      { toolName: "settings_clear_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, decision: "confirm" } },
      { [RUN_PRINCIPAL_HEADER]: "principal-1" });
    assert.equal(res.status, 409);
    assert.equal(calls.length, 0);
    assert.equal(surfaceExchanges.size(), 1);
    assert.equal(await Promise.race([answer, Promise.resolve("still-waiting")]), "still-waiting");
    const valid = await postToolCall(baseUrl,
      { toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, decision: "cancel" } },
      { [RUN_PRINCIPAL_HEADER]: "principal-1" });
    assert.equal(valid.status, 202);
    assert.equal((await answer).status, "received");
  } finally {
    exchange.close({});
  }
});

const LEGACY_HEADERS = { [RUN_PRINCIPAL_HEADER]: "principal-1" };

for (const [result, status, body] of [
  [{ executionId: "x", status: "completed" }, 200, {}],
  [{ executionId: "x", status: "denied" }, 403, { error: "principal 'principal-1' is not authorized to call 'content_post_search'", code: "FORBIDDEN" }],
  [{ executionId: "x", status: "confirmation-denied" }, 409, { error: "'content_post_search' declined to run without a further confirmation this endpoint cannot supply", code: "CONFLICT" }],
  [{ executionId: "x", status: "timed-out" }, 504, { error: "'content_post_search' timed out", code: "GATEWAY_TIMEOUT" }],
  [{ executionId: "x", status: "cancelled" }, 500, { error: "'content_post_search' was cancelled before it completed", code: "INTERNAL_ERROR" }],
  [{ executionId: "x", status: "failed" }, 400, { error: "'content_post_search' failed", code: "TOOL_CALL_FAILED" }],
  [{ executionId: "x", status: "completed", output: { posts: [{ id: "p1" }] } }, 200, { posts: [{ id: "p1" }] }],
  [{ executionId: "x", status: "failed", error: "query must not be empty" }, 400, { error: "query must not be empty", code: "TOOL_CALL_FAILED" }],
] as Array<[ToolExecutionResult, number, unknown]>) {
  test(`maps a legacy redemption that ends ${result.status}${"output" in result || "error" in result ? "" : " (no output/error)"} to HTTP ${status}`, async (t) => {
    const { executor, calls } = createFakeToolExecutor(() => result);
    const baseUrl = await startTestServer(buildApp(executor), t);
    const res = await postToolCall(baseUrl, { toolName: "content_post_search", params: { query: "x" } }, LEGACY_HEADERS);
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), body);
    assert.equal(calls.length, 1);
  });
}

test("an executor that throws is reported as a 500 with its message, never a crash", async (t) => {
  for (const thrown of [new Error("tool not registered: content_post_search"), "string failure"]) {
    const executor: ToolExecutor = {
      execute: async () => { throw thrown; },
      resumeConfirmation: () => undefined, cancel: () => undefined, getAuditRecord: () => null,
    };
    const baseUrl = await startTestServer(buildApp(executor), t);
    const res = await postToolCall(baseUrl, { toolName: "content_post_search", params: {} }, LEGACY_HEADERS);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: thrown instanceof Error ? thrown.message : thrown, code: "INTERNAL_ERROR" });
  }
});

test("a request with no JSON body is a 400 validation error, and the executor is never invoked", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);
  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, { method: "POST", headers: LEGACY_HEADERS });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "'toolName' must be a non-empty string", code: "VALIDATION_ERROR" });
  assert.equal(calls.length, 0);
});

// 064d6145f (P3-T4.T): only routine_delete, which opens a card, is on the static allowlist. Routines stay dark
// (`ROUTINES_RELEASE_ENABLED=false`): no routine tool is registered then
// (`create-app-routine-wiring.test.ts`), so no routine card can ever be parked. These prove the
// browser callback cannot reach a routine writer on its own: a fresh call is refused before the
// executor, and a forged exchange id is refused (create, set-enabled) or finds nothing to answer (delete).
test("SECURITY: routine writers on the dark surface — a fresh MCP-UI callback and a forged exchange never execute", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: { ok: true } }));
  const baseUrl = await startTestServer(buildApp(executor, surfaceExchanges), t);
  const principal = { [RUN_PRINCIPAL_HEADER]: "principal-1" };

  for (const [toolName, forgedStatus] of [["routine_create", 403], ["routine_set_enabled", 403], ["routine_delete", 409]] as const) {
    const fresh = await postToolCall(baseUrl, { toolName, params: { name: "r", schedule: "daily" } }, principal);
    assert.equal(fresh.status, 403, `${toolName}: a fresh callback is refused`);
    assert.deepEqual(await fresh.json(), { error: `'${toolName}' is not an MCP-UI-redeemable tool`, code: "TOOL_NOT_ALLOWLISTED" });
    const forged = await postToolCall(baseUrl, { toolName, params: { [SURFACE_EXCHANGE_ID_PARAM]: "never-minted" } }, principal);
    assert.equal(forged.status, forgedStatus, `${toolName}: no parked routine card exists to answer`);
  }
  assert.equal(calls.length, 0, "no routine writer ever reached the executor");
  assert.equal(surfaceExchanges.size(), 0);
});

test("routine_list is not reachable from an MCP-UI callback at all", async (t) => {
  const { executor, calls } = createFakeToolExecutor(() => ({ executionId: "x", status: "completed", output: {} }));
  const baseUrl = await startTestServer(buildApp(executor), t);
  const res = await postToolCall(baseUrl, { toolName: "routine_list", params: {} }, { [RUN_PRINCIPAL_HEADER]: "principal-1" });
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});
