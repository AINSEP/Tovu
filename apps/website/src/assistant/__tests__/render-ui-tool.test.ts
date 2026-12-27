import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_DISPLAY_ONLY_PROPERTY, A2UI_RENDER_RECEIPT_ACTION, A2UI_RENDER_RECEIPT_PROPERTY } from "@jini-ai/protocol/a2ui";
import type { SurfaceEmission, SurfaceEmitter } from "@jini-ai/core";
import type { ToolRegistration } from "@jini-ai/core";

import { RENDER_UI_TOOL_ID, buildRenderUiRegistrations, renderUiAgentToolCatalog } from "../render-ui-tool.js";
import { createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file The bug this pins: `assistant_render_ui` used to return `{rendered: true}` the instant its
 * outbound message was well-formed, regardless of whether the browser's A2UI interpreter actually
 * accepted the surface. A real refusal (a required prop missing, an unrecognized component type)
 * was only ever shown locally in `A2uiSurfaceCard`'s own UI — the tool call, and therefore the
 * model, had no way to learn its render had been refused, so it told the human a chart existed
 * that had never actually drawn. `A2uiSurfaceCard.tsx` now relays a refusal back through the same
 * `onAgentAction` pipe a button click already uses (Jini side); this file proves the Tovu-side half
 * of the fix: the tool call actually waits for that relay before declaring success.
 */

/** `rejectionGraceMs` defaults to a tiny value — real production sizing
 * (`RENDER_REJECTION_GRACE_MS`) is a UX tradeoff, not something this suite needs to wait out on
 * every run; only a test that specifically wants to observe grace-period timing should override it. */
function buildHandler(surfaceExchanges: SurfaceExchangeStore, rejectionGraceMs = 10) {
  const registrations: ToolRegistration[] = buildRenderUiRegistrations(
    { surfaces: { surfaceExchanges } },
    { rejectionGraceMs },
  );
  const registration = registrations.find((r) => r.descriptor.id === RENDER_UI_TOOL_ID);
  assert.ok(registration, "the render-ui tool must be wired");
  return registration.handler;
}

// This file had NO registration test at all while the tool was gated, which is part of why its
// private `renderUiToolsEnabled()` copy of the gate stayed invisible: nothing here ever exercised
// the builder's own gating branch, so nothing had to change when the gate was found and removed.
// Asserting registration under a hostile environment is what closes that hole.
test("registers unconditionally — no environment can switch this tool off", () => {
  const previous = process.env["TOVU_ENABLE_DEMO_TOOLS"];
  delete process.env["TOVU_ENABLE_DEMO_TOOLS"];
  try {
    const registrations = buildRenderUiRegistrations({ surfaces: { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) } });
    assert.ok(
      registrations.some((r) => r.descriptor.id === RENDER_UI_TOOL_ID),
      "the tool must register even with TOVU_ENABLE_DEMO_TOOLS absent",
    );
  } finally {
    if (previous !== undefined) process.env["TOVU_ENABLE_DEMO_TOOLS"] = previous;
  }
});

interface CallOptions {
  input?: unknown;
  emitSurface?: SurfaceEmitter;
}

function call(handler: ReturnType<typeof buildHandler>, options: CallOptions = {}) {
  return handler({
    executionId: "exec-1",
    principal: { id: "principal-1" },
    run: { id: "run-1" },
    input: options.input ?? { components: [{ id: "root", component: "Text", text: "hi" }] },
    signal: new AbortController().signal,
  } as Parameters<typeof handler>[0], {
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  });
}

/** Pulls the surfaceId the tool minted (== the exchange id it opened) out of its own createSurface send. */
function surfaceIdFromEmitted(emitted: unknown[]): string {
  const createMsg = emitted.find(
    (e): e is { payload: { message: { createSurface?: { surfaceId: string } } } } =>
      typeof (e as { payload?: { message?: { createSurface?: unknown } } }).payload?.message?.createSurface === "object",
  );
  assert.ok(createMsg, "the tool must send a createSurface message carrying its own surfaceId");
  return createMsg.payload.message.createSurface!.surfaceId;
}

// Demo V3 2026-10-05: on Studio → Playground the chart was drawn on the canvas, but this note said
// "visible in the chat" and the model repeated it. Where it lands is the screen block's call.
const RENDERED_NOTE =
  "The surface is now visible to the administrator: on this screen's canvas or in the chat, as the Current admin screen block's 'Where drawings appear' line says (in the chat when there is no such line). Briefly describe what it shows and say where it is.";

// What the model is told when the chat was sent the surface but no renderer receipt or refusal came back in time
// (Jini agentic render-surface). It is a fact about the channel, so it says nothing about the user seeing it.
const UNCONFIRMED_NOTE = "The visual was sent to the chat. Do not send it again. Nothing confirms it was drawn, so do not state that the user can see it.";
const REJECTED_NOTE =
  "The browser refused to render this — it was NOT drawn and is not visible anywhere. Fix the reported prop and try again; do not tell the user it rendered.";

