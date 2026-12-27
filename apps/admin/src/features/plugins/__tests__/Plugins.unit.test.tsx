import { adminFailureChannel } from "@/lib/admin-failure-channel";
import { Plugins as HostPlugins } from "../Plugins";
import { HOST_PLUGIN_SCREEN } from "./plugin-host-deps";
import { act, fireEvent, render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Plugins } from "@jini-ai/admin/screens/plugins/Plugins";
import type { PluginsController } from "@jini-ai/admin/screens/plugins/hooks/use-plugins.hooks";
import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";

/**
 * @file `Plugins` screen — SPEC-005 REQ-12..18, AC-18..26, EC-11 (ui.spec.md), rebuilt onto the
 * row-based, tabbed (Installed/Downloaded/Marketplace) shape (2026-09-09). This rewrite REPLACES
 * the plain-`DataTable` version of this suite rather than deleting its coverage: every assertion
 * below carries forward the same requirement, adapted to where that fact now lives.
 *
 * What moved and why:
 *  - `role="table"`/`"row"` -> `role="tablist"`/`"tab"` for the tab bar, `role="listitem"` for a
 *    plugin row (a `<ul>` of `PluginRow`, not a table) — same adaptation
 *    `AgentPlugins.unit.test.tsx` made for its own sibling redesign the same night.
 *  - The single unified list split into Installed (`enabled: true` only, until owner 2026-10-25:
 *    now every installed plugin, on or off) and Downloaded (unfiltered) tabs. AC-18's "every record, in API order" now applies to Downloaded specifically
 *    — Installed's own scope is a NEW assertion, not a renamed old one.
 *  - Quarantine (`automatic plugin quarantine`) and per-row `errors[]` (AC-24) moved from
 *    always-visible `DataTable` columns into the row's own expander — those tests now expand the
 *    row first.
 *  - The tier badge (AC-26) moved into the row's plain-text subline (`source · access · status`, in
 *    words since Jini 0.7.48, e.g. "Installed on this site · Runs no code · No problems found") —
 *    asserted as that exact string instead of a separate `<span>`.
 *  - AC-19 ("activating Enable on a valid, disabled plugin") is NO LONGER REACHABLE through this
 *    screen's rendered UI: Installed only ever shows `enabled: true` rows (so its toggle only ever
 *    reads "Disable"), and Downloaded's own action slot is Remove, not a toggle (owner's explicit,
 *    repeated instruction — Downloaded showing the same switch as Installed was called out as
 *    redundant). The underlying `onToggleEnabled(plugin, {enabled:true})` codepath is unchanged and
 *    still directly covered in `use-plugins.hooks.unit.test.ts`; AC-19/AC-20/EC-11 below are
 *    redirected to the Disable direction, which IS still reachable (Installed's own toggle). This is
 *    a genuine screen-capability gap worth the owner's attention, not something silently patched
 *    around here — flagged in the handoff, not hidden by rewriting the scenario to look unchanged.
 *    (2026-10-25: reachable again — Installed now lists switched-off rows with their Enable; see
 *    "Installed tab scope" below.)
 *  - AC-21's "invisible toggle" branch (`pluginToggleControl`'s `visible: false` case, for an
 *    invalid+disabled plugin) is now unreachable via Installed-tab-only rendering (Installed
 *    pre-filters to `enabled: true`, which alone satisfies `pluginToggleControl`'s visibility
 *    condition). Covered instead by a direct function invocation in `plugins-rules.unit.test.ts`,
 *    per this workspace's "unreachable branch: delete vs. direct-invoke test" convention.
 *
 * New coverage this rewrite adds (not present in the pre-split suite): tab order/default, the
 * row-action split itself, the Remove confirm dialog gating the real `DELETE`, a built-in plugin's
 * honestly-disabled Remove, and `?tab=` deep-linking.
 */

