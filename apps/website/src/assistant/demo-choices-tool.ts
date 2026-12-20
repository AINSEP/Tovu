import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import { buildFormSurface } from "@jini-ai/ui/mcp-ui/surfaces";
import type { UIResourceUri } from "@jini-ai/core/contracts/site/protocol-mcp-ui";

// The core catalog contract avoids a dependency on another feature’s declarations.
import { buildDomainRegistrations, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";

import { buildUIToolResult } from "./mcp-ui.js";
import {
  SURFACE_DISMISSED_PARAM,
  SURFACE_EXCHANGE_ID_PARAM,
  askOnce,
  type SurfaceExchange,
  type SurfaceMessage,
} from "@jini-ai/daemon/surface-exchanges";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

/**
 * @file A development-only agent tool that renders a grouped-choice MCP-UI form, so the radio and
 * checklist controls can be exercised through the real chat pane rather than only in unit tests.
 *
 * ## Why this exists as a tool rather than a test page
 *
 * A pure sample form lets grouped-choice controls be exercised without re-rendering a
 * security-sensitive confirmation surface or exposing a confirmation secret.
 *
 * The path it exercises is the real one, end to end and unmodified: the daemon's
 * `splitToolResultSurfaces` withholds the resource from the model, emits it as an `mcp-ui` run
 * event, `assistant-transport.ts` unwraps it, `McpUiSurfaceCard` mounts it, and the human's submit
 * travels back through `/api/admin/v1/mcp-ui/tool-calls`. Nothing about that path is stubbed here.
 *
 * ## Always enabled
 *
 * The owner requires usable in-chat transport demonstrations by default and accepts their
 * prompt-context cost. All four UI demo tools register unconditionally.
 *
 * ## It writes nothing, deliberately
 *
 * Every branch is pure. There is no state to corrupt by clicking Submit twice, and no confirmation
 * token, because there is nothing to confirm — the interesting property here is that the controls
 * READ BACK correctly (a radio as one string, a checklist as an array), not that a gate holds.
 * Keeping it side-effect-free is also what makes `sideEffects: "none"` honest rather than a
 * classification someone has to re-audit later.
 *
 * ## One call, not two (ADR-055 Decision 1)
 *
 * One call emits the surface through emitSurface, parks on the answer, and returns the selections
 * to the agent (ADR-055 Decision 1). Emit must precede parking: result-based surface extraction waits
 * for a completed result, so parking first would prevent the form from ever appearing.
 *
 * The second-call branch is kept as a fallback for an executor that supplies no `emitSurface` (a
 * synthetic or headless execution). Parking there would hang for the full TTL with nothing on screen
 * to answer it, so the fallback returns the surface for callback redemption instead.
 */

/** The tool id, shared by the catalog, the handler, and the surface's own callback target. */
export const DEMO_CHOICES_TOOL_ID = "assistant_demo_choices";

export const demoChoicesAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: DEMO_CHOICES_TOOL_ID,
    description:
      "Render a fixed development sample MCP-UI form with a radio group and multi-select checklist to test chat form round-trips.\n" +
      "Use when: verifying or demonstrating that MCP-UI radio and checklist controls render and submit back through the chat pane.\n" +
      "Don't use when: asking the administrator a real decision or custom question (use assistant_ask_choice instead) or drawing custom UI components (use assistant_render_ui instead).\n" +
      "Arguments: Call with an empty object {} to show the sample form; plan and extras are populated only by the rendered form callback, never by the model.\n" +
      "Returns: { submitted: true, plan, extras, extrasCount, note } after submit, { submitted: false, reason, note } on cancel/expiry/abort, or an MCP-UI resource payload when no live surface emitter is present.\n" +
      "Side effects: Renders a temporary sample form card in the chat pane and waits for submission; writes no site data.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use or the input violates additionalProperties: false schema validation.\n" +
      'Keywords: demo form, test choice UI, sample checklist. Example requests: "Show me the sample choice form demo"; "Test the chat radio buttons and checkboxes".',
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        plan: { type: "string", description: "Set by the rendered form, never by the model." },
        extras: {
          type: "array",
          items: { type: "string" },
          description: "Set by the rendered form, never by the model. The checklist's selected values.",
        },
      },
    },
  },
];

