import { NO_THEME_ID, type PresentationSettings, type ThemeTier } from "./api/themes-api.types";

import { interpolate, type Translate } from '@jini-ai/core/text';
/**
 * @file Pure logic for the `appearance` feature — everything that computes a value rather than
 * rendering one. See `features/posts/rules.ts`'s file header for the standing convention this
 * follows.
 */

/**
 * Whether `themeId` is the site's currently active theme — the status derivation that drives both
 * a theme card's `.active` class and whether its Activate switch is on (see {@link themeCardSwitch}).
 *
 * @complexity Time/space: O(1).
 */
export function isActiveTheme({ settings, themeId }: { settings: PresentationSettings; themeId: string }, _options = {}): boolean {
  return settings.activeThemeId === themeId;
}

/**
 * Whether the site is DELIBERATELY themeless — the operator turned the theme off to handle styling
 * themselves. A choice, not a fault: {@link isStrandedActiveTheme} must never fire for it, and the
 * screen shows an informational banner rather than a warning.
 *
 * @complexity Time/space: O(1).
 */
export function isThemeDisabled(settings: PresentationSettings): boolean {
  return settings.activeThemeId === NO_THEME_ID;
}

/**
 * Whether the site's chosen theme is STRANDED — `settings.activeThemeId` names a theme id the
 * server no longer resolves at all, so it is absent from `themes` (the discovered/installed set
 * `useThemes` fetched alongside `settings`). This can happen with zero admin-UI action: a theme
 * folder removed from disk, a bad manual DB edit, or (ADR-020's tiered themes) a tier's worker
 * becoming unavailable between one load and the next.
 *
 * **Consequence, corrected 2026-09-12.** This doc used to claim `resolveActiveTheme` returns `null`
 * for every public route and the site serves a 500 until a different theme is activated. **That was
 * false**, and had been since the function was written: `active-theme.ts` substitutes a DIFFERENT
 * theme and renders it silently. The 500 is real only in the zero-themes-installed sub-case, where
 * there is nothing left to substitute. What an operator actually gets is subtler and still worth a
 * banner — the public site renders, but under a theme nobody chose (as of 2026-09-12, the named
 * default `basic`), which is exactly the kind of drift that goes unnoticed precisely because the
 * site looks fine. Nothing else on this screen says so: every card's Activate switch is off. {@link Themes} renders the warning off this.
 *
 * Excludes {@link isThemeDisabled}: the no-theme sentinel is never in `themes` either, so without
 * that guard every deliberately-themeless site would be reported as broken. The pre-existing
 * `!== ""` guard covers a different case — an unwritten `presentation_settings` row — and both are
 * needed.
 *
 * @complexity Time/space: O(n) in `themes.length` (a `.includes` scan) — negligible next to the
 * catalogue sizes this screen already renders in full.
 */
export function isStrandedActiveTheme({ settings, themes }: { settings: PresentationSettings; themes: readonly string[] }, _optional: Record<string, never> = {}): boolean {
  if (isThemeDisabled(settings)) return false;
  return settings.activeThemeId !== "" && !themes.includes(settings.activeThemeId);
}

/** Theme Explore's name on `lib/content-refresh-bus.ts` — a plain colocated constant, matching
 *  `SITES_RESOURCE`/`TAXONOMY_RESOURCE`. Theme files are filesystem state an assistant run can write
 *  (`theme_write_file`, `theme_edit_file`, `theme_reset_file`) with Explore open, which is the
 *  staleness the bus exists for. */
export const THEME_FILES_RESOURCE = "theme-files";

/** The Themes screen's name on `lib/content-refresh-bus.ts`: the roster and the active theme, which
 *  an assistant run changes with `theme_set_active` or `theme_duplicate`. */
export const THEMES_RESOURCE = "themes";

/**
 * `themeId`'s tier, or `"declarative"` when `themeTiers` has no entry for it — the same
 * absent-tier fallback `theme.ts`'s `loadTheme` applies for a `theme.json` with no `tier` field.
 * Centralizes the fallback so a card's tab bucket and its tab-bar-default computation
 * ({@link defaultThemeTabGroup}) can never disagree about where an unlisted theme belongs.
 *
 * @complexity Time/space: O(1).
 */
export function themeTier({ themeId, themeTiers }: { themeId: string; themeTiers: Record<string, ThemeTier> }, _options = {}): ThemeTier {
  return themeTiers[themeId] ?? "declarative";
}

