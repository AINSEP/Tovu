import { resolveThemeOriginalSource, type ThemeOriginalSource } from "@jini-ai/cms/themes/files/original-source";
import type { DiscoveredTheme } from "./theme.js";

/** Bind the site's theme roots; Jini keeps the site-first catalog and package-fallback policy.
 * Site originals win; an absent package root keeps the existing no-fallback behavior. */
export function originalSourceFor(
  { deps, theme }: { deps: { themesDir: string; packageThemesDir?: string }; theme: Pick<DiscoveredTheme, "manifest"> },
  _optional: Record<string, never> = {},
): ThemeOriginalSource | null {
  return resolveThemeOriginalSource({ manifest: theme.manifest, siteThemesRoot: deps.themesDir, packageThemesRoot: deps.packageThemesDir });
}
