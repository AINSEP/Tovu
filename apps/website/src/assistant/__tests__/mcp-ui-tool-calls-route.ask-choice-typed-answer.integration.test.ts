import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import express from "express";

import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { ASK_CHOICE_TOOL_ID, buildAskChoiceRegistrations } from "../ask-choice-tool.js";
import {
  SURFACE_EXCHANGE_ID_PARAM,
  SURFACE_TYPED_ANSWER_PARAM,
  createSurfaceExchangeStore,
  type SurfaceExchangeStore,
} from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Composer answers must resolve a parked ask-choice exchange through SURFACE_TYPED_ANSWER_PARAM
 * instead of leaving the call blocked until its idle deadline.
 *
 * ## Why a typed answer is safe here, where a model-invented one is not
 *
 * `ask-choice-tool.ts`'s own header documents at length why the no-emit-seam fallback needs a
 * single-use, principal-bound ticket: that path returns immediately and must reject a later
 * model-invented choice. See the tool's header for the fallback security boundary.
 *
 * The typed-answer path does not reopen that hole, for a structural reason rather than a policy one:
 * it is reachable ONLY through `SurfaceExchangeStore.deliver`, which is called from
 * `mcp-ui-tool-calls-route.ts` — an authenticated admin HTTP route keyed on a server-verified
 * {@link RUN_PRINCIPAL_HEADER}. A spawned agent has no way to reach it: its own tool calls go
 * through `ToolExecutor`, never through this route. The model cannot type into the composer, and the
 * held-open call is parked inside `receive()` the whole time, so it never even gets a turn in which
 * to try.
 *
 * ## The one thing the typed answer must never become
 *
 * A chosen option. `describeAskChoiceAnswer` reports `choice`/`selections` — the option VALUES the
 * model itself supplied — and a model reading `{"choice": "take15-cut-v3 should be the video"}` would
 * be told the administrator picked an option that was never offered. The second test below is what
 * pins that: prose comes back under its own `freeText` field, with both option fields absent, so the
 * model must read it as words rather than as a selection.
 */

const PRINCIPAL = "principal-admin-1";

/** Builds the real tool surface — one registry, one production-shaped executor (no `delegate`, no
 *  mocks) over the real `assistant_ask_choice` handler. Mirrors
 *  `mcp-ui-tool-calls-route.ask-choice.integration.test.ts`'s own helper exactly. */
function buildRealAskChoiceToolExecutor(surfaceExchanges: SurfaceExchangeStore) {
  const registry = createToolRegistry({});
  for (const registration of buildAskChoiceRegistrations({ _routeDeps: undefined, surfaces: { surfaceExchanges } })) {
    registry.register(registration);
  }
  return createToolExecutor({ registry });
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe would. */
function exchangeIdFromEmission(emission: SurfaceEmission): string {
  const resource = (emission.payload as { resource?: { resource?: { text?: string } } }).resource;
  assert.ok(resource, "the emitted surface must contain a resource");
  assert.ok(resource.resource, "the emitted resource must contain its body");
  const html = resource.resource.text;
  assert.ok(typeof html === "string", "the emitted resource must contain HTML text");
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the administrator's answer has nothing to name");
  return match[1]!;
}

/** Calls `assistant_ask_choice` through the REAL executor with the `emitSurface` seam
 *  `delegated-tool-bridge.ts` always supplies, and returns once the call has parked. */
async function openRealDialog(
  toolExecutor: ReturnType<typeof buildRealAskChoiceToolExecutor>,
): Promise<{ pending: ReturnType<typeof toolExecutor.execute>; exchangeId: string }> {
  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: ASK_CHOICE_TOOL_ID, input: {
      title: "Which video should §03 show?",
      singleSelect: {
        label: "Pick a clip",
        options: [
          { value: "take12", label: "take12" },
          { value: "take14", label: "take14" },
        ],
      },
    } }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1, "the form must be emitted before the call parks");
  return { pending, exchangeId: exchangeIdFromEmission(emitted[0]!) };
}

/** Stands up the real daemon-side route over a shared store and returns its base URL. */
async function startRoute(
  t: TestContext,
  toolExecutor: ReturnType<typeof buildRealAskChoiceToolExecutor>,
  surfaceExchanges: SurfaceExchangeStore,
): Promise<string> {
  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  return startTestServer(app, t);
}

test("a typed chat message resolves a parked assistant_ask_choice instead of leaving it to time out", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending, exchangeId } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: {
        [SURFACE_EXCHANGE_ID_PARAM]: exchangeId,
        [SURFACE_TYPED_ANSWER_PARAM]: "take15-cut-v3 should be the video",
      },
    }),
  });

  const body = (await res.json()) as { delivered?: boolean; error?: string; code?: string };
  assert.equal(res.status, 202, `the typed answer must be delivered, not refused: ${JSON.stringify(body)}`);
  assert.equal(body.delivered, true);

  const executed = await pending;
  assert.equal(executed.status, "completed", `the parked call must resolve, not hang: ${JSON.stringify(executed)}`);
});

test("a typed answer is reported as the administrator's words, never as one of the options the model offered", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending, exchangeId } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: {
        [SURFACE_EXCHANGE_ID_PARAM]: exchangeId,
        [SURFACE_TYPED_ANSWER_PARAM]: "take15-cut-v3 should be the video",
      },
    }),
  });

  const executed = await pending;
  const output = executed.output as Record<string, unknown>;
  assert.equal(output["submitted"], true);
  assert.equal(output["freeText"], "take15-cut-v3 should be the video");
  assert.equal(
    output["choice"],
    undefined,
    "prose must never be reported as a chosen option — the model would act on a selection it never offered",
  );
  assert.equal(output["selections"], undefined, "prose must never be reported as a multi-select answer");
  assert.equal(
    output["note"],
    "The administrator answered in their own words instead of picking one of the options. Treat 'freeText' as " +
      "what they said, not as a selection: none of the options you offered was chosen. Say what you understood " +
      "before acting on it, and ask again if it is ambiguous.",
  );
});

