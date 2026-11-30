import assert from "node:assert/strict";
import test from "node:test";

import type { SurfaceEmission, SurfaceEmitter } from "@jini-ai/core";
import type { ToolRegistration } from "@jini-ai/core";

import { validatedA2uiMessage } from "@jini-ai/agentic/render-surface";
import { parseAgentToRendererMessage } from "@jini-ai/protocol/a2ui";
import { DEMO_A2UI_TOOL_ID, buildDemoA2uiRegistrations } from "../demo-a2ui-tool.js";
import { createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file The A2UI multi-turn inbound transport, end to end through a real tool handler.
 *
 * `demo-choices-tool.test.ts` proves the one-shot `askOnce` path; this proves the shape A2UI exists
 * for — a call that stays open across TWO round trips, each one reflecting what the human just did
 * back into the next surface it sends, with the human's actions becoming the call's ordinary result.
 */

function buildHandler(surfaceExchanges: SurfaceExchangeStore) {
  const registrations: ToolRegistration[] = buildDemoA2uiRegistrations({ _routeDeps: undefined, surfaces: { surfaceExchanges } });
  const registration = registrations.find((r) => r.descriptor.id === DEMO_A2UI_TOOL_ID);
  assert.ok(registration, "the tool must be wired");
  return registration.handler;
}

interface CallOptions {
  emitSurface?: SurfaceEmitter;
  signal?: AbortSignal;
}

function call(handler: ReturnType<typeof buildHandler>, options: CallOptions = {}) {
  return handler({
    executionId: "exec-1",
    principal: { id: "principal-1" },
    run: { id: "run-1" },
    input: {},
    signal: options.signal ?? new AbortController().signal,
  } as Parameters<typeof handler>[0], {
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  });
}

function surfaceIdOf(emission: SurfaceEmission): string {
  const message = (emission.payload as { message: Record<string, unknown> }).message;
  const createSurface = message["createSurface"] as { surfaceId: string } | undefined;
  const updateComponents = message["updateComponents"] as { surfaceId: string } | undefined;
  const id = createSurface?.surfaceId ?? updateComponents?.surfaceId;
  assert.ok(id, "every emitted A2UI message in this tool's flow carries a surfaceId");
  return id;
}

function actionMessage(surfaceId: string, name: string, timestamp = new Date().toISOString()) {
  return {
    version: "v1.0" as const,
    action: { name, surfaceId, sourceComponentId: "actionButton", timestamp, context: {} },
  };
}

test("the call stays open across two turns, and both actions become the call's result", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];

  const pending = call(handler, { emitSurface: async (e) => void emitted.push(e) });

  await new Promise((resolve) => setImmediate(resolve));
  // createSurface, then the first updateComponents (the button) — both sent before the call ever
  // starts waiting, matching `askOnce`'s "send before receive" invariant even across two turns.
  assert.equal(emitted.length, 2);
  assert.equal(surfaceExchanges.size(), 1);
  assert.equal(
    await Promise.race([pending, Promise.resolve("still-waiting" as const)]),
    "still-waiting",
    "the agent's call must not return before the first action arrives"
  );

  const surfaceId = surfaceIdOf(emitted[0]!);
  assert.equal(surfaceId, surfaceIdOf(emitted[1]!), "every message in one flow shares one surfaceId");

  const firstDelivered = surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: actionMessage(surfaceId, `${DEMO_A2UI_TOOL_ID}.continue`) } }, { channel: "a2ui" });
  assert.deepEqual(firstDelivered, { ok: true });

  // The reflecting updateComponents arrives before the second receive — the property this whole
  // tool exists to demonstrate.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 3);
  const reflectingMessage = (emitted[2]!.payload as { message: { updateComponents: { components: Array<{ id: string; text?: unknown }> } } }).message;
  const statusComponent = reflectingMessage.updateComponents.components.find((c) => c.id === "status");
  assert.match(String(statusComponent?.text), new RegExp(`${DEMO_A2UI_TOOL_ID}\\.continue`));

  const secondDelivered = surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: actionMessage(surfaceId, `${DEMO_A2UI_TOOL_ID}.finish`) } }, { channel: "a2ui" });
  assert.deepEqual(secondDelivered, { ok: true });

  assert.deepEqual(await pending, {
    completed: true,
    firstAction: { name: `${DEMO_A2UI_TOOL_ID}.continue`, context: {} },
    secondAction: { name: `${DEMO_A2UI_TOOL_ID}.finish`, context: {} },
  });
  assert.equal(surfaceExchanges.size(), 0, "the exchange closes once both turns complete");
});