/**
 * The Themes screen's tab grouping (2026-08-10 owner feedback) — a *display* concept, distinct
 * from {@link ThemeTier} itself. `ThemeTier` has five raw values because `handlebars` and
 * `templated` are genuinely separate engines with separate allowlists/workers server-side (see
 * `theme.ts`'s own doc comment on `ThemeTier`) — that distinction is real and stays untouched
 * on-disk and in the wire contract. But from an operator's chair, both are just "logic lives in the
 * template, not raw HTML" — the same conceptual bucket. Only four tabs, not five, reflect that.
 * `handlebars` and `templated` fold into `"templated"` here; `declarative`/`static`/`code` map
 * 1:1. This mapping is UI-only — it does not change any theme's `tier` in `theme.json`, nor
 * {@link ThemeTier} itself.
 */
export type ThemeTabGroup = "declarative" | "templated" | "static" | "code";

/** {@link ThemeTier} -> {@link ThemeTabGroup}, the whole merge in one place so no caller re-derives it. */
const TIER_TAB_GROUP: Record<ThemeTier, ThemeTabGroup> = {
  declarative: "declarative",
  templated: "templated",
  handlebars: "templated",
  static: "static",
  code: "code",
};

/**
 * The Themes screen's tab order (2026-08-11 owner feedback: `static` reads before `templated`,
 * since Tovu ships a working static theme today and no templated one yet). Distinct from
 * ADR-020's fixed tier order in server-side `theme.ts` — this is a display-only sequencing
 * concern, not a change to tier semantics. The browser mirrors the tier wire contract through
 * `ThemeTier` rather than importing server internals (see `lib/api.ts`).
 */
export const THEME_TAB_GROUPS: readonly ThemeTabGroup[] = ["declarative", "static", "templated", "code"];

/**
 * Tab groups with no shipped theme authoring yet, tagged "Soon" on the Themes tab strip (owner,
 * 2026-10-11). They stay clickable — an operator can still open one and look — so this only drives
 * the tag and the greyed label, never `disabled`. `static` is the one tier Tovu ships today.
 *
 * @complexity Time/space: O(1).
 */
export function isSoonThemeTabGroup(group: ThemeTabGroup): boolean {
  return group !== "static";
}

/**
 * `themeId`'s tab group — {@link themeTier}'s tier, folded through {@link TIER_TAB_GROUP}.
 *
 * @complexity Time/space: O(1).
 */
export function themeTabGroup({ themeId, themeTiers }: { themeId: string; themeTiers: Record<string, ThemeTier> }, _options = {}): ThemeTabGroup {
  return TIER_TAB_GROUP[themeTier({ themeId, themeTiers })];
}

/**
 * Buckets every theme id into its tab group, in {@link THEME_TAB_GROUPS} order — the Themes screen
 * renders one tab per key, including groups with an empty array (the "empty tier tab"
 * requirement), rather than only tabs for groups that happen to have a theme.
 *
 * @complexity Time/space: O(n) in `themes.length`.
 */
export function groupThemesByTabGroup(
  { themes, themeTiers }: { themes: readonly string[]; themeTiers: Record<string, ThemeTier> }, _optional: Record<string, never> = {},
): Record<ThemeTabGroup, string[]> {
  const groups = Object.fromEntries(THEME_TAB_GROUPS.map((group) => [group, [] as string[]])) as Record<
    ThemeTabGroup,
    string[]
  >;
  for (const id of themes) groups[themeTabGroup({ themeId: id, themeTiers })].push(id);
  return groups;
}

/**
 * The tab the Themes screen should open on: the active theme's own tab group, so an operator lands
 * on the tab that already shows what's live rather than always defaulting to the first group.
 *
 * With no theme active there is no "tab that shows what's live", so this opens on the first tab
 * that has a theme to turn on (the first tab when none has). Without that case, {@link themeTabGroup}
 * would run the sentinel through {@link themeTier}'s absent-tier fallback and land on
 * `"declarative"` — a real tab, chosen for no reason, which reads to an operator as "your theme is a
 * declarative one".
 *
 * @complexity Time/space: O(n) in `themes.length` with no theme active, O(1) otherwise.
 */
export function defaultThemeTabGroup(
  { settings, themeTiers, themes }: { settings: PresentationSettings; themeTiers: Record<string, ThemeTier>; themes: readonly string[] }, _optional = {},
): ThemeTabGroup {
  if (isThemeDisabled(settings)) {
    const grouped = groupThemesByTabGroup({ themes, themeTiers });
    return THEME_TAB_GROUPS.find((group) => grouped[group].length > 0) ?? THEME_TAB_GROUPS[0];
  }
  return themeTabGroup({ themeId: settings.activeThemeId, themeTiers });
}

