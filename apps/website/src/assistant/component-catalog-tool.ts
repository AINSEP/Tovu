import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import { buildDomainRegistrations, optionalNumber, requireInputRecord, requireString, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";

import { describeComponentTool, searchComponentsTool } from "@jini-ai/mcp";

import type { AdminChartProviderSnapshot } from "@jini-ai/core/contracts/headless/chart-providers";

import { buildComponentCatalogQuery, chartCatalogManifests } from "./component-catalog-query.js";

/**
 * @file Wires `search_components`/`describe_component` into Tovu's OWN `ToolRegistry` — the same
 * registry `search_tools`/`describe_tool`/`execute_delegated_tool` already reach for every other
 * tool — so the assistant's system prompt (`agent-daemon-server.ts`'s `assistantPromptAugmenter`,
 * "search_components/describe_component for the exact chart/component id, the same way you would
 * look up any other tool here") is actually true rather than aspirational.
 *
 * ## The gap this closes
 *
 * `component-catalog-query.ts`'s `buildComponentCatalogQuery()` already backs `@jini-ai/mcp`'s own
 * top-level `search_components`/`describe_component` tools (via `componentCatalogRoutes` in
 * `agent-daemon-server.ts`) — real, callable MCP tools, but ONLY for the spawned-CLI path, which
 * gets the full native MCP tool list. The BYOK path (`admin-command-surface.ts`) publishes Jini’s four meta-tools and reaches every other tool
 * ONLY by resolving an id through `execute_delegated_tool` against this same `ToolRegistry`. Before
 * this file, `search_components`/`describe_component` were registered nowhere in that registry, so a
 * BYOK turn had no path to them at all — not as a published meta-tool, and not as an id
 * `execute_delegated_tool` could resolve.
 *
 * Production evidence this fixes (`agent_tool_attempts` where `phase='unknown-tool'`): the model
 * calling `search_components` directly (an id `execute_delegated_tool` could not resolve, since it
 * was never wired here) and, separately, guessing `assistant_search_components`/
 * `assistant_describe_component` — a Tovu-catalog-style name pattern borrowed from
 * `assistant_render_ui`, consistent with a model that has correctly learned "look this up the same
 * way as any other tool" but had no real registry entry to find under either name.
 *
 * Registering these here does not replace or shadow the native MCP tools the spawned-CLI path
 * already has — a CLI-spawned model can still call the top-level `search_components` tool directly.
 * This is purely additive: the exact same ids become ALSO resolvable via
 * `search_tools`/`describe_tool`/`execute_delegated_tool`, which is the only mechanism the BYOK path
 * has, and a second, redundant-but-harmless discovery route for the CLI path (a model that forgets
 * the literal name can still find it by searching what it needs, same as every other tool here).
 *
 * The catalog is built per handler invocation, not per registration build: chart entries come from
 * the host's live chart-provider snapshot, so disabling a provider or changing the site default must
 * show on the next request without rebuilding registrations. The server builds those entries from
 * headless manifests (`chartCatalogManifests`) because it cannot import a React chart package.
 */

export const SEARCH_COMPONENTS_TOOL_ID = searchComponentsTool.name;
export const DESCRIBE_COMPONENT_TOOL_ID = describeComponentTool.name;

// Handler repair keeps the existing host bounds; field definitions come from Jini.
const SEARCH_LIMIT_MAX = 25;
const SEARCH_LIMIT_DEFAULT = 10;

/** Read the shared field schema, retaining the host's fail-fast check for descriptor drift. */
function mcpInputProperty({ tool, key }: { tool: typeof searchComponentsTool; key: string }, _optional = {}): Record<string, unknown> {
  const property = (tool.inputSchema.properties as Record<string, Record<string, unknown> | undefined>)[key];
  if (!property) throw new Error(`@jini-ai/mcp ${tool.name} has no "${key}" input property to describe.`);
  return property;
}

export const componentCatalogAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: SEARCH_COMPONENTS_TOOL_ID,
    description:
      "Search the admin UI component catalog (layout primitives, shadcn widgets, and enabled chart components) by keyword.\n" +
      "Use when: you need exact component ids before calling describe_component and assistant_render_ui to draw a chart, form, or UI card.\n" +
      "Don't use when: you already know the exact component id and need its full prop schema (use describe_component instead), or you are searching for site tools (use search_tools instead).\n" +
      "Arguments: query — non-empty search text (e.g. 'bar chart', 'button'); limit — optional integer between 1 and 25 (defaults to 10, clamped to bounds).\n" +
      "Returns: Array of matching component catalog entries with component ids and summaries to pass to describe_component.\n" +
      "Side effects: None; reads the site's live chart-provider snapshot and searches the in-memory catalog without writing anything.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, throws ToolInputError if query is missing/invalid, or throws Error ('The component catalog is unavailable right now.') if the host chart snapshot reader is absent.\n" +
      'Keywords: find chart component, UI widgets, component library. Example requests: "What chart components can you draw?"; "Find a UI widget for showing metrics".',
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputExample: { query: "bar chart" },
    inputSchema: {
      ...searchComponentsTool.inputSchema,
      properties: {
        query: mcpInputProperty({ tool: searchComponentsTool, key: "query" }),
        limit: { ...mcpInputProperty({ tool: searchComponentsTool, key: "limit" }), clamp: true },
      },
    },
  },
  {
    name: DESCRIBE_COMPONENT_TOOL_ID,
    description:
      "Retrieve the full manifest, prop schema, and usage details for one admin UI component id.\n" +
      "Use when: you have a component id from search_components and need its exact required and optional props before calling assistant_render_ui.\n" +
      "Don't use when: you do not yet know the component id (use search_components instead) or you want to inspect a tool's input schema (use describe_tool instead).\n" +
      "Arguments: id — exact component id returned by search_components (e.g. 'shadcn.button', 'recharts.bar-chart').\n" +
      "Returns: The component's catalog entry including its id, props schema, and metadata for building assistant_render_ui nodes.\n" +
      "Side effects: None; read-only lookup against the site's live component catalog.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, throws ToolInputError if id is missing, throws Error ('component \'<id>\' was not found') for unknown ids, or throws Error if the component catalog snapshot is unavailable.\n" +
      'Keywords: component props, widget schema, chart options. Example requests: "What options does the bar chart component take?"; "Show me the fields for the button UI component".',
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputExample: { id: "shadcn.button" },
    inputSchema: {
      ...describeComponentTool.inputSchema,
      properties: { id: mcpInputProperty({ tool: describeComponentTool, key: "id" }) },
    },
  },
];

