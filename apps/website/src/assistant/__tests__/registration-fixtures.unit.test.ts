import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry, ToolInputError, type ToolExecutionContext, type ToolRegistration, type SurfaceEmission } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import { askOnce, createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { executeRegisteredTool, executeDelegatedRegisteredTool, invokeRegisteredTool, delegatedText } from "./fixtures/execute-registered-tool.js";
import { withConfirmingSurface } from "./fixtures/confirmed-registrations.js";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";
import { startMcpUiToolCallsServer } from "./support/mcp-ui-tool-calls-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { nodeIntervalScheduler } from "../../platform/express/jini-routes.js";

function registrationFor({ handler, descriptor = {} }: {
  handler: ToolRegistration["handler"]; descriptor?: Partial<ToolRegistration["descriptor"]>;
}, _optional = {}): ToolRegistration {
  return { descriptor: { id: "fixture_probe", description: "Fixture contract probe", inputSchema: { type: "object" }, ...descriptor },
    policy: { authorize: () => "allow" }, handler };
}

function contextFor({ input = {}, signal = new AbortController().signal }: { input?: unknown; signal?: AbortSignal }, _optional = {}): ToolExecutionContext {
  return { executionId: "outer-execution", principal: { id: "fixture-owner" }, run: { id: "fixture-run" }, input, signal };
}

test("executeRegisteredTool forwards the selected principal and live surface emitter through the real gate", async () => {
  const emissions: SurfaceEmission[] = [];
  const emission: SurfaceEmission = { channel: "mcp-ui", payload: { marker: "visible" } };
  const registration = registrationFor({ handler: async (ctx, { emitSurface } = {}) => {
    await emitSurface?.(emission);
    return { principal: ctx.principal, run: ctx.run, input: ctx.input };
  } });
  const result = await executeRegisteredTool({ registration, input: { text: "kept" } },
    { principalId: "chosen-owner", emitSurface: async value => { emissions.push(value); } });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { principal: { id: "chosen-owner" }, run: { id: "normalization-run" }, input: { text: "kept" } });
  assert.deepEqual(emissions, [emission]);
});

test("invokeRegisteredTool confirms descriptor approval and preserves the caller's context", async () => {
  const ctx = contextFor({ input: { amount: 7 } });
  const registration = registrationFor({ descriptor: { requiresConfirmation: true }, handler: async value => ({
    principal: value.principal, run: value.run, input: value.input, aborted: value.signal.aborted,
  }) });
  assert.deepEqual(await invokeRegisteredTool(registration, ctx), {
    principal: ctx.principal, run: ctx.run, input: { amount: 7 }, aborted: false,
  });
});

test("invokeRegisteredTool preserves validation errors as ToolInputError with the handler message", async () => {
  const registration = registrationFor({ handler: async () => { throw new ToolInputError({ message: "amount must be positive" }); } });
  await assert.rejects(invokeRegisteredTool(registration, contextFor({})),
    { name: "ToolInputError", message: "amount must be positive" });
});

test("invokeRegisteredTool preserves an internal failure message as an Error", async () => {
  const registration = registrationFor({ handler: async () => { throw new Error("repository offline"); } });
  await assert.rejects(invokeRegisteredTool(registration, contextFor({})), { name: "Error", message: "repository offline" });
});

test("invokeRegisteredTool maps a pre-aborted execution to AbortError without running the handler", async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();
  const registration = registrationFor({ handler: async () => { calls++; return "unexpected"; } });
  await assert.rejects(invokeRegisteredTool(registration, contextFor({ signal: controller.signal })),
    { name: "AbortError", message: "cancelled" });
  assert.equal(calls, 0);
});

test("invokeRegisteredTool names a timed-out result when the executor has no error message", { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date("2026-11-30T00:00:00.000Z") });
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let wasAborted = false;
  const controller = new AbortController();
  t.after(() => controller.abort());
  const registration = registrationFor({ descriptor: { timeoutMs: 5 }, handler: async ctx => {
    started();
    await new Promise<void>(resolve => { ctx.signal.addEventListener("abort", () => resolve(), { once: true }); });
    wasAborted = ctx.signal.aborted;
    return "late output";
  } });
  const rejection = assert.rejects(invokeRegisteredTool(registration, contextFor({ signal: controller.signal })), { name: "Error", message: "timed-out" });
  await ready;
  t.mock.timers.tick(5);
  await rejection;
  assert.equal(wasAborted, true);
});

