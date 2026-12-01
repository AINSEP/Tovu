import { tokensForCreate } from "@jini-ai/agent-plugins/connect";
import { describe, expect, it } from "vitest";

import type { AdminSiteListEntry, AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { ApiError } from "@/lib/admin-http/request";
import {
  activationOutlook,
  createdTokensNoteKey,
  readSnapshot,
  siteNameErrorKey,
  siteRegistration,
  siteRowState,
  siteRowStateDisplay,
  siteWriteErrorKey,
  sitesInDisplayOrder,
} from "../rules";

/**
 * @file Pure logic for the Sites screen. Every assertion here is about the ONE property that makes
 * this screen honest: a saved activate choice is never reported as a switch that happened.
 */

function siteFixture(overrides: Partial<AdminSiteListEntry> = {}): AdminSiteListEntry {
  return {
    name: "alpha",
    dir: "/repo/sites/alpha",
    displayName: "Alpha",
    createdAt: "2026-01-01T00:00:00.000Z",
    active: false,
    ...overrides,
  };
}

function snapshotFixture(overrides: Partial<AdminSitesSnapshot> = {}): AdminSitesSnapshot {
  return {
    switchingEnabled: true,
    sites: [siteFixture()],
    currentSite: { dir: "/repo/sites/alpha", name: "alpha", dirOverridden: false, listed: true },
    persistedSiteName: null,
    ...overrides,
  };
}

describe("siteRowState", () => {
  it("reports the row whose dir the server actually resolved as serving", () => {
    expect(siteRowState({ site: siteFixture(), snapshot: snapshotFixture() })).toBe("serving");
  });

  it("reports a persisted-but-not-yet-live row as pending-restart, NEVER as serving", () => {
    const snapshot = snapshotFixture({ persistedSiteName: "beta" });
    expect(siteRowState({ site: siteFixture({ name: "beta", dir: "/repo/sites/beta" }), snapshot })).toBe("pending-restart");
  });

  it("reports an untouched row as idle", () => {
    expect(siteRowState({ site: siteFixture({ name: "beta", dir: "/repo/sites/beta" }), snapshot: snapshotFixture() })).toBe("idle");
  });

  it("matches on dir, not name — a same-named folder elsewhere is not what is being served", () => {
    const snapshot = snapshotFixture({
      currentSite: { dir: "/elsewhere/alpha", name: "alpha", dirOverridden: true, listed: false },
    });
    expect(siteRowState({ site: siteFixture(), snapshot })).toBe("idle");
  });

  it("still reports serving when TOVU_SITE_DIR happens to point at a listed row's own directory", () => {
    const snapshot = snapshotFixture({
      currentSite: { dir: "/repo/sites/alpha", name: "alpha", dirOverridden: true, listed: true },
    });
    expect(siteRowState({ site: siteFixture(), snapshot })).toBe("serving");
  });

  it("reports idle, NEVER pending-restart, for the persisted choice when TOVU_SITE_DIR overrides it — the badge must agree with the banner's own 'will not pick it up' warning, not run a second guess", () => {
    const snapshot = snapshotFixture({
      persistedSiteName: "beta",
      currentSite: { dir: "/elsewhere/alpha", name: "alpha", dirOverridden: true, listed: false },
    });
    expect(siteRowState({ site: siteFixture({ name: "beta", dir: "/repo/sites/beta" }), snapshot })).toBe("idle");
  });
});

describe("siteRowState presentation", () => {
  it("never labels a pending row with the serving copy", () => {
    expect(siteRowStateDisplay({ state: "pending-restart" }).labelKey).toBe("Default for next launch");
    expect(siteRowStateDisplay({ state: "serving" }).labelKey).toBe("Serving now");
    expect(siteRowStateDisplay({ state: "idle" }).labelKey).toBe("Not in use");
  });

  it("gives pending a warning tone, not the ok tone that would read as 'switched'", () => {
    expect(siteRowStateDisplay({ state: "pending-restart" }).toneClass).toBe("status-warning");
    expect(siteRowStateDisplay({ state: "serving" }).toneClass).toBe("status-ok");
    expect(siteRowStateDisplay({ state: "idle" }).toneClass).toBe("status-neutral");
  });
});

describe("activationOutlook", () => {
  it("reports none when nothing is persisted", () => {
    expect(activationOutlook(snapshotFixture())).toEqual({ kind: "none" });
  });

  it("reports none when the persisted choice is already the live one — there is nothing to do", () => {
    expect(activationOutlook(snapshotFixture({ persistedSiteName: "alpha" }))).toEqual({ kind: "none" });
  });

  it("reports pending for a persisted choice awaiting a restart", () => {
    expect(activationOutlook(snapshotFixture({ persistedSiteName: "beta" }))).toEqual({ kind: "pending", name: "beta" });
  });

  it("reports pending-ignored when TOVU_SITE_DIR outranks the choice, so the copy cannot promise a switch", () => {
    const snapshot = snapshotFixture({
      persistedSiteName: "beta",
      currentSite: { dir: "/elsewhere/alpha", name: "alpha", dirOverridden: true, listed: false },
    });
    expect(activationOutlook(snapshot)).toEqual({ kind: "pending-ignored", name: "beta" });
  });
});

describe("sitesInDisplayOrder", () => {
  it("puts the served site first, then sorts the rest by name", () => {
    const snapshot = snapshotFixture({
      sites: [
        siteFixture({ name: "zeta", dir: "/repo/sites/zeta" }),
        siteFixture({ name: "alpha", dir: "/repo/sites/alpha" }),
        siteFixture({ name: "beta", dir: "/repo/sites/beta" }),
      ],
      currentSite: { dir: "/repo/sites/zeta", name: "zeta", dirOverridden: false, listed: true },
    });
    expect(sitesInDisplayOrder(snapshot).map((site) => site.name)).toEqual(["zeta", "alpha", "beta"]);
  });

  it("does not mutate the cached array it was handed", () => {
    const snapshot = snapshotFixture({
      sites: [siteFixture({ name: "zeta", dir: "/repo/sites/zeta" }), siteFixture()],
    });
    sitesInDisplayOrder(snapshot);
    expect(snapshot.sites.map((site) => site.name)).toEqual(["zeta", "alpha"]);
  });
});

describe("readSnapshot", () => {
  it("defaults switchingEnabled to FALSE before the first load, so nothing offers a write mid-load", () => {
    expect(readSnapshot({ snapshot: undefined })).toEqual({ sites: [], switchingEnabled: false, outlook: { kind: "none" } });
  });

  it("passes the loaded snapshot's own values through", () => {
    const view = readSnapshot({ snapshot: snapshotFixture({ persistedSiteName: "beta" }) });
    expect(view.switchingEnabled).toBe(true);
    expect(view.outlook).toEqual({ kind: "pending", name: "beta" });
    expect(view.sites).toHaveLength(1);
  });
});

describe("siteNameErrorKey", () => {
  it("accepts a lowercase dashed name", () => {
    expect(siteNameErrorKey({ raw: "my-second-site" })).toBeNull();
  });

  it("rejects an empty or whitespace-only name", () => {
    expect(siteNameErrorKey({ raw: "" })).toBe("Enter a folder name.");
    expect(siteNameErrorKey({ raw: "   " })).toBe("Enter a folder name.");
  });

  it("rejects uppercase, spaces, and path separators", () => {
    expect(siteNameErrorKey({ raw: "Bad Name!" })).toBe("Use lowercase letters, digits, and dashes only.");
    expect(siteNameErrorKey({ raw: "../escape" })).toBe("Use lowercase letters, digits, and dashes only.");
  });

  it("rejects a name over 100 characters", () => {
    expect(siteNameErrorKey({ raw: "a".repeat(101) })).toBe("That name is too long (100 characters maximum).");
    expect(siteNameErrorKey({ raw: "a".repeat(100) })).toBeNull();
  });
});

describe("siteWriteErrorKey", () => {
  it.each([
    ["SITE_LIMIT", "Stop a site before starting another."],
    ["SITE_RUNNING", "Stop this site before moving it to Trash."],
    ["SITE_SERVING", "The serving site cannot be stopped or moved to Trash."],
    ["SITE_NO_SWITCH_TARGET", "No other site is running, so there is nothing to switch to. Start another site first."],
    ["SITE_STOP_FAILED", "The site could not be fully stopped. Try Stop again."],
    ["SITE_START_FAILED", "The site could not start."],
    ["AGENT_PLUGIN_TOKEN_INVALID", "That access token didn't work. Check it, or leave it empty and connect later from chat. No site was created."],
    ["AGENT_PLUGIN_TOKEN_UNSUPPORTED", "That service can't be connected with an access token here. Leave it empty and connect later from chat. No site was created."],
  ])("explains %s with its own recovery guidance", (code, expected) => {
    expect(siteWriteErrorKey({ e: new ApiError({ message: "write refused", status: 409 }, { code }) })).toBe(expected);
  });

  it("translates the capability refusal and the occupied-folder conflict", () => {
    expect(siteWriteErrorKey({ e: new ApiError({ message: "nope", status: 403 }, { code: "SITE_SWITCHING_DISABLED" }) })).toBe(
      "Site switching is turned off on this deployment.",
    );
    expect(siteWriteErrorKey({ e: new ApiError({ message: "nope", status: 409 }, { code: "SITE_ALREADY_EXISTS" }) })).toBe(
      "A folder with that name already exists under sites/.",
    );
  });

  it("defers to the shared fallback for an unrecognised ApiError code", () => {
    expect(siteWriteErrorKey({ e: new ApiError({ message: "boom", status: 500 }, { code: "INTERNAL_ERROR" }) })).toBeNull();
  });

  it("defers to the shared fallback for an ApiError that carries no code", () => {
    expect(siteWriteErrorKey({ e: new ApiError({ message: "boom", status: 502 }) })).toBeNull();
  });

  it("defers to the shared fallback for a failure that is not an ApiError", () => {
    expect(siteWriteErrorKey({ e: new Error("network down") })).toBeNull();
  });

  it("defers to the shared fallback for a code that names an Object.prototype member", () => {
    expect(siteWriteErrorKey({ e: new ApiError({ message: "odd", status: 400 }, { code: "toString" }) })).toBeNull();
  });
});

describe("siteRegistration", () => {
  it("reports the served row as unregistered when currentSite.listed is false", () => {
    // The real state of this repo: `sites/tovu-com` carries neither marker file, so `tovu serve`
    // would refuse it even though this process is serving it.
    const snapshot = snapshotFixture({
      currentSite: { dir: "/repo/sites/alpha", name: "alpha", dirOverridden: false, listed: false },
    });
    expect(siteRegistration({ site: siteFixture(), snapshot })).toBe("unregistered");
  });

  it("reports the served row as registered when currentSite.listed is true", () => {
    expect(siteRegistration({ site: siteFixture(), snapshot: snapshotFixture() })).toBe("registered");
  });

  it("reports a NON-served row as registered even while the served one is not — the flag must not smear across the grid", () => {
    // `listSites` produced this row, which means `readSiteDir` accepted both its marker files.
    // Reading `currentSite.listed` without the `dir` guard would paint every card in the grid with
    // the served folder's state, which is the bug this assertion exists for.
    const snapshot = snapshotFixture({
      currentSite: { dir: "/repo/sites/tovu-com", name: "tovu-com", dirOverridden: false, listed: false },
    });
    expect(siteRegistration({ site: siteFixture({ name: "beta", dir: "/repo/sites/beta" }), snapshot })).toBe("registered");
  });

  it("matches on dir, not name, so a TOVU_SITE_DIR override pointing elsewhere does not flag the same-named row", () => {
    const snapshot = snapshotFixture({
      currentSite: { dir: "/elsewhere/alpha", name: "alpha", dirOverridden: true, listed: false },
    });
    expect(siteRegistration({ site: siteFixture(), snapshot })).toBe("registered");
  });
});

describe("tokensForCreate", () => {
  it("trims each typed token and drops the blank ones", () => {
    expect(tokensForCreate({ values: { github: "  ghp_x  ", notion: "   " } })).toEqual({ github: "ghp_x" });
  });

  it("returns undefined when nothing was typed, so the create body is unchanged", () => {
    expect(tokensForCreate({ values: { github: "" } })).toBeUndefined();
  });
});

describe("createdTokensNoteKey", () => {
  it.each([
    ["saved", "will connect when this site first starts."],
    ["failed", "couldn't be saved. Open the site and ask the assistant to connect it."],
  ] as const)("explains a %s token outcome", (status, expected) => {
    expect(createdTokensNoteKey({ status: status })).toBe(expected);
  });

  it.each(["none", undefined] as const)("says nothing for a %s token outcome", (status) => {
    expect(createdTokensNoteKey({ status: status })).toBeNull();
  });
});
