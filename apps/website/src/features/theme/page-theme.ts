import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { resolveActiveTheme } from "./active-theme.js";
import { themeRosterPorts } from "./theme-roster-ports.js";
import type { DiscoveredTheme } from "./theme.js";

/**
 * @file The active theme's token vocabulary for page authoring. The theme owner answers it; the page
 * tools receive this reader from composition instead of importing theme resolution themselves.
 */

/** The host's render-time theme inputs; absent only in standalone page-store consumers. */
export interface PageThemeDeps {
  themes?: DiscoveredTheme[];
  themesDir?: string;
  resolveActiveThemeId?: () => Promise<string>;
}

/**
 * Give page authors the vocabulary the public renderer actually uses, including fallback themes.
 * No token names are invented for an unstyled site or a standalone page-store consumer.
 * @param required.deps The host's current theme roster and active-theme resolver.
 * @returns The resolved theme's default tokens and light overrides, or null without a theme.
 * @throws Propagates host settings/discovery failures rather than advertising stale token names.
 * @complexity O(t) in installed themes, plus the existing roster sync when disk state changed.
 */
export async function readPageTheme(
  { deps }: { deps: PageThemeDeps },
  _options: Record<string, never> = {},
) {
  if (!deps.themes || !deps.resolveActiveThemeId) return null;
  if (deps.themesDir) syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
  const theme = resolveActiveTheme({ deps: { themes: deps.themes }, activeThemeId: await deps.resolveActiveThemeId() });
  if (theme === null || theme === NO_THEME_ID) return null;
  return { id: theme.manifest.id, tokens: theme.tokens, tokensLight: theme.tokensLight };
}
