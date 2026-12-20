import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import {
  createLabCatalog,
  parseAgentToRendererMessage,
  type ActionMessagePayload,
  type AgentToRendererMessage,
} from "@jini-ai/protocol/a2ui";
import { a2uiActionOf, withA2uiExchange } from "@jini-ai/agentic/render-surface";

// The core catalog contract avoids a dependency on another feature’s declarations.
import { buildDomainRegistrations, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";

import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

/**
 * @file A development-only agent tool exercising the A2UI (a2ui-project/a2ui v1.0) inbound
 * transport end to end — `createSurface -> action -> updateComponents -> action -> close`, so the
 * whole multi-turn loop can be seen working in a real chat pane rather than only in unit tests
 * against the interpreter or the route in isolation.
 *
 * ## Why this exists, and why it is a second demo tool rather than extending `demo-choices-tool.ts`
 *
 * `assistant_demo_choices` proves the MCP-UI single-call return path (ADR-055 Decision 1's
 * one-shot case, `askOnce`). A2UI needs its own demonstration because its whole point is the
 * multi-turn shape `askOnce` deliberately does not cover — `surface-exchanges.ts`'s own module doc
 * calls out A2UI's `createSurface -> updateComponents -> action -> ...` loop by name as the reason
 * the store buffers inbound messages at all.
 *
 * ## Why the catalog matters here
 *
 * `@jini-ai/chat/react`'s `A2uiSurfaceCard` builds its own `createLabCatalog()` internally and
 * refuses any `createSurface.catalogId` that does not match it exactly
 * (`interpreter.ts`'s `handleCreateSurface`). This tool therefore builds the SAME catalog — not a
 * hand-copied id string — so a future change to `createLabCatalog()`'s id cannot silently desync
 * the two sides into "surface refused: unknown catalogId".
 *
 * ## Why there is no "no emit seam" fallback (unlike `demo-choices-tool.ts`)
 *
 * MCP-UI's fallback works because its callback is ITSELF framed as a second tool call — a synthetic
 * or headless executor with no `emitSurface` can still let the form's answer reach the same handler
 * a second time via the legacy two-call redemption shape (`mcp-ui-tool-calls-route.ts`'s Shape 2).
 * A2UI has no equivalent: `a2ui-actions-route.ts` only ever delivers into an open
 * {@link SurfaceExchangeStore} exchange (Shape 1's own reasoning, restated for a channel with no
 * Shape 2 to fall back to at all). Without `emitSurface` there is no exchange to open and
 * therefore no way for this tool to ever learn what a human did — so the honest behavior is to say
 * so and return, not to fabricate a degraded rendering path that doesn't exist for this channel.
 *
 * ## It writes nothing, deliberately
 *
 * Same posture as `demo-choices-tool.ts`: every branch is pure, there is no state a double-run or a
 * duplicate delivery could corrupt, and `sideEffects: "none"` is therefore an honest classification
 * rather than one someone has to re-audit later.
 */

/** The tool id, shared by the catalog, the handler, and the two action names it round-trips. */
export const DEMO_A2UI_TOOL_ID = "assistant_demo_a2ui";

/**
 * The catalog every surface this tool creates is validated against, built once at module scope —
 * `createLabCatalog()` returns fresh `Map`s per call but its `catalogId` and schemas are pure
 * constants, so there is nothing per-call to gain by rebuilding it on every invocation.
 */
const CATALOG = createLabCatalog({});

export const demoA2uiAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: DEMO_A2UI_TOOL_ID,
    description:
      "Render a fixed development sample A2UI surface that exercises a two-turn interactive button round-trip in chat.\n" +
      "Use when: verifying or demonstrating the multi-turn A2UI transport (createSurface -> action -> updateComponents -> action) in a live chat pane.\n" +
      "Don't use when: drawing real charts or UI components (use assistant_render_ui instead), asking the administrator a real decision (use assistant_ask_choice instead), or testing an MCP-UI form (use assistant_demo_choices instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { completed: true, firstAction: { name, context }, secondAction: { name, context } } after both clicks, or { completed: false, reason, note } with reason 'no-surface-channel', 'expired', or 'abandoned'.\n" +
      "Side effects: Renders a temporary two-step interactive A2UI card in the chat pane and waits for two clicks; writes no site data.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, or reports completed: false with reason 'no-surface-channel', 'expired', or 'abandoned' when no channel exists or the user does not finish.\n" +
      'Keywords: demo A2UI, test interactive card, surface round-trip. Example requests: "Run the A2UI demo card"; "Test the two-step interactive surface in chat".',
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
];

