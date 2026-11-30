import type { PresentationSettings, ThemeTier } from "@/features/themes/api/themes-api.types";

/**
 * @file What `use-themes.hooks.ts` needs from the outside world, as an interface rather than a
 * direct feature API import.
 *
 * Follows the `useX(dependencies)` / `useWiredX()` pair documented in
 * `development/docs/architecture/wired-hooks-convention.md`: this file declares the port,
 * `themes-dependencies.hooks.ts` binds `themesApi` and `trashApi`, and the hook takes the port as
 * a dependency so tests can supply an in-memory implementation. NOT
 * shared with `theme-explore-port.hooks.ts` — that hook edits a single theme's FILES (a different
 * resource), while this one manages the theme REGISTRY (available themes, active theme).
 *
 * Translation is a separate `ThemesDependencies.t` dependency: `useWiredThemes()` resolves the
 * admin locale and binds the translator, keeping locale lookup out of the port and pure hook.
 */
export interface ThemesPort {
  getPresentation(): Promise<{
    settings: PresentationSettings;
    availableThemeIds: string[];
    availableThemes: Array<{ id: string; name?: string; tier: ThemeTier; previewImageUrl?: string | null; builtIn?: boolean }>;
  }>;
  rescanThemes(): Promise<{ added: string[]; removed: string[]; total: number; availableThemeIds: string[]; duplicateIds: string[] }>;
  setActiveTheme(required: { activeThemeId: string }, optional?: Record<string, never>): Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>;
  /** Copy a theme into a new one named `newName` (server derives the id). Resolves with the copy's id and name. */
  duplicateTheme(required: { themeId: string; newName: string }, optional?: Record<string, never>): Promise<{ theme: { id: string; name: string } }>;
  /** Move a whole theme to the Trash (the generic `POST /trash/items`, `type: "theme"`). The server
   *  refuses the active theme (`THEME_ACTIVE`); restoring happens from the Trash screen. */
  trashTheme(required: { themeId: string }): Promise<void>;
}