test("the surface id doubles as the exchange id — a2ui-actions-route.ts needs no separate callback param", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  call(handler, { emitSurface: async (e) => void emitted.push(e) });

  await new Promise((resolve) => setImmediate(resolve));
  const surfaceId = surfaceIdOf(emitted[0]!);

  // Delivering under the surfaceId (not some other id) is what proves the two are the same value —
  // a wrong id would 409/leave the exchange untouched, per surface-exchanges.ts's own contract.
  const delivered = surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: {} } }, { channel: "a2ui" });
  assert.deepEqual(delivered, { ok: true });
});

test("an unanswered surface returns an explicit no-answer result, not a hang or a throw", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 1 });
  const handler = buildHandler(surfaceExchanges);

  const result = (await call(handler, { emitSurface: async () => undefined })) as {
    completed: boolean;
    reason: string;
    note: string;
  };

  assert.equal(result.completed, false);
  assert.equal(result.reason, "expired");
  assert.match(result.note, /did not respond/);
});

test("a cancelled run closes the exchange rather than holding the handler to the deadline", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const controller = new AbortController();

  const pending = call(handler, { emitSurface: async () => undefined, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(surfaceExchanges.size(), 1);

  controller.abort();

  const result = (await pending) as { completed: boolean; reason: string };
  assert.equal(result.reason, "abandoned");
  assert.equal(surfaceExchanges.size(), 0);
});

test("with no emit seam the tool reports it cannot run, and opens no exchange", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);

  const result = (await call(handler)) as { completed: boolean; reason: string };

  assert.equal(surfaceExchanges.size(), 0, "no emit seam means no exchange — open() requires one");
  assert.equal(result.completed, false);
  assert.equal(result.reason, "no-surface-channel");
});

// Unconditional registration policy: see demo-choices-tool.ts.
test("registers unconditionally — no environment can switch this tool off", () => {
  const previous = process.env["TOVU_ENABLE_DEMO_TOOLS"];
  delete process.env["TOVU_ENABLE_DEMO_TOOLS"];
  try {
    const registrations = buildDemoA2uiRegistrations({ _routeDeps: undefined, surfaces: { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) } });
    assert.ok(
      registrations.some((r) => r.descriptor.id === DEMO_A2UI_TOOL_ID),
      "the tool must register even with TOVU_ENABLE_DEMO_TOOLS absent",
    );
  } finally {
    if (previous !== undefined) process.env["TOVU_ENABLE_DEMO_TOOLS"] = previous;
  }
});

/** Drives the flow through its first action and returns what the test needs for the second turn. */
async function throughFirstTurn(surfaceExchanges: SurfaceExchangeStore, signal?: AbortSignal) {
  const handler = buildHandler(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = call(handler, { emitSurface: async (e) => void emitted.push(e), ...(signal ? { signal } : {}) });
  await new Promise((resolve) => setImmediate(resolve));
  const surfaceId = surfaceIdOf(emitted[0]!);
  surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: actionMessage(surfaceId, `${DEMO_A2UI_TOOL_ID}.continue`) } }, { channel: "a2ui" });
  await new Promise((resolve) => setImmediate(resolve));
  return { pending, surfaceId };
}

test("a second turn delivered without an action is reported as an unknown step, not dropped", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { pending, surfaceId } = await throughFirstTurn(surfaceExchanges);
  surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: {} } }, { channel: "a2ui" });
  assert.deepEqual(await pending, {
    completed: true,
    firstAction: { name: `${DEMO_A2UI_TOOL_ID}.continue`, context: {} },
    secondAction: { name: "unknown", context: {} },
  });
});

test("a run cancelled between the two turns returns the no-answer result for the second turn", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const controller = new AbortController();
  const { pending } = await throughFirstTurn(surfaceExchanges, controller.signal);
  controller.abort();
  const result = await pending as { completed: boolean; reason: string };
  assert.equal(result.completed, false);
  assert.notEqual(result.reason, "expired", "an abort is not a timeout");
  assert.equal(surfaceExchanges.size(), 0);
});

test("validatedA2uiMessage (bound to this tool id) returns a valid message as parsed and refuses an invalid one by name", () => {
  const valid = { version: "v1.0", deleteSurface: { surfaceId: "s1" } };
  assert.deepEqual(validatedA2uiMessage({ message: valid, label: DEMO_A2UI_TOOL_ID, parseAgentMessage: parseAgentToRendererMessage }), valid);
  assert.throws(() => validatedA2uiMessage({ message: { version: "v1.0", deleteSurface: {} }, label: DEMO_A2UI_TOOL_ID, parseAgentMessage: parseAgentToRendererMessage }),
    new RegExp(`^Error: ${DEMO_A2UI_TOOL_ID}: refusing to emit a message that fails its own schema: `));
});