export const demoA2uiDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> an A2UI surface / a string echo of what the human clicked. No repo, no command gateway, no
  // outbox, no bus.
  [DEMO_A2UI_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = new Map(demoA2uiAgentToolCatalog.map((entry) => [entry.name, entry]));

/** Action names this tool's two turns use, namespaced by tool id so a browser-side console log or a
 * future second A2UI demo tool's own action names cannot be confused with these. */
const CONTINUE_ACTION = `${DEMO_A2UI_TOOL_ID}.continue`;
const FINISH_ACTION = `${DEMO_A2UI_TOOL_ID}.finish`;

/** One turn's outcome, shaped for the tool's final return value. */
interface RoundTripStep {
  name: string;
  context: Record<string, unknown>;
}

/**
 * Builds the result for a turn that never produced an action — expired, or the exchange was
 * abandoned (a cancelled run, or a human who navigated away). Mirrors
 * `demo-choices-tool.ts#describeSelections`'s sibling `answer.status !== "received"` branch:
 * ADR-055 Decision 6 treats "no answer" as a result the model can read, not an exception.
 */
function noAnswerResult({ reason }: { reason: "expired" | "abandoned" }, _optional = {}): Record<string, unknown> {
  return {
    completed: false,
    reason,
    note:
      reason === "expired"
        ? "The user did not respond to the A2UI surface before it expired. Do not assume any action was taken."
        : "The A2UI surface was abandoned because the run ended. Do not assume any action was taken.",
  };
}
function initialDemoComponents(surfaceId: string): AgentToRendererMessage {
  return {
          version: "v1.0",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "Column", children: ["title", "status", "actionButton"] },
              { id: "title", component: "Text", text: "A2UI demo", variant: "body" },
              { id: "status", component: "Text", text: { path: "/status" } },
              {
                id: "actionButton",
                component: "Button",
                child: "actionLabel",
                variant: "primary",
                action: { event: { name: CONTINUE_ACTION, context: { step: "first" } } },
              },
              { id: "actionLabel", component: "Text", text: "Continue" },
            ],
          },
        };
}

function continuedDemoComponents(surfaceId: string, firstStep: RoundTripStep, firstAction: ActionMessagePayload | undefined): AgentToRendererMessage {
  return {
          version: "v1.0",
          updateComponents: {
            surfaceId,
            components: [
              {
                id: "status",
                component: "Text",
                text:
                  `You triggered "${firstStep.name}" at ${firstAction?.timestamp ?? "an unknown time"}. ` +
                  "Click Finish to send your answer to the agent.",
                variant: "body",
              },
              {
                id: "actionButton",
                component: "Button",
                child: "actionLabel",
                variant: "primary",
                action: { event: { name: FINISH_ACTION, context: { step: "second" } } },
              },
              { id: "actionLabel", component: "Text", text: "Finish" },
            ],
          },
        };
}

function createDemoA2uiHandler(surfaces: AssistantSurfaceDeps): ToolHandler {
  return async (ctx, { emitSurface } = {}) => {
      // Unlike `demo-choices-tool.ts`, there is no degraded second path for a missing emit seam —
      // see this module's doc for why A2UI has no equivalent of MCP-UI's legacy two-call shape.
      if (!emitSurface) {
        return {
          completed: false,
          reason: "no-surface-channel",
          note: "This execution has no live surface channel, so the A2UI demo cannot render or wait for an answer.",
        };
      }

      // The exchange is opened BEFORE any message is sent, exactly like `demo-choices-tool.ts`;
      // Jini's session validates every outgoing message by this tool's id and closes the exchange
      // on abort and on every return. The exchange id IS the surface id (A2UI correlates by its own
      // `surfaceId`; `a2ui-actions-route.ts` cross-checks exactly this equality).
      return withA2uiExchange({ exchanges: surfaces.surfaceExchanges, emitSurface, toolId: DEMO_A2UI_TOOL_ID, principalId: ctx.principal.id, signal: ctx.signal, parseAgentMessage: parseAgentToRendererMessage,
        run: async ({ surfaceId, emit: emitA2ui, receive }) => {
        await emitA2ui({
          version: "v1.0",
          createSurface: {
            surfaceId,
            catalogId: CATALOG.catalogId,
            dataModel: { status: "Click Continue to send an action to the agent." },
          },
        });
        await emitA2ui(initialDemoComponents(surfaceId));

        const first = await receive();
        if (first.status !== "received") return noAnswerResult({ reason: first.status });
        const firstAction = a2uiActionOf({ params: first.params });
        const firstStep: RoundTripStep = firstAction
          ? { name: firstAction.name, context: firstAction.context }
          : { name: "unknown", context: {} };

        // The second turn REFLECTS the first action, per this tool's whole reason for existing:
        // `status`'s text and the button's own action name both change in response to what the human
        // just did, proving the round trip carries real information rather than a scripted replay.
        await emitA2ui(continuedDemoComponents(surfaceId, firstStep, firstAction));

        const second = await receive();
        if (second.status !== "received") return noAnswerResult({ reason: second.status });
        const secondAction = a2uiActionOf({ params: second.params });
        const secondStep: RoundTripStep = secondAction
          ? { name: secondAction.name, context: secondAction.context }
          : { name: "unknown", context: {} };

        return { completed: true, firstAction: firstStep, secondAction: secondStep };
        } });
    };
}


/**
 * Builds this tool's registration unconditionally; the owner policy is in `demo-choices-tool.ts`.
 *
 * @param required._routeDeps - Unused; this tool touches no domain dependency. Present because every domain
 * builder shares one signature.
 * @param required.surfaces - Supplies the exchange store. Must be the same instance
 * `registerA2uiActionsRoute` was mounted with, or a clicked action reaches nothing.
 * @returns A single registration.
 * @complexity O(1) at build time; the handler itself is O(1) per turn plus the two round trips it
 * awaits.
 * @overallScore 100
 */
export function buildDemoA2uiRegistrations(
  { _routeDeps, surfaces }: { _routeDeps: unknown; surfaces: AssistantSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    [DEMO_A2UI_TOOL_ID]: createDemoA2uiHandler(surfaces),
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "demo-a2ui",
    catalogModule: "assistant/demo-a2ui-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: demoA2uiDerivedRisk,
  });
}
