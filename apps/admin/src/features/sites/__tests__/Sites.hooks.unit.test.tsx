import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";

import type { AdminSiteListEntry, AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import {
  resolveDatabaseOptionClassName,
  resolveSiteCardTitle,
  resolveSiteDatabaseOptions,
  resolveSiteRegistrationBadge,
  resolveSitesTabId,
  resolveSitesTabs,
  SITES_TAB_IDS,
  useCreateSiteDatabase,
} from "../Sites.hooks";

/**
 * @file Direct tests for the derivations behind the Runner port (2026-09-05).
 *
 * The component suite exercises each of these through rendered output; what it cannot exercise is
 * the INVARIANT on {@link resolveDatabaseOptionClassName} — that an unavailable backend never
 * renders as a selected one. `CreateSiteOnboarding.tsx` originally called it with `selected` and
 * `available` set to the same value, so a regression making `available: false, selected: true`
 * return `is-selected` would sail past every rendering assertion in the app while leaving the
 * function one careless call site away from painting Supabase as the chosen database. That call
 * site now derives selection independently through `useCreateSiteDatabase`; availability still
 * wins over selection.
 */

const fakeT = (key: string): string => key;

function entry(name: string): AdminSiteListEntry {
  return { name, dir: `/repo/sites/${name}`, displayName: name, createdAt: "2026-01-01T00:00:00.000Z", active: false };
}

describe("resolveSitesTabId", () => {
  it("returns each known tab id unchanged", () => {
    for (const id of SITES_TAB_IDS) expect(resolveSitesTabId({ tabId: id })).toBe(id);
  });

  it("falls back to the list, not the form, for absent/unknown values", () => {
    expect(resolveSitesTabId({ tabId: null })).toBe("all");
    expect(resolveSitesTabId({ tabId: undefined })).toBe("all");
    expect(resolveSitesTabId({ tabId: "" })).toBe("all");
    // A stale bookmark from an earlier layout, and a plausible near-miss for the real id.
    expect(resolveSitesTabId({ tabId: "create" })).toBe("all");
    expect(resolveSitesTabId({ tabId: "New" })).toBe("all");
    expect(resolveSitesTabId({ tabId: "Export" })).toBe("all");
  });
});

describe("resolveSitesTabs", () => {
  it("is exactly two tabs, All sites first — Export Site and Import Site moved to Import & Export", () => {
    // The shape the owner asked for in words, twice. A pass that reduced this to one entry is what
    // led to the bar being deleted, so the LENGTH is asserted, not just the presence of each id.
    // Export Site / Import Site joined on 2026-10-18 and moved to Import & Export on 2026-10-25 (owner).
    const tabs = resolveSitesTabs({ t: fakeT, listedCount: 0 });
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.id)).toEqual(["all", "new"]);
    expect(tabs.map((tab) => tab.label)).toEqual(["All sites", "New site"]);
    expect(tabs.map((tab) => tab.handle)).toEqual(["sites-tab-all", "sites-tab-new"]);
    expect(tabs.map((tab) => tab.tag)).toEqual([undefined, undefined]);
  });

  it("counts the listed sites on All sites, and puts no count on an action tab", () => {
    const tabs = resolveSitesTabs({ t: fakeT, listedCount: 3 });
    expect(tabs[0].count).toBe(3);
    expect(tabs.slice(1).map((tab) => tab.count)).toEqual([undefined]);
  });
});

describe("resolveSiteDatabaseOptions", () => {
  it("offers all three of Runner's backends, in Runner's order", () => {
    expect(resolveSiteDatabaseOptions({ t: fakeT }).map((option) => option.id)).toEqual(["sqlite", "supabase", "custom"]);
  });

  it("marks exactly one available, and it is the one initSite can actually produce", () => {
    const options = resolveSiteDatabaseOptions({ t: fakeT });
    // Asserting on WHICH is available, not merely that one is: a regression flipping the flags
    // would still leave "exactly one available" true while offering a backend that does not exist.
    expect(options.filter((option) => option.available).map((option) => option.id)).toEqual(["sqlite"]);
  });
});