const AC11_PLUGINS_RESPONSE = {
  plugins: [
    { id: "word-count", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] },
    {
      id: "invalid-site-plugin",
      name: "Invalid Site Plugin",
      version: "1.0.0",
      source: "site",
      tier: "tier-3",
      status: "invalid",
      enabled: false,
      quarantine: null,
      errors: [{ code: "HOOK_UNKNOWN", file: "tovu.plugin.json", message: "attaches to an undeclared hook point" }],
    },
    { id: "valid-site-plugin", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `Plugins` also calls `useAdminLocale()` (real `fetch`, not this screen's own concern), which
  // would otherwise consume one of this file's strictly-ordered `mockResolvedValueOnce` slots and
  // shift every later assertion by one call. Routed to a fixed default-locale response outside
  // `fetchMock`'s own call queue, so `fetchMock.mock.calls` still holds exactly this screen's own
  // requests, in the order each test already expects.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return fetchMock(url, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  // `navigate()` drives real `history.pushState` — same cleanup convention `Security.unit.test.tsx`
  // uses, so one test's tab click never leaks into the next.
  window.history.replaceState(null, "", "/");
});

describe("tabs: Installed, Downloaded, Add a plugin, Marketplace, in that order, Installed active by default", () => {
  it("renders exactly those four tabs in that order, with Installed selected", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    const tablist = await screen.findByRole("tablist");
    const tabs = within(tablist).getAllByRole("tab");
    // This response carries no `installSources` — a hosted server — so Add is greyed out and tagged
    // "Soon" (owner, 2026-10-17); Marketplace is tagged "Soon" everywhere but stays clickable.
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Installed", "Downloaded", "Add a pluginSoon", "MarketplaceSoon"]);
    expect(within(tablist).getByRole("tab", { name: "Installed" })).toHaveAttribute("aria-selected", "true");
    expect(within(tablist).getByRole("tab", { name: /^Add a plugin/ })).toBeDisabled();
    expect(within(tablist).getByRole("tab", { name: /^Marketplace/ })).not.toBeDisabled();
  });

  it("on a server that refuses local installs, ?tab=add falls back to Installed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="add" />);

    const tablist = await screen.findByRole("tablist");
    expect(within(tablist).getByRole("tab", { name: "Installed" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("listitem", { name: "Word Count" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Add a plugin" })).not.toBeInTheDocument();
  });
});

describe("Installed tab scope: every installed plugin, on or off (owner 2026-10-25)", () => {
  it("lists the switched-off rows too, each off-but-valid one with its own Enable", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    await screen.findByRole("tablist");
    expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("aria-label"))).toEqual(["Word Count", "Invalid Site Plugin", "Valid Site Plugin"]);
    expect(within(screen.getByRole("listitem", { name: "Valid Site Plugin" })).getByRole("button", { name: "Enable Valid Site Plugin" })).toBeEnabled();
    expect(within(screen.getByRole("listitem", { name: "Word Count" })).getByRole("button", { name: "Disable Word Count" })).toBeEnabled();
  });

  it("?plugin=<id> scrolls to that row, focuses its summary and highlights it; no other row", async () => {
    // jsdom has no layout, so no `scrollIntoView`; stub it for this test only.
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
      render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="installed" focusPluginId="valid-site-plugin" />);

      const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
      expect(row).toHaveAttribute("data-focused", "true");
      expect(screen.getByRole("listitem", { name: "Word Count" })).not.toHaveAttribute("data-focused");
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0]).toBe(row);
      expect(document.activeElement).toBe(row.querySelector(".jini-plugin-row-summary"));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe("REQ-12/AC-18: Downloaded tab renders every PLUGINS_LIST record, unfiltered, in API order", () => {
  it("renders exactly 3 rows in the order the endpoint returns them (TB-01, no client re-sort)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    // `tabId="downloaded"` rather than clicking the tab: `Plugins`'s active tab is a CONTROLLED prop
    // sourced from the URL (`panels.tsx`'s `ctx.query.get("tab")`) — clicking a tab in production
    // calls `navigate()` and the app's router re-invokes `render(ctx)` with the new query, but a
    // bare `render(<Plugins />)` in a unit test has no such router wrapping it, so a click alone
    // never changes which tab this component itself thinks is active. `Security.unit.test.tsx`'s
    // own suite draws the identical line: its click test asserts only `window.location`, and its
    // per-tab content tests render fresh with a `tabId` prop instead of clicking through.
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Word Count")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Invalid Site Plugin")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Valid Site Plugin")).toBeInTheDocument();
  });
});