/** A renderer's own answer for one render: the receipt or surface-scoped refusal rides the render-receipt channel.
 * The a2ui channel belongs to surfaces that ask a person something, so a click on it never settles a render. */
function deliverRenderAnswer(surfaceExchanges: SurfaceExchangeStore, { surfaceId, message }: { surfaceId: string; message: unknown }) {
  return surfaceExchanges.deliver(
    { exchangeId: surfaceId, principalId: "principal-1", params: { message } },
    { channel: A2UI_RENDER_RECEIPT_ACTION },
  );
}

function drawnReceipt({ surfaceId }: { surfaceId: string }) {
  return {
    version: "v1.0",
    action: { surfaceId, name: A2UI_RENDER_RECEIPT_ACTION, sourceComponentId: "root", timestamp: "2026-09-30T00:00:00.000Z", context: { renderStatus: "drawn" } },
  };
}

test("the tool description says a drawing may land on the screen's canvas, not only in the chat", () => {
  const entry = renderUiAgentToolCatalog.find((tool) => tool.name === RENDER_UI_TOOL_ID)!;
  assert.match(entry.description, /Renders an arbitrary A2UI surface in the admin UI: inline in the chat, or on the open screen's canvas when it has one \(the Current admin screen block's 'Where drawings appear' line says which\)\./);
  assert.doesNotMatch(entry.description, /inline in the chat, built/);
});

test("with no receipt and no refusal the call says it was sent but unconfirmed, never that it was drawn", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const components = [{ id: "root", component: "Text", text: "requested text" }];

  const result = await call(handler, { input: { components }, emitSurface: async (surface) => void emitted.push(surface) });

  assert.deepEqual(result, { delivered: true, renderStatus: "unconfirmed", note: UNCONFIRMED_NOTE });
  const surfaceId = surfaceIdFromEmitted(emitted);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0]!.channel, "a2ui");
  assert.equal(emitted[1]!.channel, "a2ui");
  const created = emitted[0]!.payload as { message: { version: string; createSurface: { surfaceId: string; catalogId: string; dataModel: unknown; surfaceProperties?: unknown } } };
  assert.equal(created.message.version, "v1.0");
  // A chart asks nothing: the chat must not read it as "Waiting for your answer above" while this
  // call waits out its refusal grace period (demo V3, 2026-10-05).
  // It also asks the renderer for a receipt, so a drawn surface can be told apart from one nobody confirmed.
  assert.deepEqual(created.message.createSurface.surfaceProperties, { [A2UI_DISPLAY_ONLY_PROPERTY]: true, [A2UI_RENDER_RECEIPT_PROPERTY]: true });
  assert.equal(created.message.createSurface.surfaceId, surfaceId);
  assert.ok(created.message.createSurface.catalogId);
  assert.deepEqual(created.message.createSurface.dataModel, {});
  assert.deepEqual(emitted[1]!.payload, { message: { version: "v1.0", updateComponents: { surfaceId, components } } });
});

test("a button action during the grace period is neither a renderer refusal nor a receipt", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges, 50);
  const emitted: unknown[] = [];
  let clickDelivery: unknown;
  const pending = call(handler, { input: { components: [
    { id: "root", component: "Button", child: "label", action: { event: { name: "clicked", context: {} } } },
    { id: "label", component: "Text", text: "Continue" },
  ] }, emitSurface: async (surface) => {
    emitted.push(surface);
    if (emitted.length === 2) {
      const surfaceId = surfaceIdFromEmitted(emitted);
      clickDelivery = surfaceExchanges.deliver({ exchangeId: surfaceId, principalId: "principal-1", params: { message: { version: "v1.0", action: { surfaceId, name: "clicked", sourceComponentId: "root", timestamp: "2026-09-30T00:00:00.000Z", context: {} } } } }, { channel: "a2ui" });
    }
  } });

  // A click belongs to a surface that asks a person something; this one draws and asks nothing, so the
  // render exchange refuses it rather than reading it as a refusal or as a receipt.
  assert.deepEqual(await pending, { delivered: true, renderStatus: "unconfirmed", note: UNCONFIRMED_NOTE });
  assert.deepEqual(clickDelivery, { ok: false, reason: "binding-mismatch" });
  assert.equal(surfaceExchanges.size(), 0);
});