describe("resolveDatabaseOptionClassName", () => {
  it("marks the available, chosen backend as selected", () => {
    expect(resolveDatabaseOptionClassName({ selected: true, available: true })).toBe("site-db-option is-selected");
  });

  it("leaves an available but unchosen backend unmarked", () => {
    expect(resolveDatabaseOptionClassName({ selected: false, available: true })).toBe("site-db-option");
  });

  it("never paints an unavailable backend as selected, whatever it is asked", () => {
    // Both inputs, including the contradictory one. `is-unavailable` wins outright rather than
    // combining, so no call site can produce a vendor card that looks like the chosen database.
    expect(resolveDatabaseOptionClassName({ selected: false, available: false })).toBe("site-db-option is-unavailable");
    expect(resolveDatabaseOptionClassName({ selected: true, available: false })).toBe("site-db-option is-unavailable");
  });
});

describe("useCreateSiteDatabase", () => {
  it("refuses unavailable choices even when a caller forces their selection handler", () => {
    const { result } = renderHook(() => useCreateSiteDatabase({ t: fakeT }));
    act(() => {
      result.current.options[1].onSelect();
      result.current.options[2].onSelect();
    });
    expect(result.current.options.map((option) => [option.id, option.selected, option.disabled])).toEqual([
      ["sqlite", true, false], ["supabase", false, true], ["custom", false, true],
    ]);
  });
});

describe("useCreateSiteDatabase disclosures", () => {
  function disclosureFields(options: ReturnType<typeof useCreateSiteDatabase>["options"]) {
    return options.map(({ onSelect: _onSelect, ...rest }) => rest);
  }

  it("describes an unavailable backend as disabled, not ready, and without a disclosure", () => {
    const { result } = renderHook(() => useCreateSiteDatabase({ t: fakeT }));
    expect(disclosureFields(result.current.options)[1]).toEqual({
      id: "supabase", title: "Supabase", hint: "Hosted · not for site content yet.", available: false,
      inputId: "site-db-supabase", selected: false, disabled: true, ariaDisabled: true,
      className: "site-db-option is-unavailable",
      statusClassName: "status status-neutral", statusLabel: "Not supported yet",
    });
  });

  it("starts on SQLite, which is ready, selected and has nothing to disclose", () => {
    const { result } = renderHook(() => useCreateSiteDatabase({ t: fakeT }));
    expect(disclosureFields(result.current.options)[0]).toEqual({
      id: "sqlite", title: "SQLite", hint: "Default · created inside this site's own folder", available: true, inputId: "site-db-sqlite", selected: true, disabled: false, ariaDisabled: undefined,
      className: "site-db-option is-selected",
      statusClassName: "status status-ok", statusLabel: "Ready",
    });
  });

});

function snapshotFor(entryName: string, listed: boolean): AdminSitesSnapshot {
  return {
    switchingEnabled: true,
    sites: [entry(entryName)],
    currentSite: { dir: `/repo/sites/${entryName}`, name: entryName, dirOverridden: false, listed },
    persistedSiteName: null,
  };
}

describe("resolveSiteCardTitle", () => {
  it("is the absolute path, which the card carries as its hover tooltip", () => {
    expect(resolveSiteCardTitle(entry("alpha"))).toBe("/repo/sites/alpha");
  });
});

describe("resolveSiteRegistrationBadge", () => {
  it("is null for a normal row, so no badge is rendered", () => {
    expect(resolveSiteRegistrationBadge({ site: entry("alpha"), snapshot: snapshotFor("alpha", true) })).toBeNull();
  });

  it("names the two missing files and what refuses without them, not just 'invalid'", () => {
    const badge = resolveSiteRegistrationBadge({ site: entry("alpha"), snapshot: snapshotFor("alpha", false) });
    expect(badge?.labelKey).toBe("Not initialized");
    // Asserting the tooltip's actual content, not merely that one exists: a badge saying only
    // "Not initialized" reads as a defect rather than a specific, fixable state.
    expect(badge?.titleKey).toContain("config.json");
    expect(badge?.titleKey).toContain(".site-meta.json");
    expect(badge?.titleKey).toContain("tovu serve would refuse it");
  });
});

it("offers a counted Trash tab only to local-management hosts", () => {
  const tabs = resolveSitesTabs({ t: fakeT, listedCount: 2 }, { localManagementEnabled: true, trashCount: 4 });
  expect(tabs.map((tab) => tab.id)).toEqual(["all", "new", "trash"]);
  expect(tabs[2].label).toBe("Trash"); expect(tabs[2].count).toBe(4);
});