describe("row-action split: Installed carries the toggle, Downloaded carries Remove on every row plus Enable on a disabled row", () => {
  it("Installed's row shows the Enable/Disable toggle and no Remove/Enable action", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    const row = await screen.findByRole("listitem", { name: "Word Count" });
    expect(within(row).getByRole("button", { name: "Disable Word Count" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /^Enable/ })).not.toBeInTheDocument();
  });

  // PLUGIN_UNINSTALL refuses an enabled plugin (`PLUGIN_ENABLED`), so an enabled row's Remove can
  // never succeed. It stays visible but disabled, and says what to do instead (2026-09-13 fix: before
  // it, Remove showed ONLY on enabled rows, so every Remove click failed).
  it("Downloaded's row for an ENABLED plugin shows a disabled Remove that says to turn it off first, and no Enable", async () => {
    const response = {
      plugins: [
        { id: "site-plugin-enabled", name: "Site Plugin Enabled", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] },
      ],
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Site Plugin Enabled" });
    const removeBtn = within(row).getByRole("button", { name: "Remove Site Plugin Enabled — unavailable" });
    expect(removeBtn).toBeDisabled();
    expect(removeBtn).toHaveAccessibleDescription("Turn a plugin off on Installed before removing it.");
    expect(within(row).queryByRole("button", { name: /^Enable/ })).not.toBeInTheDocument();
  });

  it("Downloaded's row for a DISABLED site plugin shows Enable and a usable Remove", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    // "Valid Site Plugin" is enabled: false in the fixture.
    const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
    expect(within(row).getByRole("button", { name: "Enable Valid Site Plugin" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Remove Valid Site Plugin" })).toBeEnabled();
  });

  it("shows a refused plugin load on the screen without also raising a page failure", async () => {
    adminFailureChannel.reset();
    try {
      const user = userEvent.setup();
      const reason = "plugin 'valid-site-plugin' failed to load (PLUGIN_SETUP_FAILED)";
      fetchMock
        .mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({
          error: reason, code: "PLUGIN_LOAD_FAILED", details: { reason: "PLUGIN_SETUP_FAILED" },
        }, 500))
        // A refused write refreshes the list because the server may have applied part of the change.
        .mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));

      render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);
      await user.click(await screen.findByRole("button", { name: "Enable Valid Site Plugin" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(reason);
      expect(screen.getByRole("button", { name: "Enable Valid Site Plugin" })).toBeEnabled();
      expect(adminFailureChannel.getSnapshot()).toBeNull();
    } finally {
      adminFailureChannel.reset();
    }
  });

  it("clicking Enable on a disabled Downloaded row PATCHes {enabled:true} directly, with no confirm dialog", async () => {
    const user = userEvent.setup();
    const listUrl = "/api/admin/v1/workspaces/workspace-local/plugins";
    const patchUrl = `${listUrl}/valid-site-plugin`;
    fetchMock
      .mockImplementation(() => { throw new Error("unexpected plugin request"); })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(listUrl);
        expect(init?.method ?? "GET").toBe("GET");
        return Promise.resolve(jsonResponse(AC11_PLUGINS_RESPONSE));
      })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(patchUrl);
        expect(init?.method).toBe("PATCH");
        return Promise.resolve(jsonResponse({ plugin: { id: "valid-site-plugin", version: "1.0.0", enabled: true, updatedAt: "now" }, changeSetId: "cs-2" }));
      })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(listUrl);
        expect(init?.method ?? "GET").toBe("GET");
        return Promise.resolve(jsonResponse({ plugins: AC11_PLUGINS_RESPONSE.plugins.map((p) => (p.id === "valid-site-plugin" ? { ...p, enabled: true } : p)) }));
      });

    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);
    const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
    const button = within(row).getByRole("button", { name: "Enable Valid Site Plugin" });

    await user.click(button);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(patchCall).toBeTruthy();
    expect(String(patchCall![0])).toBe(patchUrl);
    expect(JSON.parse(String(patchCall![1].body))).toEqual({ enabled: true });

    // Once it's on, the re-fetched row drops Enable, and its Remove turns unavailable: PLUGIN_UNINSTALL
    // refuses an enabled plugin.
    await waitFor(() => {
      expect(within(screen.getByRole("listitem", { name: "Valid Site Plugin" })).getByRole("button", { name: "Remove Valid Site Plugin — unavailable" })).toBeDisabled();
    });
    expect(within(screen.getByRole("listitem", { name: "Valid Site Plugin" })).queryByRole("button", { name: /^Enable/ })).not.toBeInTheDocument();
  });
});

describe("REQ-15/AC-23: loading and error states", () => {
  it("shows a loading notice while the initial fetch is in flight, no tabs yet", async () => {
    fetchMock.mockImplementation(() => new Promise(() => {})); // never resolves
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);
    expect(await screen.findByText(/loading plugins/i)).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("shows an error notice instead of any tab when the initial fetch rejects, with no partial/stale data", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Plugin list unavailable." }, 409));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    // Jini 0.7.47 draws a failed read as what failed, the server's reason and Try again.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load plugins.");
    const reason = within(alert).getByText("Plugin list unavailable.", { exact: true });
    expect(reason).toHaveClass("jini-load-failure-detail");
    expect(reason).toHaveTextContent(/^Plugin list unavailable\.$/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });
});