test("returns rendered: false with the real reason when the browser relays a catalog-validation refusal — not a silent false success", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const emitted: unknown[] = [];

  const pending = call(handler, { emitSurface: async (surface) => void emitted.push(surface) });

  // Let the tool's createSurface + updateComponents sends land, the same way the demo-choices test
  // waits for its own surface to be emitted before answering it.
  await new Promise((resolve) => setImmediate(resolve));
  const surfaceId = surfaceIdFromEmitted(emitted);

  // Exactly the shape `A2uiSurfaceCard.tsx`'s relayed refusal takes (an `ErrorMessage`, delivered
  // through the same route a button click's `ActionMessage` would use) — not a fabricated shortcut.
  // A surface-scoped refusal lands on the render-receipt channel (older renderers post it on the a2ui channel and
  // Jini's route retries it there), not on the channel of surfaces that wait for a person's answer.
  const delivered = deliverRenderAnswer(surfaceExchanges, { surfaceId, message: {
      version: "v1.0",
      error: {
        code: "VALIDATION_FAILED",
        surfaceId,
        path: "/components/0/categoryKey",
        message: 'Component "root" (recharts.bar-chart) failed catalog validation: categoryKey: Required',
      },
    } });
  assert.deepEqual(delivered, { ok: true });

  assert.deepEqual(await pending, {
    rendered: false,
    renderStatus: "failed",
    reason: "rejected-by-renderer",
    detail: 'Component "root" (recharts.bar-chart) failed catalog validation: categoryKey: Required',
    code: "VALIDATION_FAILED",
    note: REJECTED_NOTE,
  });
});

test("with the production grace period, a drawn receipt settles the call at once as rendered", async () => {
  // No `rejectionGraceMs` option: the real 4 s grace applies, but the renderer's receipt ends the wait as soon as it arrives.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = buildRenderUiRegistrations({ surfaces: { surfaceExchanges } }).find((r) => r.descriptor.id === RENDER_UI_TOOL_ID);
  assert.ok(registration);
  const emitted: unknown[] = [];
  const started = Date.now();
  const pending = call(registration.handler, { emitSurface: async (surface) => void emitted.push(surface) });
  await new Promise((resolve) => setImmediate(resolve));
  const surfaceId = surfaceIdFromEmitted(emitted);
  assert.deepEqual(deliverRenderAnswer(surfaceExchanges, { surfaceId, message: drawnReceipt({ surfaceId }) }), { ok: true });
  assert.deepEqual(await pending, { rendered: true, renderStatus: "drawn", note: RENDERED_NOTE });
  assert.ok(Date.now() - started < 3_000, "the call did not wait out the full grace period");
});

test("falls back to a generic detail string when the relayed refusal carries no string error.message", async () => {
  // `rejectionMessageOf`'s fallback branch — a relayed refusal is still trusted as a refusal even
  // if its `message` field is missing or not a string, rather than silently reporting success.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const handler = buildHandler(surfaceExchanges);
  const emitted: unknown[] = [];

  const pending = call(handler, { emitSurface: async (surface) => void emitted.push(surface) });

  await new Promise((resolve) => setImmediate(resolve));
  const surfaceId = surfaceIdFromEmitted(emitted);

  const delivered = deliverRenderAnswer(surfaceExchanges, { surfaceId, message: {
      version: "v1.0",
      error: { code: "VALIDATION_FAILED", surfaceId },
    } });
  assert.deepEqual(delivered, { ok: true });

  assert.deepEqual(await pending, {
    rendered: false,
    renderStatus: "failed",
    reason: "rejected-by-renderer",
    detail: "The browser rejected this surface.",
    code: "VALIDATION_FAILED",
    note: REJECTED_NOTE,
  });
});

test("without a live surface channel nothing is opened and the call says why", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const result = await call(buildHandler(surfaceExchanges));
  assert.deepEqual(result, { rendered: false, renderStatus: "failed", reason: "no-surface-channel", note: "No live surface channel on this execution." });
  assert.equal(surfaceExchanges.size(), 0);
});

test("a component list the A2UI schema refuses is reported as schema-rejected, not drawn", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const emitted: SurfaceEmission[] = [];
  const result = await call(buildHandler(surfaceExchanges), { input: { components: [{ component: 42 }] }, emitSurface: async (surface) => void emitted.push(surface) }) as { rendered: boolean; reason: string; detail: unknown };
  assert.equal(result.rendered, false);
  assert.equal(result.reason, "schema-rejected");
  assert.equal(typeof result.detail, "string");
  assert.equal(emitted.length, 1, "only the surface creation was emitted");
  assert.equal(surfaceExchanges.size(), 0, "the exchange is closed");
});

test("an input without components is treated as an empty list, which the A2UI schema refuses", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const emitted: SurfaceEmission[] = [];
  const result = await call(buildHandler(surfaceExchanges), { input: {}, emitSurface: async (surface) => void emitted.push(surface) });
  assert.deepEqual(result, { rendered: false, renderStatus: "failed", reason: "schema-rejected",
    detail: "updateComponents: Array must contain at least 1 element(s) at /updateComponents/components" });
  assert.equal(emitted.length, 1, "only the surface creation was emitted");
});