test("a typed answer that is not a string is refused rather than delivered as an answer", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending, exchangeId } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  // Delivered through the real route, so this is the shape a malformed client genuinely produces —
  // not a hand-built call into the handler. A non-string must fall through to the ordinary
  // form-answer branch (no `choice`, no `selections`), never become `freeText: "[object Object]"`.
  await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, [SURFACE_TYPED_ANSWER_PARAM]: { not: "a string" } },
    }),
  });

  const executed = await pending;
  const output = executed.output as Record<string, unknown>;
  assert.equal(output["freeText"], undefined, "a non-string typed answer must not be reported as the human's words");
  assert.equal(executed.status, "completed");
  assert.equal(output["submitted"], false, "malformed typing must not tell the model an answer was submitted");
  for (const field of ["choice", "selections", "freeText"]) assert.equal(Object.hasOwn(output, field), false);
});

test("an empty typed answer is not treated as an answer at all", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending, exchangeId } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, [SURFACE_TYPED_ANSWER_PARAM]: "   " },
    }),
  });

  const executed = await pending;
  const output = executed.output as Record<string, unknown>;
  assert.equal(output["freeText"], undefined, "whitespace is not an answer — the model must not be told one arrived");
  assert.equal(executed.status, "completed");
  assert.equal(output["submitted"], false, "whitespace must not tell the model an answer was submitted");
  for (const field of ["choice", "selections", "freeText"]) assert.equal(Object.hasOwn(output, field), false);
});

// Exercise the same delivery used by the route without requiring a listening socket, so malformed
// input cannot be reported as submitted even in environments that prohibit loopback servers.
for (const [label, typedAnswer] of [["non-string", { not: "a string" }], ["whitespace", "   "]] as const) {
  test(`a parked ask-choice rejects a ${label} typed answer without inventing a submission`, async () => {
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
    const { pending, exchangeId } = await openRealDialog(toolExecutor);
    assert.deepEqual(surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL, params: { [SURFACE_TYPED_ANSWER_PARAM]: typedAnswer } }, { toolId: ASK_CHOICE_TOOL_ID }), { ok: true });
    const executed = await pending;
    assert.equal(executed.status, "completed");
    const output = executed.output as Record<string, unknown>;
    assert.equal(output.submitted, false);
    for (const field of ["choice", "selections", "freeText"]) assert.equal(Object.hasOwn(output, field), false);
    assert.equal(surfaceExchanges.size(), 0);
  });
}

/**
 * The composer cannot name an exchange. A human typing an answer has never seen an exchange id, and
 * the only place one appears client-side is inside the surface's own HTML — which is model-influenced
 * and rendered in a sandbox, so scraping it there and posting it back would be a correlation the
 * model writes both ends of. The route resolves it from the store instead.
 */
test("a typed answer that names no exchange still reaches the one question outstanding for that human", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: { [SURFACE_TYPED_ANSWER_PARAM]: "take15-cut-v3 should be the video" },
    }),
  });

  const body = (await res.json()) as { delivered?: boolean; error?: string; code?: string };
  assert.equal(res.status, 202, `the typed answer must be routed to the open question: ${JSON.stringify(body)}`);
  assert.equal(body.delivered, true);

  const executed = await pending;
  assert.equal((executed.output as Record<string, unknown>)["freeText"], "take15-cut-v3 should be the video");
});

test("a typed answer with nothing outstanding is refused, not executed as a fresh tool call", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: { [SURFACE_TYPED_ANSWER_PARAM]: "take15-cut-v3 should be the video" },
    }),
  });

  // Must NOT fall through to Shape 2, which would run `assistant_ask_choice` as a brand-new call and
  // put a second, unasked-for form on the human's screen.
  const body = (await res.json()) as { error?: string; code?: string };
  assert.equal(res.status, 409, `expected a refusal, got ${res.status}: ${JSON.stringify(body)}`);
  assert.equal(body.code, "SURFACE_NOT_PENDING");
  assert.equal(body.error, "that dialog is no longer waiting for an answer");
});

test("a typed answer never reaches another human's open question", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealAskChoiceToolExecutor(surfaceExchanges);
  const { pending } = await openRealDialog(toolExecutor);
  const baseUrl = await startRoute(t, toolExecutor, surfaceExchanges);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: "principal-someone-else" },
    body: JSON.stringify({
      toolName: ASK_CHOICE_TOOL_ID,
      params: { [SURFACE_TYPED_ANSWER_PARAM]: "deploy it" },
    }),
  });

  assert.equal(res.status, 409);
  const rightfulAnswer = "keep take14; do not deploy";
  const rightful = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({ toolName: ASK_CHOICE_TOOL_ID, params: { [SURFACE_TYPED_ANSWER_PARAM]: rightfulAnswer } }),
  });
  assert.equal(rightful.status, 202, "the rightful principal's question must still be waiting");
  const executed = await pending;
  assert.equal(executed.status, "completed");
  assert.equal((executed.output as Record<string, unknown>)["submitted"], true);
  assert.equal((executed.output as Record<string, unknown>)["freeText"], rightfulAnswer);
  assert.equal(surfaceExchanges.size(), 0, "the answered exchange must be cleaned up");
});