describe("empty states", () => {
  it("REQ-14/AC-22: Downloaded shows its own empty-state notice instead of an empty list when zero plugins are returned", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ plugins: [] }));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    expect(await screen.findByText(/no plugins installed/i)).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("Installed shows its own honest empty note when no plugin is installed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ plugins: [] }));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    expect(await screen.findByText(/no plugins installed/i)).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("Installed still lists every plugin when none is switched on", async () => {
    const allDisabled = { plugins: AC11_PLUGINS_RESPONSE.plugins.map((p) => ({ ...p, enabled: false })) };
    fetchMock.mockResolvedValueOnce(jsonResponse(allDisabled));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    expect(await screen.findAllByRole("listitem")).toHaveLength(3);
  });
});

describe("REQ-16/AC-24: per-row inline error display, now inside the row's own expander", () => {
  it("an invalid plugin's own errors[] (code + message) are hidden until the row is expanded, then shown", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Invalid Site Plugin" });
    expect(within(row).getByText(/HOOK_UNKNOWN/)).not.toBeVisible();

    await user.click(within(row).getByRole("button", { name: /^Invalid Site Plugin/ }));
    expect(within(row).getByText(/HOOK_UNKNOWN/)).toBeVisible();
    expect(within(row).getByText(/attaches to an undeclared hook point/)).toBeVisible();

    // A valid row's errors[] is empty — nothing should render for it.
    const validRow = screen.getByRole("listitem", { name: "Valid Site Plugin" });
    expect(within(validRow).queryByText(/HOOK_UNKNOWN/)).not.toBeInTheDocument();
  });
});

describe("PL-2 (mobile catalog 2026-10-06): a healthy plugin's expander is not empty", () => {
  it("shows the plugin's id, source, access and status when it has no problems to report", async () => {
    // Regression target: the detail panel rendered only quarantine/conflicts/errors, so expanding a
    // healthy row rotated the chevron over an empty box.
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Word Count" });
    await user.click(within(row).getByRole("button", { name: /^Word Count/ }));

    const detail = within(row).getByRole("group", { name: "Plugin details" });
    expect(detail).toBeVisible();
    expect(within(detail).getByText("word-count")).toBeVisible();
    expect(within(detail).getByText("Built in — ships with Tovu")).toBeVisible();
    expect(within(detail).getByText("This plugin runs code with full access to this computer and every site on it.")).toBeVisible();
    expect(within(detail).getByText("No problems found")).toBeVisible();
    expect(within(detail).getByText("On in this workspace")).toBeVisible();
  });
});

describe("automatic plugin quarantine", () => {
  it("shows the durable reason/count inside the row's expander", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        plugins: AC11_PLUGINS_RESPONSE.plugins.map((plugin) =>
          plugin.id === "word-count"
            ? {
                ...plugin,
                enabled: false,
                quarantine: {
                  at: "2026-08-12T12:00:00.000Z",
                  reason: "plugin 'word-count' content.entry.beforeSave filter failed: save blocker",
                  consecutiveFailures: 3,
                },
              }
            : plugin,
        ),
      }),
    );

    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);
    const row = await screen.findByRole("listitem", { name: "Word Count" });
    await user.click(within(row).getByRole("button", { name: /^Word Count/ }));

    expect(within(row).getByText("Quarantined after 3 consecutive failures")).toBeVisible();
    expect(within(row).getByText(/save blocker/)).toBeVisible();
    // Word Count is now quarantined AND disabled: it no longer appears on Installed (enabled-only).
    // Downloaded's row-state split (2026-09-10 fix) gives a disabled row Enable regardless of
    // `source` — unlike Remove, re-enabling isn't destructive, so a built-in row gets the same
    // direct control a site-sourced one would. This is the re-enable path that was previously
    // entirely missing for a quarantined plugin. Remove stays on every Downloaded row (2026-09-13),
    // but a built-in's is unavailable whether or not it is on.
    expect(within(row).getByRole("button", { name: "Enable Word Count" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Remove Word Count — unavailable" })).toBeDisabled();
  });
});