test("delegatedText preserves text block order while excluding images", () => {
  assert.equal(delegatedText({ content: [
    { type: "text", text: "first" }, { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }, { type: "text", text: "last" },
  ] }), "first\nlast");
  assert.equal(delegatedText({ content: [] }), "");
});

test("executeDelegatedRegisteredTool retains an explicit principal through the MCP gateway and HTTP bridge", async () => {
  const registration = registrationFor({ handler: async ctx => ({ principalId: ctx.principal.id, input: ctx.input }) });
  const reply = await executeDelegatedRegisteredTool({ registration, input: { marker: "through-http" } }, { principalId: "gateway-owner" });
  assert.equal(reply.isError, undefined, delegatedText(reply));
  const visible = JSON.parse(delegatedText(reply)) as { status: string; output: unknown };
  assert.equal(visible.status, "completed");
  assert.deepEqual(visible.output, { principalId: "gateway-owner", input: { marker: "through-http" } });
});

test("publishedCatalogDescriptor uses an empty description for an omitted optional catalog description", () => {
  // Interactive tools opt out of batching, so the literal descriptor is also the published one.
  const registration = registrationFor({ descriptor: { id: "assistant_ask_choice" }, handler: async () => null });
  const inputSchema = { type: "object", properties: { question: { type: "string" } } };
  assert.deepEqual(publishedCatalogDescriptor({ registration, entry: { inputSchema } }), {
    id: "assistant_ask_choice", description: "", inputSchema,
  });
  assert.deepEqual(publishedCatalogDescriptor({ registration, entry: { description: "Ask about timing", inputSchema } }, {}), {
    id: "assistant_ask_choice", description: "Ask about timing", inputSchema,
  });
  assert.equal(registration.descriptor.description, "Fixture contract probe");
});

for (const forward of [false, true]) {
  test(`withConfirmingSurface answers the real bound exchange with${forward ? "" : "out"} an outer emitter`, { timeout: 2000 }, async t => {
    const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const exchanges: Array<ReturnType<typeof store.open>> = [];
    t.after(() => { for (const exchange of exchanges) exchange.close({}); });
    const emissions: SurfaceEmission[] = [];
    const registration = registrationFor({ handler: async (ctx, { emitSurface } = {}) => {
      assert.ok(emitSurface);
      const exchange = store.open({ binding: { toolId: "fixture_probe", principalId: ctx.principal.id }, emit: emitSurface });
      exchanges.push(exchange);
      try {
        return await askOnce({ exchange, emission: { channel: "mcp-ui", payload: { resource: { resource: {
          text: JSON.stringify({ [SURFACE_EXCHANGE_ID_PARAM]: exchange.id }),
        } } } } });
      } finally { exchange.close({}); }
    } });
    const wrapped = withConfirmingSurface({ registration, surfaces: { surfaceExchanges: store } });
    const result = await wrapped.handler(contextFor({}), forward ? { emitSurface: async emission => {
      assert.equal(store.size(), 1, "forwarding happens while the exchange is still open");
      emissions.push(emission);
    } } : undefined);
    assert.deepEqual(result, { status: "received", params: { decision: "confirm" } });
    assert.equal(emissions.length, forward ? 1 : 0);
    assert.equal(store.size(), 0);
  });
}

test("withConfirmingSurface leaves a handler that draws no card unchanged", async () => {
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = registrationFor({ handler: async ctx => ({ input: ctx.input, principal: ctx.principal.id }) });
  assert.deepEqual(await withConfirmingSurface({ registration, surfaces: { surfaceExchanges: store } }).handler(contextFor({ input: { unchanged: 7 } })),
    { input: { unchanged: 7 }, principal: "fixture-owner" });
  assert.equal(store.size(), 0);
});

test("the callback server fixture preserves missing-principal and allowlist denials over HTTP", async t => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = createToolExecutor({ registry: createToolRegistry({}) });
  const server = await startMcpUiToolCallsServer({ t, deps: { surfaceExchanges, toolExecutor, scheduler: nodeIntervalScheduler } });
  const body = { toolName: "fixture_forbidden_tool", params: {} };
  const missing = await server.post({ body });
  assert.deepEqual(missing, { status: 401, body: { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" }, closeListenersAfterReply: 0 });
  const denied = await server.post({ body, principalId: "fixture-owner" });
  assert.deepEqual(denied, { status: 403, body: { error: "'fixture_forbidden_tool' is not an MCP-UI-redeemable tool", code: "TOOL_NOT_ALLOWLISTED" }, closeListenersAfterReply: 0 });
  assert.equal(surfaceExchanges.size(), 0);
});