/**
 * Theme id -> display name, for every theme whose summary carries one. A summary without a name is
 * left out, so {@link themeDisplayName} falls back to the id for it.
 *
 * @complexity Time/space: O(n) in `themes.length`.
 */
export function themeNamesById({ themes }: { themes: ReadonlyArray<{ id: string; name?: string }> }, _options = {}): Record<string, string> {
  return Object.fromEntries(themes.filter((theme): theme is typeof theme & { name: string } => Boolean(theme.name)).map((theme) => [theme.id, theme.name]));
}

/**
 * What the owner sees for a theme: its `theme.json` name as authored ("Tovu Theme", "Tovu Starter"),
 * or the id when the theme has no name.
 *
 * @complexity Time/space: O(1).
 */
export function themeDisplayName({ themeId, themeNames }: { themeId: string; themeNames: Record<string, string> }, _options = {}): string {
  return themeNames[themeId] || themeId;
}

/**
 * The name a duplicated theme gets — "<name> copy", translated (the Themes screen's Duplicate
 * button). A name another theme already shows gets a number ("<name> copy 2"), so two copies of one
 * theme can be told apart.
 *
 * @complexity Time/space: O(n) in `takenNames`.
 */
export function themeCopyName({ name, takenNames, t }: { name: string; takenNames: readonly string[]; t: Translate }, _options = {}): string {
  const taken = new Set(takenNames.map((takenName) => takenName.trim().toLowerCase()));
  const copy = interpolate({ template: t("{name} copy"), vars: { name } });
  let candidate = copy;
  for (let number = 2; taken.has(candidate.toLowerCase()); number += 1) candidate = `${copy} ${number}`;
  return candidate;
}

/**
 * The order a tab's theme cards render in (2026-09-26 owner feedback): the active theme first, then
 * the rest A-Z by {@link themeDisplayName} — case-insensitive and locale-aware, so "kUInetic
 * Showcase" sorts under K — with the id as the tie-break so two same-named themes keep a stable
 * order. Returns a new array; `themeIds` is left untouched.
 *
 * @complexity Time: O(n log n) in `themeIds.length`. Space: O(n).
 */
export function sortThemesForDisplay(
  { themeIds, activeThemeId, themeNames }: { themeIds: readonly string[]; activeThemeId: string; themeNames: Record<string, string> },
  _options = {},
): string[] {
  const byName = ({ a, b }: { a: string; b: string }, _options = {}) =>
    themeDisplayName({ themeId: a, themeNames }).localeCompare(themeDisplayName({ themeId: b, themeNames }), undefined, {
      sensitivity: "base",
    }) || a.localeCompare(b);
  return [...themeIds].sort((a, b) => Number(b === activeThemeId) - Number(a === activeThemeId) || byName({ a, b }));
}

/** What one theme card's Activate switch shows and does — see {@link themeCardSwitch}. */
interface ThemeCardSwitch {
  /** ON for the site's active theme, OFF for every other card. */
  checked: boolean;
  /** The id `activate()` is called with on a click: this theme when OFF, {@link NO_THEME_ID} when ON. */
  target: string;
  /** This card's own request is the one in flight. */
  busy: boolean;
  /** Any theme request is in flight — every switch waits, so two clicks cannot race. */
  disabled: boolean;
  /** Dictionary key for the switch's tooltip (`title`). */
  titleKey: string;
  /** Dictionary key for the verb the accessible name carries while `busy`. */
  busyKey: string;
}

/**
 * A theme card's Activate switch (owner 2026-10-08: the text buttons became icons, Activate a
 * switch). An OFF switch activates its theme. The active theme's switch is ON, and turning it off is
 * exactly the toolbar's "Turn the theme off" — `activate({ themeId: NO_THEME_ID })`, the sentinel, never `""`
 * (the server reads `""` as "no settings row yet" and falls back to a default theme). `busyTheme`
 * holds whichever id is in flight, so comparing it to this card's own `target` marks the right card
 * busy in both directions.
 *
 * @complexity Time/space: O(1).
 */
export function themeCardSwitch(input: {
  settings: PresentationSettings;
  themeId: string;
  busyTheme: string | null;
}): ThemeCardSwitch {
  const checked = isActiveTheme({ settings: input.settings, themeId: input.themeId });
  const target = checked ? NO_THEME_ID : input.themeId;
  return {
    checked,
    target,
    busy: input.busyTheme === target,
    disabled: input.busyTheme !== null,
    titleKey: checked ? "Turn the theme off" : "Activate",
    busyKey: checked ? "Turning off…" : "Activating…",
  };
}