describe("plugin name conflicts (2026-10-04): conflicts[] and the boot quarantine inside the row's expander", () => {
  it("lists what turning a plugin on would clash with, and says a boot-quarantined plugin was turned off automatically", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        plugins: AC11_PLUGINS_RESPONSE.plugins.map((plugin) =>
          plugin.id === "valid-site-plugin"
            ? {
                ...plugin,
                quarantine: {
                  at: "2026-10-04T12:00:00.000Z",
                  reason: "Turned off at startup because it claims things already in use: tool 'seo_audit' is provided by plugin 'word-count' (Word Count).",
                  consecutiveFailures: 0,
                },
                conflicts: [
                  { kind: "tool", key: "seo_audit", heldBy: "word-count", heldByName: "Word Count", heldKey: "seo_audit" },
                  { kind: "route", key: "GET /api/seo", heldBy: "core", heldByName: "Tovu core", heldKey: "/api/*" },
                ],
              }
            : { ...plugin, conflicts: [], errors: plugin.errors.map((error) => ({ ...error, file: null })) },
        ),
      }),
    );

    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);
    const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
    // An error with no file still renders (its React key falls back to an empty file part).
    expect(within(screen.getByRole("listitem", { name: "Invalid Site Plugin" })).getByText("HOOK_UNKNOWN")).toBeInTheDocument();
    expect(within(row).getByText('Tool "seo_audit" is already used by Word Count.')).not.toBeVisible();

    await user.click(within(row).getByRole("button", { name: /^Valid Site Plugin/ }));
    expect(within(row).getByText("Turned off automatically")).toBeVisible();
    expect(within(row).queryByText(/Quarantined after 0/)).not.toBeInTheDocument();
    expect(within(row).getByText("Names already in use — turn the other plugin off first:")).toBeVisible();
    expect(within(row).getByText('Tool "seo_audit" is already used by Word Count.')).toBeVisible();
    expect(within(row).getByText('Route "GET /api/seo" is reserved by Tovu ("/api/*").')).toBeVisible();

    // An empty conflicts[] renders nothing — no heading asserting a check found none.
    const clearRow = screen.getByRole("listitem", { name: "Word Count" });
    expect(within(clearRow).queryByText(/Names already in use/)).not.toBeInTheDocument();
  });
});

describe("REQ-18/AC-26: row subline shows source · access · status in plain words, from that record's own fields", () => {
  it("each row's subline reflects that record's own source/tier/status", async () => {
    const response = {
      plugins: [
        { id: "tier-one-plugin", name: "Tier One Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] },
        { id: "tier-two-plugin", name: "Tier Two Plugin", version: "1.0.0", source: "site", tier: "tier-2", status: "invalid", enabled: false, quarantine: null, errors: [], conflicts: [] },
        { id: "word-count", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] },
      ],
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    await screen.findAllByRole("listitem");
    expect(within(screen.getByRole("listitem", { name: "Tier One Plugin" })).getByText("Installed on this site · Runs no code · No problems found")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Tier Two Plugin" })).getByText("Installed on this site · Runs with limited access · Invalid — see the errors below")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Word Count" })).getByText("Built in — ships with Tovu · Runs with full access · No problems found")).toBeInTheDocument();
  });
});

describe("REQ-13/AC-19/AC-20/EC-11: Installed's toggle interaction — Disable direction (written when Installed listed only enabled rows; Enable is covered above)", () => {
  it("activating Disable on Word Count PATCHes {enabled:false}, shows in-flight, re-fetches, and the row stays on Installed as off", async () => {
    const user = userEvent.setup();
    let resolvePatch!: (value: Response) => void;
    const patchPromise = new Promise<Response>((resolve) => { resolvePatch = resolve; });
    const listUrl = "/api/admin/v1/workspaces/workspace-local/plugins";
    const patchUrl = `${listUrl}/word-count`;
    fetchMock
      .mockImplementation(() => { throw new Error("unexpected plugin request"); })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(listUrl);
        expect(init?.method ?? "GET").toBe("GET");
        return Promise.resolve(jsonResponse(AC11_PLUGINS_RESPONSE));
      })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(patchUrl);
        expect(init?.method).toBe("PATCH");
        return patchPromise;
      })
      .mockImplementationOnce((url, init) => {
        expect(String(url)).toBe(listUrl);
        expect(init?.method ?? "GET").toBe("GET");
        return Promise.resolve(jsonResponse({ plugins: AC11_PLUGINS_RESPONSE.plugins.map((p) => (p.id === "word-count" ? { ...p, enabled: false } : p)) }));
      });

    render(<Plugins {...HOST_PLUGIN_SCREEN} />);
    const row = await screen.findByRole("listitem", { name: "Word Count" });
    const button = within(row).getByRole("button", { name: "Disable Word Count" });

    await user.click(button);

    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(patchCall).toBeTruthy();
    expect(String(patchCall![0])).toBe(patchUrl);
    expect(JSON.parse(String(patchCall![1].body))).toEqual({ enabled: false });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(/^…$/);
    expect(screen.getByRole("listitem", { name: "Word Count" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolvePatch(jsonResponse({ plugin: { id: "word-count", version: "1.0.0", enabled: false, updatedAt: "now" }, changeSetId: "cs-1" }));
    });

    await waitFor(() => {
      expect(within(screen.getByRole("listitem", { name: "Word Count" })).getByRole("button", { name: "Enable Word Count" })).toBeEnabled();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]![0])).toBe(listUrl);
  });

  it("a non-2xx PATCH response shows an error, leaves the row on Installed unchanged, and returns the control to normal (re-clickable)", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE))
      .mockResolvedValueOnce(jsonResponse({ error: "This plugin failed validation and cannot be enabled.", code: "PLUGIN_INVALID" }, 422));

    render(<Plugins {...HOST_PLUGIN_SCREEN} />);
    const row = await screen.findByRole("listitem", { name: "Word Count" });
    const button = within(row).getByRole("button", { name: "Disable Word Count" });

    await user.click(button);

    expect(await screen.findByText(/failed validation and cannot be enabled/i)).toBeInTheDocument();

    const stillRow = screen.getByRole("listitem", { name: "Word Count" });
    const stillButton = within(stillRow).getByRole("button", { name: "Disable Word Count" });
    expect(stillButton).toBeInTheDocument();
    expect(stillButton).not.toBeDisabled();
  });

  it("EC-11: a second click on the same row's toggle before the first request resolves does not send a second PATCH", async () => {
    const user = userEvent.setup();
    let resolvePatch!: (value: Response) => void;
    const patchPromise = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });

    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE)).mockImplementationOnce(() => patchPromise);

    render(<Plugins {...HOST_PLUGIN_SCREEN} />);
    const row = await screen.findByRole("listitem", { name: "Word Count" });
    const button = within(row).getByRole("button", { name: "Disable Word Count" });

    await user.click(button);
    await user.click(button); // must be a no-op — the button is now disabled/in-flight

    const patchCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]![1]?.headers as Record<string, string> | undefined).not.toHaveProperty("Idempotency-Key");

    resolvePatch(jsonResponse({ plugin: { id: "word-count", version: "1.0.0", enabled: false, updatedAt: "now" }, changeSetId: "cs-1" }));
  });
});