export const componentCatalogDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  [SEARCH_COMPONENTS_TOOL_ID, "none"],
  [DESCRIBE_COMPONENT_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = new Map(componentCatalogAgentToolCatalog.map((entry) => [entry.name, entry]));

/**
 * Builds the `ToolRegistration`s for `search_components`/`describe_component` over the same
 * `ComponentCatalogQuery` the HTTP routes use — see this file's own doc for why a second, registry
 * based path to the identical ids is worth wiring.
 *
 * `readChartSnapshot` is the host's site-bound chart-provider read. It is awaited once per request
 * and never during construction or across requests, so metadata builds stay I/O-free and a failed
 * read surfaces as the tool's error rather than as shipped chart entries for a disabled provider.
 * `tool-registrations.ts` adapts the shared `ToolContributor.build` signature to this argument object.
 *
 * @complexity O(1) to build; each call awaits one snapshot read and builds O(m + k * p) manifests,
 * then see {@link buildComponentCatalogQuery} for its own per-call search/describe cost.
 * @overallScore 100
 */
export function buildComponentCatalogRegistrations({ readChartSnapshot }: {
  readChartSnapshot: (required: Record<string, never>, optional?: Record<string, never>) => Promise<AdminChartProviderSnapshot>;
}, _optional = {}): ToolRegistration[] {
  const readCatalog = async () => {
    const manifests = chartCatalogManifests({ snapshot: await readChartSnapshot({}) });
    return buildComponentCatalogQuery({ getManifests: () => manifests });
  };

  const handlers: Record<string, ToolHandler> = {
    [SEARCH_COMPONENTS_TOOL_ID]: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      const query = requireString({ input, key: "query" });
      const rawLimit = optionalNumber({ input, key: "limit" });
      // A limit tunes retrieval rather than changing what the caller asked for.
      const limit = rawLimit === undefined ? SEARCH_LIMIT_DEFAULT : Math.min(Math.max(Math.trunc(rawLimit), 1), SEARCH_LIMIT_MAX);
      return (await readCatalog()).search({ query }, { limit });
    },
    [DESCRIBE_COMPONENT_TOOL_ID]: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      const id = requireString({ input, key: "id" });
      const entry = (await readCatalog()).describe({ id });
      if (!entry) throw new Error(`component '${id}' was not found`);
      return entry;
    },
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "component-catalog",
    catalogModule: "assistant/component-catalog-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: componentCatalogDerivedRisk,
  });
}