/** This wiring layer's own risk classification — see the kit for why it is independent of the catalog. */
export const demoChoicesDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> buildFormSurface / a string echo. No repo, no command gateway, no outbox, no bus.
  [DEMO_CHOICES_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = new Map(demoChoicesAgentToolCatalog.map((entry) => [entry.name, entry]));

/**
 * Shapes the human's selections into the tool's return value.
 *
 * Shared by both the parked path and the legacy second-call fallback so the agent sees an identical
 * result either way — the return path is what changed, not the answer.
 */
function describeSelections(params: Record<string, unknown>): Record<string, unknown> {
  const plan = typeof params["plan"] === "string" ? params["plan"] : undefined;
  const extras = Array.isArray(params["extras"]) ? (params["extras"] as string[]) : [];
  return {
    submitted: true,
    plan,
    extras,
    // Read back in the Playwright check: proves the array survived the DOM -> params ->
    // JSON-RPC -> HTTP round trip as an array, not as a comma-joined string.
    extrasCount: extras.length,
    // Matches the note on the two branches below: without an explicit instruction the model tends
    // to reply with a bare acknowledgement ("Done.") instead of confirming what was actually picked.
    note: "Tell the user what they picked (the plan and any extras) in plain language.",
  };
}

/** The two {@link SurfaceMessage} statuses that mean "the human never answered" — everything except
 *  `"received"`. Maps onto the tool's "nothing was submitted" result shape (ADR-055 Decision 6: the
 *  no-answer path is a result, not an exception). Split out of the demo-choices handler purely to
 *  keep it under the shop complexity ceiling; behavior is unchanged. */
function describeUnansweredForm(status: Exclude<SurfaceMessage["status"], "received">): Record<string, unknown> {
  return {
    submitted: false,
    reason: status,
    note:
      status === "expired"
        ? "The user did not respond to the form before it expired. Do not assume any selection."
        : "The form was dismissed because the run ended. Do not assume any selection.",
  };
}

/** Builds the demo-choices MCP-UI form resource. Split out of the demo-choices handler purely to
 *  keep it under the shop complexity ceiling; behavior (including the exchange-id-carrying
 *  `baseParams`/`cancel` params, present only when there is a live exchange to answer into) is
 *  unchanged. */
function buildDemoChoicesFormSurface(input: { principalId: string; exchange: SurfaceExchange | undefined }): ReturnType<typeof buildFormSurface> {
  const { principalId, exchange } = input;
  return buildFormSurface({
    uri: `ui://tovu/demo-choices/${principalId}` as UIResourceUri,
    title: "Which choice(s) do you want?",
    description: "A development sample exercising both grouped-choice controls.",
    submitLabel: "Submit choices",
    toolName: DEMO_CHOICES_TOOL_ID,
    // The correlation handle that makes the submission reach THIS call rather than start a new
    // one. Not a secret — see `surface-exchanges.ts` for why that distinction is the point
    // rather than an oversight.
    ...(exchange ? { baseParams: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id } } : {}),
    fields: [
      {
        kind: "enum",
        name: "plan",
        label: "Pick one",
        presentation: "radio",
        required: true,
        options: [
          { value: "basic", label: "Basic" },
          { value: "pro", label: "Pro" },
          { value: "team", label: "Team" },
        ],
      },
      {
        kind: "multi-enum",
        name: "extras",
        label: "Which choice(s) do you want?",
        hint: "Pick any number, including none.",
        options: [
          { value: "analytics", label: "Analytics" },
          { value: "backups", label: "Backups" },
          { value: "support", label: "Priority support" },
        ],
      },
    ],
    // Cancel posts back rather than just closing the dialog. With the call parked, a silent
    // close would strand the agent for the full TTL staring at a form the human has already
    // walked away from. `baseParams` is not merged into the cancel action's params by the
    // surface builder, so the park id is repeated here deliberately.
    cancel: exchange
      ? {
          label: "Cancel",
          toolName: DEMO_CHOICES_TOOL_ID,
          params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, [SURFACE_DISMISSED_PARAM]: true },
        }
      : { label: "Cancel" },
    app: { appName: "tovu-demo-choices", appVersion: "1" },
    preferredFrameSize: ["100%", "420px"],
  });
}