describe("Downloaded tab: Remove is gated behind a confirm dialog before the real DELETE call fires", () => {
  // Remove is usable only on a DISABLED site row — the one case PLUGIN_UNINSTALL accepts — which is
  // exactly the base AC11 fixture's "Valid Site Plugin".
  it("opens a confirm dialog naming the plugin and does not call DELETE until Confirm is pressed", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
    await user.click(within(row).getByRole("button", { name: "Remove Valid Site Plugin" }));

    const dialog = screen.getByRole("dialog", { name: 'Move "Valid Site Plugin" to trash?' });
    expect(within(dialog).getByText(/all workspaces on this site/)).toBeInTheDocument();
    expect(within(dialog).getByText(/restore it from the Trash for 60 days/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ pluginId: "valid-site-plugin", trashed: true }))
      .mockResolvedValueOnce(jsonResponse({ plugins: AC11_PLUGINS_RESPONSE.plugins.filter((p) => p.id !== "valid-site-plugin") }));

    await user.click(within(dialog).getByRole("button", { name: "Move to trash" }));

    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
      expect(deleteCall).toBeTruthy();
      expect(String(deleteCall![0])).toContain("/plugins/valid-site-plugin");
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("listitem", { name: "Valid Site Plugin" })).not.toBeInTheDocument());
  });

  it("Cancel closes the dialog without ever calling DELETE", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Valid Site Plugin" });
    await user.click(within(row).getByRole("button", { name: "Remove Valid Site Plugin" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    // The row itself is untouched.
    expect(screen.getByRole("listitem", { name: "Valid Site Plugin" })).toBeInTheDocument();
  });

  it("a built-in plugin's Remove is honestly disabled, with the reason reaching the accessibility tree", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const row = await screen.findByRole("listitem", { name: "Word Count" });
    const removeBtn = within(row).getByRole("button", { name: "Remove Word Count — unavailable" });

    expect(removeBtn).toBeDisabled();
    // A disabled control is not focusable, so the WHY has to reach the accessibility tree some
    // other way — a described-by pointing at the section's own visible note.
    expect(removeBtn).toHaveAccessibleDescription(/ship with Tovu itself/);
  });
});

describe("?tab= deep-linking (ADR-063's shared idiom, same as Security.tsx/Database.tsx)", () => {
  it("falls back to Installed for an absent or unrecognized ?tab= value", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="not-a-real-tab" />);
    expect(await screen.findByRole("tab", { name: "Installed" })).toHaveAttribute("aria-selected", "true");
  });

  it("selects the tab named by a recognized ?tab= value", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);
    expect(await screen.findByRole("tab", { name: "Downloaded" })).toHaveAttribute("aria-selected", "true");
  });

  it("switching tabs calls navigate with the right query string", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    await user.click(await screen.findByRole("tab", { name: "Downloaded" }));
    expect(window.location.pathname).toBe("/admin/addons/plugins");
    expect(window.location.search).toBe("?tab=downloaded");
  });
});

