import type { PresentationSettingsRepoPort } from "@jini-ai/cms/presentation";

/** Host theme views used by the publish binding; trash callback contracts come from Jini. */

/**
 * The read-only slice of a discovered theme that the publish bag's `active-theme` port reads:
 * enough to tell whether a theme is installed and writable, where its tree lives, and its display
 * name. Every full `DiscoveredTheme` (`features/theme/theme.ts`) satisfies it structurally, so the
 * host hands in its own live `RouteDeps.themes` array — never a copy, because `rescanThemes` refills
 * that array in place after `theme-files` applies and the active-theme apply must see the result.
 */
export interface DiscoveredThemeView {
  readonly status: "valid" | "invalid";
  readonly dir: string;
  readonly css: string;
  readonly manifest: { readonly id: string; readonly name?: unknown };
}

/** The publish bag's `active-theme` slice. `themes` is the root's live array (`rescanThemes` refills it
 *  in place after `theme-files` applies). */
export interface ActiveThemePublishPorts {
  readonly presentation: PresentationSettingsRepoPort;
  readonly themes: readonly DiscoveredThemeView[];
}
