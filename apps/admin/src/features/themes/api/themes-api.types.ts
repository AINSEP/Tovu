import type { AdminPresentation, HeadlessThemeSummary, HeadlessThemeTier } from "@jini-ai/core/contracts/headless/contracts";
/** Which part of a theme a file is (`GET .../themes/:id/files`). */
export type ThemeFileGroup = "page" | "partial" | "style" | "script" | "config" | "asset" | "other";

export type PresentationSettings = AdminPresentation["settings"];

/**
 * The reserved `activeThemeId` meaning "the operator turned the theme OFF deliberately" — the site
 * renders unstyled and handles its own CSS. Never a theme id, and deliberately never present in
 * `availableThemeIds` (that list is a catalogue of themes an operator can PICK; this is a value the
 * API accepts, which is a different set — see `routes/presentation/get.ts`'s own note on the
 * asymmetry).
 *
 * Mirrored client-side because a browser bundle cannot import the server implementation. Canonical
 * definition: `apps/website/src/features/theme/active-theme.ts`'s `NO_THEME_ID`. BOTH sides pin the
 * exact literal in their own test suite (`features/theme/__tests__/active-theme.test.ts` and
 * `features/themes/__tests__/rules.unit.test.ts`), so changing one without the other turns a suite
 * red instead of silently splitting the sentinel in two.
 */
export const NO_THEME_ID = "none";

export type ThemeTier = HeadlessThemeTier;

/** Older responses may omit the display name. */
export type AdminThemeSummary = Omit<HeadlessThemeSummary, "name"> & { name?: HeadlessThemeSummary["name"] };