describe("each tab renders only its own panel (characterization)", () => {
  it("Marketplace shows its designed empty state, with no plugin rows and no other tab's copy", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="marketplace" />);

    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent("Nothing to browse yet");
    expect(note).toHaveTextContent("Install a plugin by placing its files in this site's plugin install directory.");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.queryByText(/Built-in plugins ship with Tovu itself/)).not.toBeInTheDocument();
    expect(screen.queryByText(/no plugins are enabled for this site/i)).not.toBeInTheDocument();
  });

  it("Installed shows neither Downloaded's built-in note nor Marketplace's empty state", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    await screen.findByRole("listitem", { name: "Word Count" });
    expect(screen.queryByText(/Built-in plugins ship with Tovu itself/)).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing to browse yet")).not.toBeInTheDocument();
  });

  it("Downloaded's built-in note accompanies only a non-empty list", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ plugins: [] }));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    expect(await screen.findByText(/no plugins installed/i)).toBeInTheDocument();
    expect(screen.queryByText(/Built-in plugins ship with Tovu itself/)).not.toBeInTheDocument();
  });
});

describe("package-files viewer: a row's eye button opens it (characterization)", () => {
  it("opens the viewer named for the plugin, selects another file, and closes", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE)).mockResolvedValueOnce(
      jsonResponse({
        pluginId: "word-count",
        source: "built-in",
        files: [
          { relativePath: "tovu.plugin.json", sizeBytes: 2, content: "{}", omitted: null },
          { relativePath: "index.mjs", sizeBytes: 18, content: "export default {};", omitted: null },
        ],
        truncated: false,
        limits: { maxFiles: 200, maxEntries: 2000, maxFileBytes: 524288, maxTotalBytes: 4194304 },
      }),
    );
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    const row = await screen.findByRole("listitem", { name: "Word Count" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Inspect package files — Word Count" }));

    const dialog = await screen.findByRole("dialog", { name: /Word Count package files/ });
    expect(String(fetchMock.mock.calls[1]![0])).toContain("/plugins/word-count/files");
    const nav = await within(dialog).findByRole("navigation", { name: "Package files" });
    // Opens on the tree's top file row, not the listing's first entry.
    expect(within(dialog).getByRole("heading", { name: "index.mjs" })).toBeInTheDocument();
    await user.click(within(nav).getByRole("treeitem", { name: "tovu.plugin.json" }));
    expect(within(dialog).getByRole("heading", { name: "tovu.plugin.json" })).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: /close/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("Accessibility (React Component Testing Policy)", () => {
  it("the plugin list renders as a semantic list with an accessible toggle button per row", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} />);

    const row = await screen.findByRole("listitem", { name: "Word Count" });
    expect(within(row).getByRole("button", { name: /disable/i })).toBeInTheDocument();
  });

  it("the row's subline is visible text, not color alone — status is always rendered as text", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(AC11_PLUGINS_RESPONSE));
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId="downloaded" />);

    const invalidRow = await screen.findByRole("listitem", { name: "Invalid Site Plugin" });
    // The (collapsed) detail panel repeats the id `invalid-site-plugin` — the assertion is about the
    // always-visible subline, so the panel is excluded.
    expect(within(invalidRow).getByText(/Invalid — see the errors below/, { ignore: ".jini-plugin-row-detail *" })).toBeVisible();
  });
});

/**
 * X1 (2026-09-20 platform review): `use-plugins.hooks.ts`'s `reload()` has no generation guard, and
 * `Plugins.tsx`'s fatal `if (error) return …` does not distinguish "never loaded" (the REQ-15/AC-23
 * suite above, still correct) from "loaded once, then a background reload failed" — a transient
 * failure of the post-toggle re-fetch used to replace the whole populated screen (tabs, rows,
 * dialogs) with an error that nothing ever cleared. Driven through the `usePluginsHook` DI seam with
 * a full `PluginsController` stub, same shape as `AgentPlugins.unit.test.tsx`'s `fakeController` —
 * this is a component-rendering fact ("what does the screen show for THIS controller state"), not a
 * `usePlugins` load/toggle behavior, which stays in `use-plugins.hooks.unit.test.ts`.
 */
const WORD_COUNT_PLUGIN: AdminPluginDto = { id: "word-count", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] };