test("the initial surface offers Continue with the first-step context and a bound status", { timeout: 5_000 }, async (t) => {
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const controller = new AbortController();
  const emitted: SurfaceEmission[] = [];
  let ready!: () => void;
  const initialSent = new Promise<void>(resolve => { ready = resolve; });
  const pending = call(buildHandler(exchanges), { signal: controller.signal, emitSurface: async emission => {
    emitted.push(emission);
    if (emitted.length === 2) ready();
  } });
  t.after(async () => { controller.abort(); await pending; });
  await initialSent;
  const surfaceId = surfaceIdOf(emitted[0]!);
  assert.equal(exchanges.size(), 1);
  assert.deepEqual((emitted[1]!.payload as { message: unknown }).message, {
    version: "v1.0", updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: ["title", "status", "actionButton"] },
      { id: "title", component: "Text", text: "A2UI demo", variant: "body" },
      { id: "status", component: "Text", text: { path: "/status" } },
      { id: "actionButton", component: "Button", child: "actionLabel", variant: "primary",
        action: { event: { name: "assistant_demo_a2ui.continue", context: { step: "first" } } } },
      { id: "actionLabel", component: "Text", text: "Continue" },
    ] },
  });
  controller.abort();
  assert.deepEqual(await pending, { completed: false, reason: "abandoned",
    note: "The A2UI surface was abandoned because the run ended. Do not assume any action was taken." });
  assert.equal(exchanges.size(), 0);
});

test("the continued surface reflects the action timestamp and preserves both action contexts", { timeout: 5_000 }, async (t) => {
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const controller = new AbortController();
  const emitted: SurfaceEmission[] = [];
  let initial!: () => void, continued!: () => void;
  const firstSent = new Promise<void>(resolve => { initial = resolve; });
  const nextSent = new Promise<void>(resolve => { continued = resolve; });
  const pending = call(buildHandler(exchanges), { signal: controller.signal, emitSurface: async emission => {
    emitted.push(emission);
    if (emitted.length === 2) initial();
    if (emitted.length === 3) continued();
  } });
  t.after(async () => { controller.abort(); await pending; });
  await firstSent;
  const surfaceId = surfaceIdOf(emitted[0]!);
  const first = actionMessage(surfaceId, "assistant_demo_a2ui.continue", "2026-11-01T12:34:56.000Z");
  first.action.context = { selection: "blue", quantity: 3 };
  assert.deepEqual(exchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: first } }, { channel: "a2ui" }), { ok: true });
  await nextSent;
  assert.deepEqual((emitted[2]!.payload as { message: unknown }).message, {
    version: "v1.0", updateComponents: { surfaceId, components: [
      { id: "status", component: "Text", variant: "body", text: 'You triggered "assistant_demo_a2ui.continue" at 2026-11-01T12:34:56.000Z. Click Finish to send your answer to the agent.' },
      { id: "actionButton", component: "Button", child: "actionLabel", variant: "primary",
        action: { event: { name: "assistant_demo_a2ui.finish", context: { step: "second" } } } },
      { id: "actionLabel", component: "Text", text: "Finish" },
    ] },
  });
  const second = actionMessage(surfaceId, "assistant_demo_a2ui.finish", "2026-11-01T12:35:00.000Z");
  second.action.context = { accepted: true };
  assert.deepEqual(exchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: second } }, { channel: "a2ui" }), { ok: true });
  assert.deepEqual(await pending, { completed: true,
    firstAction: { name: "assistant_demo_a2ui.continue", context: { selection: "blue", quantity: 3 } },
    secondAction: { name: "assistant_demo_a2ui.finish", context: { accepted: true } } });
  assert.equal(exchanges.size(), 0);
});

test("a first delivery without an action reflects unknown and still completes the second turn", { timeout: 5_000 }, async (t) => {
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const controller = new AbortController();
  const emitted: SurfaceEmission[] = [];
  let initial!: () => void, continued!: () => void;
  const firstSent = new Promise<void>(resolve => { initial = resolve; });
  const nextSent = new Promise<void>(resolve => { continued = resolve; });
  const pending = call(buildHandler(exchanges), { signal: controller.signal, emitSurface: async emission => {
    emitted.push(emission);
    if (emitted.length === 2) initial();
    if (emitted.length === 3) continued();
  } });
  t.after(async () => { controller.abort(); await pending; });
  await firstSent;
  const surfaceId = surfaceIdOf(emitted[0]!);
  assert.deepEqual(exchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: {} } }, { channel: "a2ui" }), { ok: true });
  await nextSent;
  const message = (emitted[2]!.payload as { message: { updateComponents: { components: Array<{ id: string; text?: unknown }> } } }).message;
  assert.equal(message.updateComponents.components.find(component => component.id === "status")?.text,
    'You triggered "unknown" at an unknown time. Click Finish to send your answer to the agent.');
  assert.deepEqual(exchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: {} } }, { channel: "a2ui" }), { ok: true });
  assert.deepEqual(await pending, { completed: true, firstAction: { name: "unknown", context: {} }, secondAction: { name: "unknown", context: {} } });
  assert.equal(exchanges.size(), 0);
});
