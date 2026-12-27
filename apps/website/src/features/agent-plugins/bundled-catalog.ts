import { readFileSync } from "node:fs";
import path from "node:path";
import { readBundledPluginSelection } from "@jini-ai/agent-plugins/site/bundled-selection";
import { resolveProductRoot } from "#src/platform/site-dir/product-root";

/**
 * Which plugins Tovu bundles, which seed enabled or show "soon", and which ids are retired: the data
 * is `content/agent-plugin-overlays/bundled-selection.json` (each row's `note` says why), and Jini
 * reads and validates it. This module only finds the file and names its parts.
 *
 * Keep this file free of relative `./x.js` imports and type-erasable: `build-server.mjs` loads it with
 * Node's type stripping, which cannot follow them or compile enums.
 */
const selection = readBundledPluginSelection({
  value: JSON.parse(readFileSync(path.join(resolveProductRoot({}), "content", "agent-plugin-overlays", "bundled-selection.json"), "utf8")),
});

/** Bundled plugins that seed ENABLED, not disabled, because a core product path runs through them. */
export const BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED: ReadonlySet<string> = selection.enabledByDefault;

/**
 * Bundled plugin id -> the npm specifier its payload ships under (plugins plan v2 §3.3). The build
 * composes these payloads with Tovu's own `content/agent-plugins` into one bundled root
 * (`development/scripts/compose-bundled-agent-plugins.mjs`); an id must never be in both places.
 */
export const SELECTED_AGENT_PLUGIN_PACKAGES: ReadonlyMap<string, string> = selection.packages;

/**
 * Bundled plugins Tovu marks "soon" although their Jini manifest carries no maturity flag. "Soon" is
 * only a label (the plugin list and search show it); it never blocks or switches anything, and a
 * manifest flag still wins.
 */
export const HOST_SOON_AGENT_PLUGINS: ReadonlySet<string> = selection.soon;

/**
 * Retired bundled plugin id -> the bundled plugin(s) that absorbed it. `seed-bundled.ts` never seeds a
 * retired id, even if a stale build still carries its directory. One successor reads as a plain string.
 */
export const RETIRED_BUNDLED_AGENT_PLUGINS: ReadonlyMap<string, string | readonly string[]> = new Map<string, string | readonly string[]>(
  [...selection.retired].map(([pluginId, successors]) => {
    const [first, ...rest] = successors;
    return [pluginId, first !== undefined && rest.length === 0 ? first : successors];
  }),
);

/**
 * Retired plugin id -> the ONE successor that answers for it by name: a run that pinned `deploy`
 * resolves its stand-in (`translateRetiredPluginRefs`), and `agent_plugin_deploy` stays callable as a
 * gated alias (`retired-plugin-tool-aliases.ts`), so a saved run still starts after retirement.
 */
export const RETIRED_PLUGIN_REPLACEMENTS: ReadonlyMap<string, string> = selection.answersAs;

/** Maps each pinned ref through {@link RETIRED_PLUGIN_REPLACEMENTS}, keeping order and dropping a
 *  duplicate the translation creates (`deploy` and `fly` both pinned).
 *  @complexity O(n) in ref count. */
export function translateRetiredPluginRefs({ pluginRefIds }: { pluginRefIds: readonly string[] }, _optional: Record<string, never> = {}): readonly string[] {
  return [...new Set(pluginRefIds.map((id) => RETIRED_PLUGIN_REPLACEMENTS.get(id) ?? id))];
}

/** `agent_plugin_<pluginId>` (hyphens folded to underscores) — the id
 *  `features/agent-plugins/tool-registrations.ts`'s own `toAgentPluginToolId` mints for the same
 *  plugin, duplicated here as a one-line transform rather than imported: that function is private to
 *  a sibling module this file must not reach into (mirrors this codebase's own precedent for
 *  `humanize()`, duplicated three times across `@jini-ai/agent-plugins/lifecycle` /
 *  (the now-removed) `capability-source.ts` / `tool-registrations.ts`, each with the same "private
 *  formatting helper of a sibling module" reasoning). If the two ever drift, `resolve-agent-plugin-
 *  refs.unit.test.ts`'s pointer-mode tests assert against the REAL installed tool id, not this
 *  template, so a drift fails loudly there. */
export function toAgentPluginToolId({ pluginId }: { pluginId: string }, _optional: Record<string, never> = {}): string {
  return `agent_plugin_${pluginId.replace(/-/g, "_")}`;
}

/** Default reads require the plugin’s eponymous instructions; named skill/file reads use the loader.
 * Keep the call mandatory: the 2026-08-21 run ignored all 30 optional files, but read the four named
 * by SKILL.md. Keep the plain tool ID and proxy spelling: spawned agents reach host tools through
 * Jini’s MCP proxy (measured 2026-08-22), and naming only the tool caused repeated discovery hops.
 */
export function formatPluginToolPointer({ pluginId: pluginRefId, skill, file }: { readonly pluginId: string; readonly skill?: string; readonly file?: string }, _optional = {}): string {
  if (skill !== undefined || file !== undefined) return `load_agent_plugin(${JSON.stringify({ pluginId: pluginRefId, ...(skill === undefined ? {} : { skill }), ...(file === undefined ? {} : { file }) })})`;
  const toolId = toAgentPluginToolId({ pluginId: pluginRefId });
  return [
    `MANDATORY — before you begin this task, make this one tool call and follow what it returns:`,
    ``,
    `  ${toolId}({})`,
    ``,
    `If your tools are proxied, that call is:`,
    `  mcp__jini__execute_delegated_tool({ "toolId": "${toolId}", "input": {} })`,
    ``,
    `Called with no argument, it returns this Agent Plugin's own instructions — not a summary, and`,
    `not background material you may skip. Follow them, including any files they direct you to load,`,
    `before you start work.`,
  ].join("\n");

}