function fakePluginsController(overrides: Partial<PluginsController> = {}): PluginsController {
  return {
    plugins: [WORD_COUNT_PLUGIN],
    error: null,
    rowError: null,
    rowSavingId: null,
    onToggleEnabled: async () => {},
    onRemovePlugin: async () => {},
    expandedIds: new Set<string>(),
    onToggleExpanded: () => {},
    inspectedPlugin: null,
    onInspectPlugin: () => {},
    onCloseInspector: () => {},
    settingsPlugin: null,
    onOpenSettings: () => {},
    onCloseSettings: () => {},
    onSettingsSaved: () => {},
    settingsNotice: null,
    dismissSettingsNotice: () => {},
    pendingRemovePlugin: null,
    onRequestRemove: () => {},
    onConfirmRemove: () => {},
    onCancelRemove: () => {},
    t: (key: string) => key,
    locale: "en",
    ...overrides,
  };
}

function renderPluginsWithController(overrides: Partial<PluginsController> = {}) {
  function useFakePlugins(): PluginsController {
    return fakePluginsController(overrides);
  }
  return render(<Plugins {...HOST_PLUGIN_SCREEN} hooks={{ ...HOST_PLUGIN_SCREEN.hooks, usePluginsHook: useFakePlugins }} />);
}

describe("X1: a refresh failure after load keeps the tabs and rows", () => {
  it("keeps the tab bar and the already-loaded row visible, and still shows the error as an alert", () => {
    renderPluginsWithController({ plugins: [WORD_COUNT_PLUGIN], error: "failed to load plugins" });

    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: "Word Count" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("failed to load plugins");
  });
});

describe("provider settings saved notice (injected controller)", () => {
  it("shows the controller's notice as a status toast; its X dismisses it", () => {
    const dismissSettingsNotice = vi.fn();
    renderPluginsWithController({ settingsNotice: "PostHog settings saved", dismissSettingsNotice });
    expect(screen.getByRole("status")).toHaveTextContent("PostHog settings saved");
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(dismissSettingsNotice).toHaveBeenCalled();
  });
});

describe("row expanders and tab edge states (injected controller)", () => {
  function renderTab(tabId: string, overrides: Partial<PluginsController> = {}) {
    const controller = fakePluginsController(overrides);
    render(<Plugins {...HOST_PLUGIN_SCREEN} tabId={tabId} hooks={{ ...HOST_PLUGIN_SCREEN.hooks, usePluginsHook: () => controller }} />);
    return controller;
  }

  it.each(["installed", "downloaded"])("the %s row's expander asks the controller to toggle that row", (tabId) => {
    const onToggleExpanded = vi.fn();
    renderTab(tabId, { onToggleExpanded });
    const row = screen.getByRole("listitem", { name: "Word Count" });
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    expect(onToggleExpanded).toHaveBeenCalledWith({ id: "word-count" });
  });

  it("Marketplace drops the install-directory hint when this server accepts folder installs", () => {
    renderTab("marketplace", { canInstallFolder: true });
    expect(screen.getByRole("note")).toHaveTextContent("Nothing to browse yet");
    expect(screen.queryByText("Install a plugin by placing its files in this site's plugin install directory.")).not.toBeInTheDocument();
  });

  it.each(["installed", "downloaded"])("the %s row's package-files button opens that plugin's inspector", (tabId) => {
    const onInspectPlugin = vi.fn();
    renderTab(tabId, { onInspectPlugin });
    fireEvent.click(screen.getByRole("button", { name: "Inspect package files — Word Count" }));
    expect(onInspectPlugin).toHaveBeenCalledWith("word-count");
  });

  it("Add shows no install card when the controller carries no install flow", () => {
    renderTab("add", { canInstallFolder: true, install: undefined });
    expect(screen.getByRole("tab", { name: /Add a plugin/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Upload a .zip or a folder")).not.toBeInTheDocument();
  });
});

it("replaces the current location when switching production Plugin tabs", async () => {
  // Avoid adding a second history entry for a tab change.
  window.history.replaceState(null, "", "/admin/addons/plugins?tab=installed");
  const entriesBefore = window.history.length;
  fetchMock.mockResolvedValue(jsonResponse(AC11_PLUGINS_RESPONSE));
  const user = userEvent.setup();
  render(<HostPlugins tabId="installed" />);
  expect(await screen.findByRole("listitem", { name: "Word Count" })).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Downloaded" }));
  expect(window.location.pathname + window.location.search).toBe("/admin/addons/plugins?tab=downloaded");
  expect(window.history.length).toBe(entriesBefore);
});
