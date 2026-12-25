import type { rankInstalledAgentPlugins } from "./lifecycle.js";

const DESIGN_PLUGIN = "ui-ux-design";
const THEME_PLUGIN = "tovu-theme";
const DESIGN_REQUEST = /\b(?:redesign|restyle|build|create|design|make|scaffold)\s+(?:(?!(?:for|to|on|in|from|of|with|about|into|across|under|using|at)\b)[\w-]+\s+){0,5}(?:websites?|sites?|pages?|themes?)\b/i;
type RankPlugins = typeof rankInstalledAgentPlugins;
type RankInput = Parameters<RankPlugins>[0];
type Matches = ReturnType<RankPlugins>;

export function designPluginInstruction({ query }: { query: string }, { excluded = [] }: { excluded?: readonly string[] } = {}): string {
  const plugins = [DESIGN_PLUGIN, THEME_PLUGIN].filter(id => !excluded.includes(id));
  return plugins.length > 0 && DESIGN_REQUEST.test(query)
    ? `Load ${plugins.join(" and ")} before building. Use load_agent_plugin for each plugin whose full guidance is missing. Respect the chat’s plugin settings and report any guidance you could not load.`
    : "";
}

export function prioritizeDesignPlugins(
  { query, candidates, ranked, limit }: RankInput & { ranked: Matches },
  _options = {},
): Matches {
  if (!DESIGN_REQUEST.test(query)) return ranked;

  const prioritized = [DESIGN_PLUGIN, THEME_PLUGIN].flatMap(pluginId => {
    const candidate = candidates.find(item => item.enabled && item.pluginId === pluginId);
    if (!candidate) return [];
    const companion = pluginId === DESIGN_PLUGIN ? THEME_PLUGIN : DESIGN_PLUGIN;
    return [{
      ...candidate,
      companions: [...new Set([...(candidate.companions ?? []), companion])],
      score: Math.max(4, ranked[0]?.score ?? 0),
    }];
  });
  return [...prioritized, ...ranked.filter(match => !prioritized.some(item => item.pluginId === match.pluginId))].slice(0, limit);
}