/**
 * Waits for the human's answer to a parked demo-choices form and maps it onto the tool's result.
 * Split out of the demo-choices handler purely to keep it under the shop complexity ceiling;
 * behavior (the abort-triggered close, and the exact "not received" -> "dismissed" -> submitted
 * check order) is unchanged.
 */
async function awaitDemoChoicesSubmission(input: {
  exchange: SurfaceExchange;
  ui: ReturnType<typeof buildFormSurface>;
  signal: AbortSignal;
}): Promise<Record<string, unknown>> {
  const { exchange, ui, signal } = input;
  // A cancelled run must not leave a dialog holding a call nobody is listening to, nor hold this
  // handler open until the deadline.
  const closeOnAbort = () => exchange.close({});
  signal.addEventListener("abort", closeOnAbort, { once: true });
  try {
    // One send and one receive, so `askOnce` says exactly that. A tool needing a follow-up turn
    // (a validation error, an A2UI `updateComponents`) stops calling this and drives `send`/
    // `receive` in a loop — same exchange, same store, same route, no transport change.
    const answer = await askOnce({ exchange, emission: { channel: "mcp-ui", payload: { resource: ui } } });

    // ADR-055 Decision 6: the no-answer path is a result, not an exception. The model is still
    // alive to read this and say something sensible, which is the entire point of blocking.
    if (answer.status !== "received") {
      return describeUnansweredForm(answer.status);
    }
    if (answer.params[SURFACE_DISMISSED_PARAM] === true) {
      return {
        submitted: false,
        reason: "cancelled",
        note: "The user cancelled the form without choosing. Do not assume any selection.",
      };
    }
    return describeSelections(answer.params);
  } finally {
    signal.removeEventListener("abort", closeOnAbort);
  }
}

/**
 * Builds this tool's registration unconditionally; see the module header.
 *
 * @param required._routeDeps - Unused; this tool touches no domain dependency. Present because every domain
 * builder shares one signature.
 * @param required.surfaces - Supplies the exchange store. Must be the same instance
 * `registerMcpUiToolCallsRoute` was mounted with, or a submitted form reaches nothing.
 * @returns A single registration.
 */
export function buildDemoChoicesRegistrations(
  { _routeDeps, surfaces }: { _routeDeps: unknown; surfaces: AssistantSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    [DEMO_CHOICES_TOOL_ID]: async (ctx, { emitSurface } = {}) => {
      const input = (ctx.input ?? {}) as Record<string, unknown>;

      // ---- Fallback second call: no `emitSurface` was available, so the form went out the old
      // way and the human's answers arrived as a fresh call. `plan` is the discriminator rather
      // than `extras`, because an empty checklist is a real answer ("none of them") and would be
      // indistinguishable from "not submitted yet" if it decided this branch.
      if (typeof input["plan"] === "string") {
        return describeSelections(input);
      }

      // The exchange is opened BEFORE the surface is built, because the surface has to carry its id.
      // `open` takes the emitter, so this is unreachable without one — the deadlock of waiting on a
      // message that was never sent is not expressible here.
      const exchange = emitSurface
        ? surfaces.surfaceExchanges.open({ binding: { toolId: DEMO_CHOICES_TOOL_ID, principalId: ctx.principal.id }, emit: emitSurface })
        : undefined;

      const ui = buildDemoChoicesFormSurface({ principalId: ctx.principal.id, exchange });

      // ---- Fallback: no emit seam, so this call cannot wait for anybody. Return the surface the
      // old way; the human's submission arrives as a second call and lands in the branch at the
      // top of this handler. ----
      if (!exchange) {
        return buildUIToolResult({
          modelText:
            "A sample choice form has been shown to the user. NOTHING HAS BEEN SUBMITTED. The user's " +
            "selections arrive only if they submit that form, which sends them itself. You cannot " +
            "fill it in yourself: tell the user the form is open and wait.",
          ui,
        });
      }

      // ---- The real path: send it, then wait for the answer. ----
      return awaitDemoChoicesSubmission({ exchange, ui, signal: ctx.signal });
    },
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "demo-choices",
    catalogModule: "assistant/demo-choices-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: demoChoicesDerivedRisk,
  });
}
