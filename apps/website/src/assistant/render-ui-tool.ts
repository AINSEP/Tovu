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
    description:
      "Render an interactive one-shot A2UI component tree (charts, cards, tables, layouts) in the admin UI.\n" +
      "Use when: the administrator asks to draw, visualize, summarize visually, or chart data in chat or on the current screen's canvas, after looking up component ids and props with search_components and describe_component.\n" +
      "Don't use when: you need the administrator to answer a question and wait for their reply (use assistant_ask_choice instead) or you need to discover component ids and props first (use search_components and describe_component instead).\n" +
      "Arguments: components — non-empty flat array of { id, component, ...props } nodes referencing children by id, with exactly one entry having id 'root'.\n" +
      "Returns: { rendered: true, note } when drawn without renderer refusal, or { rendered: false, reason, detail?, note? } with reason 'no-surface-channel', 'schema-rejected', or 'rejected-by-renderer'.\n" +
      "Side effects: Emits a one-shot visual surface in the admin chat or screen canvas; writes no site data and does not wait for human interaction.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, or reports rendered: false with reason 'no-surface-channel', 'schema-rejected', or 'rejected-by-renderer' when the channel is absent or the component tree fails validation.\n" +
      'Keywords: draw chart, render UI, visual dashboard. Example requests: "Draw a bar chart of my traffic"; "Show this summary as a visual card on screen".',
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
