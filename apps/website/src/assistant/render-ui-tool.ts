import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import { createRenderUiToolRegistrations } from "@jini-ai/agentic/render-surface";
import { A2UI_DISPLAY_ONLY_PROPERTY, createLabCatalog, parseAgentToRendererMessage } from "@jini-ai/protocol/a2ui";

import type { AgentToolDefinition, AgentToolSideEffect, DerivedRiskByToolId, ToolRegistration } from "@jini-ai/core";

import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

/**
 * @file A general-purpose "draw whatever you want" tool. Unlike `demo-a2ui-tool.ts` (a scripted,
 * fixed two-button round trip proving the transport works), this tool takes an arbitrary A2UI
 * component tree straight from the model and renders it, one shot, no scripted follow-up. The
 * model is expected to call `search_components`/`describe_component` first to learn what
 * component ids exist and what props each one needs (basic types like `Column`/`Text`, or
 * registry-sourced ones like `shadcn.button`/`recharts.pie-chart`), then hand this tool a
 * `components` array in that same shape. Every component the catalog knows is usable — nothing
 * has to be pre-wired into this tool by hand.
 *
 * ## Always enabled
 *
 * Registration policy: see demo-choices-tool.ts.
 */

export const RENDER_UI_TOOL_ID = "assistant_render_ui";

export const renderUiAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: RENDER_UI_TOOL_ID,
    // Authored in full so Jini keeps it: its generic fallback says "in the current conversation",
    // and a model told that says "in the chat" about a drawing on a screen's canvas (Demo V3).
    purpose: "Draw, show, or chart in the admin using an interactive surface.",
    description: [
      // A screen with a canvas shows the surface there; the per-message screen block tells
      // the model which location to describe to the operator.
      "Draw, show, or chart in the admin using an interactive surface. " +
        "Renders an arbitrary A2UI surface in the admin UI: inline in the chat, or on the open screen's canvas " +
        "when it has one (the Current admin screen block's 'Where drawings appear' line says which).",
      "Use when: A chart, comparison table, dashboard or control makes results easier to understand. " +
        "Prefer this over static HTML or a separate dataviz skill unless asked.",
      "Don't use when: You need the user to answer a question. Use the available question tool.",
      "Arguments: components is a flat array: {id, component, ...props}, one entry per node, referencing children by id " +
        "(e.g. a Column's `children` is an array of ids). Exactly one entry must have id 'root'. Build it from real components " +
        "(basic layout/text primitives like Column/Row/Text/Card, plus every registry component search_components can find, e.g. " +
        "shadcn.button, shadcn.checkbox-field, recharts.pie-chart, recharts.bar-chart, recharts.line-chart). " +
        "Call search_components/describe_component first to learn exact component ids and their required props.",
      "Returns: Whether the surface was drawn, with the reason and details when it was rejected.",
      "Side effects: Writes nothing, renders once, does not wait for any human interaction.",
      "Fails when: The execution has no live surface channel, the component list is invalid, or the browser refuses a component's props.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputExample: { components: [{ id: "root", component: "Text", text: "Weekly summary" }] },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["components"],
      properties: {
        components: {
          type: "array",
          minItems: 1,
          items: { type: "object", additionalProperties: true, required: ["id", "component"] },
        },
      },
    },
  },
];

export const renderUiDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([[RENDER_UI_TOOL_ID, "none"]]);

const RENDER_UI_COPY = {
  noSurfaceChannelNote: "No live surface channel on this execution.",
  renderedNote:
    "The surface is now visible to the administrator: on this screen's canvas or in the chat, as the Current admin screen " +
    "block's 'Where drawings appear' line says (in the chat when there is no such line). Briefly describe what it shows and say where it is.",
  rejectedNote:
    "The browser refused to render this — it was NOT drawn and is not visible anywhere. Fix the reported prop and try again; do not tell the user it rendered.",
};

export function buildRenderUiRegistrations(
  { surfaces }: { surfaces: AssistantSurfaceDeps },
  /** Test-only seam: production callers never pass this, so Jini's default grace always
   * applies for real; a test that needs to prove the grace period itself elapses (rather than
   * exercising the fast, message-arrives-immediately path) can shrink it instead of taking a real
   * multi-second wait per run. */
  options: { rejectionGraceMs?: number } = {},
): ToolRegistration[] {
  return createRenderUiToolRegistrations(
    {
      tool: renderUiAgentToolCatalog[0]!,
      exchanges: surfaces.surfaceExchanges,
      parseAgentMessage: parseAgentToRendererMessage,
      // The catalog every surface this tool creates is validated against (same catalog the chat renderer builds).
      catalog: createLabCatalog({}),
      displayOnlyProperty: A2UI_DISPLAY_ONLY_PROPERTY,
      copy: RENDER_UI_COPY,
      registration: { metadata: toolMetadata, domain: "render-ui", catalogModule: "assistant/render-ui-tool.ts", derivedRisk: renderUiDerivedRisk },
    },
    options,
  );
}
