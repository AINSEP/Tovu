import { describe, expect, it } from "vitest";

import { NO_THEME_ID, type PresentationSettings } from "@/features/themes/api/themes-api.types";
import {
  defaultThemeTabGroup,
  groupThemesByTabGroup,
  isActiveTheme,
  isStrandedActiveTheme,
  isThemeDisabled,
  sortThemesForDisplay,
  themeCardSwitch,
  THEME_TAB_GROUPS,
  isSoonThemeTabGroup,
  themeDisplayName,
  themeNamesById,
  themeTabGroup,
  themeTier,
} from "../rules";

/**
 * @file Pure-logic coverage for `features/themes/rules.ts` — the active-theme status
 * derivation driving both a theme card's `.active` class and its Activate switch's on/off state. `features/themes` was 3.6% covered with no dedicated test file before this pass.
 */

const SETTINGS: PresentationSettings = {
  workspaceId: "w1",
  activeThemeId: "signal",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

describe("isActiveTheme", () => {
  it("is true for the currently active theme", () => {
    expect(isActiveTheme({ settings: SETTINGS, themeId: "signal" })).toBe(true);
  });

  it("is false for any other theme", () => {
    expect(isActiveTheme({ settings: SETTINGS, themeId: "column" })).toBe(false);
    expect(isActiveTheme({ settings: SETTINGS, themeId: "tovu-official" })).toBe(false);
  });
});

describe("isStrandedActiveTheme", () => {
  it("is false when the active theme id is present in the discovered set", () => {
    expect(isStrandedActiveTheme({ settings: SETTINGS, themes: ["tovu-official", "column", "signal"] })).toBe(false);
  });

  it("is true when the active theme id resolves to nothing the server discovered — the stranded case", () => {
    expect(isStrandedActiveTheme({ settings: SETTINGS, themes: ["tovu-official", "column"] })).toBe(true);
  });

  it("is true against an empty theme catalogue (every theme id would be stranded)", () => {
    expect(isStrandedActiveTheme({ settings: SETTINGS, themes: [] })).toBe(true);
  });

  it("is false for an empty activeThemeId — nothing chosen yet is not the same as chosen-but-missing", () => {
    expect(isStrandedActiveTheme({ settings: { ...SETTINGS, activeThemeId: "" }, themes: ["tovu-official"] })).toBe(false);
  });
});

describe("themeTier", () => {
  it("returns the mapped tier for a known theme id", () => {
    expect(themeTier({ themeId: "basic", themeTiers: { basic: "static" } })).toBe("static");
  });

  it("falls back to declarative for an id absent from the map — same as theme.json's own absent-tier default", () => {
    expect(themeTier({ themeId: "some-unknown-theme", themeTiers: {} })).toBe("declarative");
    expect(themeTier({ themeId: "some-unknown-theme", themeTiers: { basic: "static" } })).toBe("declarative");
  });
});

describe("themeTabGroup", () => {
  it("folds handlebars into the same 'templated' group as templated — a UI-only merge, ThemeTier itself keeps five values", () => {
    expect(themeTabGroup({ themeId: "h1", themeTiers: { h1: "handlebars" } })).toBe("templated");
    expect(themeTabGroup({ themeId: "t1", themeTiers: { t1: "templated" } })).toBe("templated");
  });

  it("maps declarative, static, and code 1:1", () => {
    expect(themeTabGroup({ themeId: "d1", themeTiers: { d1: "declarative" } })).toBe("declarative");
    expect(themeTabGroup({ themeId: "s1", themeTiers: { s1: "static" } })).toBe("static");
    expect(themeTabGroup({ themeId: "c1", themeTiers: { c1: "code" } })).toBe("code");
  });
});

describe("groupThemesByTabGroup", () => {
  it("buckets every theme id under its tab group, in the four-group tab order", () => {
    const grouped = groupThemesByTabGroup({
      themes: ["basic", "tovu-official", "gracious-timing"],
      themeTiers: { basic: "static", "gracious-timing": "static" },
    });
    expect(Object.keys(grouped)).toEqual([...THEME_TAB_GROUPS]);
    expect(grouped.static).toEqual(["basic", "gracious-timing"]);
    expect(grouped.declarative).toEqual(["tovu-official"]);
  });

  it("merges handlebars-tier and templated-tier themes into the same 'templated' bucket", () => {
    const grouped = groupThemesByTabGroup({
      themes: ["hbs-theme", "liquid-theme"],
      themeTiers: { "hbs-theme": "handlebars", "liquid-theme": "templated" },
    });
    expect(grouped.templated).toEqual(["hbs-theme", "liquid-theme"]);
  });

  it("gives every group an array, including ones with zero themes — the empty-tab requirement", () => {
    const grouped = groupThemesByTabGroup({ themes: ["signal"], themeTiers: {} });
    expect(grouped.code).toEqual([]);
    expect(grouped.templated).toEqual([]);
  });

  it("only produces four groups, not five — handlebars/templated never get separate keys", () => {
    const grouped = groupThemesByTabGroup({ themes: [], themeTiers: {} });
    expect(Object.keys(grouped)).toHaveLength(4);
    expect(Object.keys(grouped)).not.toContain("handlebars");
  });
});

describe("defaultThemeTabGroup", () => {
  it("resolves to the active theme's own tab group", () => {
    expect(defaultThemeTabGroup({ settings: SETTINGS, themeTiers: { signal: "static" }, themes: ["signal"] })).toBe("static");
  });

  it("resolves a handlebars-tier active theme to the merged 'templated' group", () => {
    expect(defaultThemeTabGroup({ settings: SETTINGS, themeTiers: { signal: "handlebars" }, themes: ["signal"] })).toBe("templated");
  });

  it("falls back to declarative when the active theme has no mapped tier", () => {
    expect(defaultThemeTabGroup({ settings: SETTINGS, themeTiers: {}, themes: ["signal"] })).toBe("declarative");
  });
});

describe("the no-theme sentinel", () => {
  const themeOff: PresentationSettings = { ...SETTINGS, activeThemeId: NO_THEME_ID };
  const installed = ["basic", "signal"];

  it("pins the exact literal the server uses — apps/admin mirrors it by hand", () => {
    // `apps/website/src/features/theme/active-theme.ts` owns the canonical `NO_THEME_ID` and pins
    // the same literal in its own suite. A browser bundle cannot import server internals, so this
    // value is mirrored; these two assertions are what stop the mirror from silently splitting.
    expect(NO_THEME_ID).toBe("none");
  });

  it("reads as deliberately themeless", () => {
    expect(isThemeDisabled(themeOff)).toBe(true);
  });

  it("does NOT read as deliberately themeless for an ordinary theme, or for an unwritten row", () => {
    expect(isThemeDisabled(SETTINGS)).toBe(false);
    expect(isThemeDisabled({ ...SETTINGS, activeThemeId: "" })).toBe(false);
  });

  it("is not reported as a stranded theme — the operator chose it", () => {
    // The sentinel is never in `themes` either (it is not a theme), so without an explicit guard
    // every deliberately-themeless site would raise the "your site cannot render" warning.
    expect(isStrandedActiveTheme({ settings: themeOff, themes: installed })).toBe(false);
  });

  it("a genuinely stranded theme is STILL reported — the guard must not blanket-suppress", () => {
    expect(isStrandedActiveTheme({ settings: { ...SETTINGS, activeThemeId: "deleted-theme" }, themes: installed })).toBe(true);
  });

  // Regression (2026-12-22): with the theme off, Themes opened on the empty Declarative tab while
  // every installed theme sat under Static.
  it("opens on the first tab that has a theme to turn on", () => {
    expect(defaultThemeTabGroup({ settings: themeOff, themeTiers: { basic: "static", signal: "code" }, themes: installed })).toBe("static");
  });

  it("with no themes installed, opens on the first tab whatever `themeTiers` says about the sentinel", () => {
    // With an empty `themeTiers` this is indistinguishable from the accidental path: `themeTier`
    // defaults an unknown id to "declarative", which is also `THEME_TAB_GROUPS[0]` today. They
    // coincide — which is exactly the kind of coincidence this whole feature exists to stop relying
    // on, so the second case below supplies a `themeTiers` entry for the sentinel (a theme folder
    // literally named `none` would produce one) and pins the difference.
    expect(defaultThemeTabGroup({ settings: themeOff, themeTiers: {}, themes: [] })).toBe(THEME_TAB_GROUPS[0]);

    const shadowed = { [NO_THEME_ID]: "code" } as const;
    expect(themeTabGroup({ themeId: NO_THEME_ID, themeTiers: shadowed })).toBe("code");
    expect(defaultThemeTabGroup({ settings: themeOff, themeTiers: shadowed, themes: [] })).toBe(THEME_TAB_GROUPS[0]);
  });
});

describe("theme display names", () => {
  it("maps each named theme's id to its name and leaves unnamed ones out", () => {
    expect(themeNamesById({ themes: [{ id: "tovu-theme", name: "Tovu Theme" }, { id: "bare" }, { id: "empty", name: "" }] })).toEqual({
      "tovu-theme": "Tovu Theme",
    });
  });

  it("shows the name as authored, and the id when the theme has no name", () => {
    const names = { "storefront": "Storefront" };
    expect(themeDisplayName({ themeId: "storefront", themeNames: names })).toBe("Storefront");
    expect(themeDisplayName({ themeId: "bare", themeNames: names })).toBe("bare");
  });
});

describe("sortThemesForDisplay", () => {
  const names = {
    "tovu-theme": "Tovu Theme",
    "storefront": "Storefront",
    onyx: "Onyx",
    meridian: "Meridian",
    kuinetic: "kUInetic Showcase",
    "fashion-modern": "Fashion Modern",
  };

  it("puts the active theme first, then the rest A-Z by display name, ignoring case", () => {
    const shown = ["fashion-modern", "kuinetic", "storefront", "onyx", "meridian", "tovu-theme"];
    expect(sortThemesForDisplay({ themeIds: shown, activeThemeId: "tovu-theme", themeNames: names })).toEqual([
      "tovu-theme",
      "fashion-modern",
      "kuinetic",
      "meridian",
      "onyx",
      "storefront",
    ]);
  });

  it("sorts an unnamed theme by its id, and breaks a name tie by id", () => {
    const twins = { b: "Same", a: "Same" };
    expect(sortThemesForDisplay({ themeIds: ["zeta", "b", "alpha", "a"], activeThemeId: "none", themeNames: twins })).toEqual(["alpha", "a", "b", "zeta"]);
  });

  it("leaves the input array untouched", () => {
    const shown = ["onyx", "meridian"];
    sortThemesForDisplay({ themeIds: shown, activeThemeId: "onyx", themeNames: names });
    expect(shown).toEqual(["onyx", "meridian"]);
  });
});

describe("themeCardSwitch", () => {
  it("an inactive card's switch is OFF and turning it on activates that theme", () => {
    expect(themeCardSwitch({ settings: SETTINGS, themeId: "column", busyTheme: null })).toEqual({
      checked: false,
      target: "column",
      busy: false,
      disabled: false,
      titleKey: "Activate",
      busyKey: "Activating…",
    });
  });

  it("the active card's switch is ON and turning it off sends the no-theme sentinel, never an empty string", () => {
    expect(themeCardSwitch({ settings: SETTINGS, themeId: "signal", busyTheme: null })).toEqual({
      checked: true,
      target: NO_THEME_ID,
      busy: false,
      disabled: false,
      titleKey: "Turn the theme off",
      busyKey: "Turning off…",
    });
  });

  it("is busy only on the card whose own target is in flight; every switch is disabled meanwhile", () => {
    const turningOff = { settings: SETTINGS, busyTheme: NO_THEME_ID };
    expect(themeCardSwitch({ ...turningOff, themeId: "signal" })).toMatchObject({ busy: true, disabled: true });
    expect(themeCardSwitch({ ...turningOff, themeId: "column" })).toMatchObject({ busy: false, disabled: true });
    const activatingColumn = { settings: SETTINGS, busyTheme: "column" };
    expect(themeCardSwitch({ ...activatingColumn, themeId: "column" })).toMatchObject({ busy: true, disabled: true });
    expect(themeCardSwitch({ ...activatingColumn, themeId: "signal" })).toMatchObject({ busy: false, disabled: true });
  });
});

describe("isSoonThemeTabGroup", () => {
  it("tags every tab group except Static as Soon (owner, 2026-10-11) — Static is the one tier Tovu ships", () => {
    expect(THEME_TAB_GROUPS.filter(isSoonThemeTabGroup)).toEqual(["declarative", "templated", "code"]);
  });
});
