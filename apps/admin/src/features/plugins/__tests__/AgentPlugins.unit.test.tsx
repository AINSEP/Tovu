import { publishAgentScreenRoute, readAgentScreenContext } from "@jini-ai/admin/shell/lib/agent-screen-context";
import { AgentPlugins as HostAgentPlugins } from "../AgentPlugins";
import { HOST_AGENT_PLUGIN_SCREEN } from "./plugin-host-deps";
import { useWiredAgentPluginDetailsModal } from "@/features/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useAgentPluginDetailsView } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useWiredAgentPluginMemory } from "@/features/plugins/hooks/use-agent-plugin-memory.hooks";
import { useAgentPluginSurfaces } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-surfaces.hooks";
import { useAgentPluginUpdate } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-update.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useAgentPluginTab } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-tab.hooks";
import { useAgentPluginInstall } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-install.hooks";
import { useAgentPluginConfirmation } from "@jini-ai/admin/screens/plugins/AgentPlugins.hooks";
import { createAgUiRunClient } from "@jini-ai/chat/transports/ag-ui";
import { createFrontendSessionBridge } from "@jini-ai/chat/react";
import { directPageAction } from "@tovu/headless";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { fireEvent, render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act } from "@testing-library/react";
import { executePageCapability, type FindElementsResult } from "@jini-ai/agentic";
import { createDomPageDriver, createDriverPagePort } from "@jini-ai/agentic/dom";
import { buildAdminAgentPages } from "@/lib/agent-pages";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";

import { AgentPlugins } from "@jini-ai/admin/screens/plugins/AgentPlugins";
import { useWiredAgentPlugins } from "../hooks/use-agent-plugins.hooks";
import { type AgentPluginsController, type InspectedAgentPlugin } from "@jini-ai/agent-plugins/react/use-agent-plugins.hooks";
import type { AgentPluginListRow } from "@jini-ai/admin/agent-plugins/models";

const requiredAgentPluginsHooks = {
  useDetails: useWiredAgentPluginDetailsModal,
  useAgentPluginMemoryHook: useWiredAgentPluginMemory,
  useAgentPluginDetailsViewHook: useAgentPluginDetailsView,
  useAgentPluginSurfacesHook: useAgentPluginSurfaces,
  useAgentPluginUpdateHook: useAgentPluginUpdate,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useAgentPluginTabHook: useAgentPluginTab,
  useAgentPluginInstallHook: useAgentPluginInstall,
  useAgentPluginConfirmationHook: useAgentPluginConfirmation,
};

/**
 * @file `AgentPlugins` driven entirely through the `useAgentPluginsHook` DI seam — no `fetch` stub,
 * no real port. `use-agent-plugins.hooks.unit.test.ts` covers the hook's OWN load/toggle behavior
 * against an injected `AgentPluginsPort`; this file covers what the component renders for a given
 * controller state, the same split `use-plugins.hooks.unit.test.ts` / `Plugins.unit.test.tsx`
 * already establish for this feature's sibling screen.
 *
 * REWRITTEN 2026-09-09 (a): this suite used to assert against the static
 * `TOVU_BUNDLED_AGENT_PLUGINS` catalog (a hardcoded "ui-ux-design" entry that is not a real
 * installed Agent Plugin). It now asserts against real, injected `AgentPluginListRow` rows — the
 * same shape `AGENT_PLUGINS_LIST` actually returns.
 *
 * REWRITTEN 2026-09-09 (b), the visual redesign: cards became rows, and the screen gained a REAL
 * enable/disable switch. One prior assertion was deliberately INVERTED rather than deleted — this
 * suite used to prove the screen offered no enable-capable control at all, which was correct while
 * the screen was read-only and is now exactly wrong. It is replaced by assertions that the switch
 * exists, reports server state, and calls the controller. The other half of that old test — that
 * the screen still offers no Install and no Run — is kept verbatim, because that half is still true.
 *
 * REWRITTEN 2026-09-09 (c): the single "Installed" tab split into Downloaded (every row
 * `agentPlugins` carries, unfiltered — this suite's OWN fixtures already mix one enabled and one
 * disabled plugin, so this was already what most tests below were driving) and Installed (only
 * `plugin.enabled === true`). At the time, Downloaded was the first/default tab, so tests that
 * exercise a row's controls (switch, expander, inspector, uninstall affordance) stayed there
 * unchanged in every assertion. Superseded by (d) below.
 *
 * REWRITTEN 2026-09-09 (d), owner correction to (c) the same day: Installed became the
 * first/default tab (it is the "what's active" view, so it leads), and Downloaded's row traded its
 * Enable/Disable switch for a single Remove ("Remove <name>", opens the same confirm dialog,
 * reworded — see `AgentPluginDisableConfirmDialog`'s own header for the two `variant`s that
 * follow)/Enable (a currently-disabled row, direct call, no confirm) action — showing the switch on
 * both tabs repeated the same on/off fact Installed already conveys by which rows it lists at all.
 * The switch's "off" state is consequently unreachable now: Installed excludes disabled rows by
 * construction, and Downloaded has no switch at all. Tests that need a disabled-plugin control now
 * navigate to Downloaded and use its Enable button; tests that need the switch stay on Installed
 * (the default tab, no navigation needed) and only ever see it in the "on" state.
 *
 * REWRITTEN 2026-12-23 (e), Jini 0.7.49 and later: the Downloaded tab is gone. The screen has
 * Installed, Add a plugin and Marketplace; Installed lists every package, switched on or off, and
 * every row carries the on/off switch (turning one off asks first). The Downloaded-tab tests now
 * drive the same behaviours through Installed's switch.
 */

const SITE_COMPLIANCE: AgentPluginListRow = {
  pluginId: "site-compliance",
  version: "1.0.0",
  description: "Evidence-based compliance screening.",
  keywords: ["compliance", "gdpr"],
  enabled: true,
  skills: [{ name: "site-compliance", summary: "Screens a site for compliance risk." }],
  mcpServerIds: [],
};

const TOVU_DEPLOY_EXAMPLE: AgentPluginListRow = {
  pluginId: "tovu-deploy-example",
  version: null,
  description: null,
  keywords: [],
  enabled: false,
  skills: [{ name: "tovu-deploy-example", summary: "Deploys to example-host.io." }],
  mcpServerIds: ["example-host-mcp"],
};

/**
 * A fixed-snapshot controller — `inspectPlugin`/`closeInspector` are no-ops, which is correct for
 * every test in the first `describe` block below: none of them open the inspector. Interaction
 * tests that need state to actually change across a user interaction use a real `useState`-backed
 * fake instead — same split `AgentPluginDetailsModal.unit.test.tsx`'s static vs. stateful
 * `useDetails` fakes already establish for this feature.
 */
function fakeController(overrides: Partial<AgentPluginsController> = {}): AgentPluginsController {
  return {
    publisherNotice: null,
    agentPlugins: [SITE_COMPLIANCE, TOVU_DEPLOY_EXAMPLE],
    error: null,
    toggleError: null,
    togglingIds: new Set<string>(),
    onToggleEnabled: async () => {},
    onInstalled: () => {},
    expandedIds: new Set<string>(),
    onToggleExpanded: () => {},
    inspectedPlugin: null,
    inspectPlugin: () => {},
    closeInspector: () => {},
    t: (key: string) => key,
    locale: "en",
    ...overrides,
  };
}

function renderAgentPlugins(overrides: Partial<AgentPluginsController> = {}) {
  function useFakeAgentPlugins(): AgentPluginsController {
    return fakeController(overrides);
  }
  return render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useFakeAgentPlugins }} />);
}

/** The row `<li>`, addressed by the plugin's humanized display name. */
function row(name: string): HTMLElement {
  return screen.getByRole("listitem", { name });
}

describe("AgentPlugins", () => {
  it("opens the URL add tab and follows subsequent URL tab changes", () => {
    const useFake = () => fakeController();
    const view = render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} tabId="add" hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useFake }} />);
    expect(screen.getByText("Drop a .zip here")).toBeInTheDocument();
    view.rerender(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} tabId="marketplace" hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useFake }} />);
    expect(screen.queryByText("Drop a .zip here")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Marketplace/ })).toHaveAttribute("aria-pressed", "true");
  });

  it.each([undefined, null, "unknown"])("guards invalid URL tab %s with Installed", (tabId) => {
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} tabId={tabId} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: () => fakeController() }} />);
    expect(screen.getByRole("button", { name: "Installed" })).toHaveAttribute("aria-pressed", "true");
  });

  it("an old link to the removed Downloaded tab lands on Installed with every plugin listed, not on a blank panel", () => {
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} tabId="downloaded" hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: () => fakeController() }} />);
    expect(screen.getByRole("button", { name: "Installed" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Downloaded" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("renders the first horizontal tab as Installed, ahead of Add a plugin and Marketplace, with no Downloaded tab, listing every installed plugin", () => {
    renderAgentPlugins();
    const installedTab = screen.getByRole("button", { name: "Installed" });
    const addTab = screen.getByRole("button", { name: /^Add a plugin/ });
    const marketplaceTab = screen.getByRole("button", { name: /^Marketplace/ });
    expect(installedTab).toHaveAttribute("aria-pressed", "true");
    expect(installedTab.compareDocumentPosition(addTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(addTab.compareDocumentPosition(marketplaceTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Downloaded" })).not.toBeInTheDocument();

    // Owner decision 2026-09-13: Installed lists every installed plugin, switched on or off —
    // TOVU_DEPLOY_EXAMPLE (`enabled: false`) is listed here too.
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    const compliance = row("Site Compliance");
    expect(within(compliance).getByText("v1.0.0")).toBeInTheDocument();
    // Scoped: the row's always-rendered (collapsed, `hidden`) detail panel carries this same
    // string a second time — see `.jini-agent-plugin-detail-description`'s own test below.
    expect(
      within(compliance).getByText("Evidence-based compliance screening.", { selector: ".jini-agent-plugin-row-desc" }),
    ).toBeInTheDocument();

    // No version chip for a plugin whose installed package carries none — honest omission, not a
    // stale placeholder (same "no invented value" rule the old card's own comment stated).
    expect(within(row("Tovu Deploy Example")).queryByText(/^v\d/)).not.toBeInTheDocument();
  });

  it("lists a switched-off bundled plugin on Installed with its switch off, so it can be turned on right there", async () => {
    const supabase: AgentPluginListRow = {
      pluginId: "supabase",
      version: "1.0.0",
      description: "Supabase projects, tables, and edge functions.",
      keywords: [],
      enabled: false,
      skills: [{ name: "supabase", summary: "Works with Supabase." }],
      mcpServerIds: ["supabase"],
    };
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ agentPlugins: [SITE_COMPLIANCE, supabase], onToggleEnabled });

    const offSwitch = within(row("Supabase")).getByRole("switch");
    expect(offSwitch).toHaveAttribute("aria-checked", "false");
    expect(offSwitch).toHaveAccessibleName("Enable Supabase");
    expect(within(row("Supabase")).getByText("Disabled")).toBeInTheDocument();

    // Turning one ON is a plain one-click toggle; only turning one off asks first.
    await userEvent.click(offSwitch);
    expect(onToggleEnabled).toHaveBeenCalledWith(supabase);
  });

  it("shows Installed's empty state only when nothing is installed at all", () => {
    renderAgentPlugins({ agentPlugins: [] });

    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No Agent Plugins are installed in this workspace.");
  });

  it("reports Installed's switch state with aria-checked AND a word, never colour alone", () => {
    renderAgentPlugins();

    const enabledSwitch = within(row("Site Compliance")).getByRole("switch");
    expect(enabledSwitch).toHaveAttribute("aria-checked", "true");
    expect(enabledSwitch).toHaveAccessibleName("Disable Site Compliance");
    expect(within(row("Site Compliance")).getByText("Enabled")).toBeInTheDocument();
  });

  it("Installed's switch names the disabled plugin it would enable", () => {
    renderAgentPlugins();

    const offSwitch = within(row("Tovu Deploy Example")).getByRole("switch");
    expect(offSwitch).toHaveAccessibleName("Enable Tovu Deploy Example");
    expect(offSwitch).toHaveAttribute("aria-checked", "false");
  });

  it("calls the controller with the row's own plugin when Installed's switch is turned on", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Tovu Deploy Example")).getByRole("switch"));

    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(onToggleEnabled).toHaveBeenCalledWith(TOVU_DEPLOY_EXAMPLE);
  });

  it("marks Installed's switch busy while its own toggle is in flight", () => {
    renderAgentPlugins({ togglingIds: new Set(["site-compliance"]) });

    const busy = within(row("Site Compliance")).getByRole("switch");
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
  });

  it("marks a switched-off row's switch busy while its own toggle is in flight, leaving other rows untouched", () => {
    renderAgentPlugins({ togglingIds: new Set(["tovu-deploy-example"]) });

    const busy = within(row("Tovu Deploy Example")).getByRole("switch");
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(within(row("Site Compliance")).getByRole("switch")).toBeEnabled();
  });

  it("keeps the switch on the server-confirmed position when a toggle failed, and says so", () => {
    // The failure message must not be mistaken for the row's state: the row still reads Enabled,
    // because that is what the server still holds.
    renderAgentPlugins({ toggleError: "failed to update agent plugin" });

    expect(screen.getByRole("alert")).toHaveTextContent("failed to update agent plugin");
    expect(within(row("Site Compliance")).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });

  describe("uninstalling", () => {
    const BUILT_IN: AgentPluginListRow = { ...SITE_COMPLIANCE, origin: "bundled" };
    const UPLOADED: AgentPluginListRow = {
      ...SITE_COMPLIANCE, pluginId: "meal-planner", description: "Plans the week's meals.", keywords: [],
      skills: [{ name: "meal-planner", summary: "Plans meals." }], origin: "operator-installed",
    };
    // The one note the screen states for every row, reached from each Uninstall button by aria-describedby.
    const UNINSTALL_NOTE = /ship with Tovu can.t be uninstalled: they come back on the next restart\. To remove one you added, use its Uninstall button\./;

    function renderUninstallable({ uninstallAgentPlugin = vi.fn(async (_required: { pluginId: string; input: { deleteMemory?: boolean } }) => ({})) } = {}) {
      // What the host lists after the call: the built-in plugin is always still there.
      const listAgentPlugins = vi.fn(async () => ({ agentPlugins: [BUILT_IN] }));
      // One array for every render: the screen compares it by identity to know its list was reloaded.
      const listed = [BUILT_IN, UPLOADED];
      function useFake(): AgentPluginsController {
        return fakeController({ agentPlugins: listed });
      }
      render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} agentPluginsPort={{ listAgentPlugins, uninstallAgentPlugin }}
        hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useFake }} />);
      return { uninstallAgentPlugin, listAgentPlugins };
    }

    it("shows a built-in plugin as Built in with nothing to uninstall, and says how to remove one the owner added", () => {
      renderUninstallable();

      const builtIn = within(row("Site Compliance"));
      expect(builtIn.getByText("Built in")).toBeInTheDocument();
      expect(builtIn.queryByRole("button", { name: /Uninstall/ })).not.toBeInTheDocument();
      expect(screen.getByText(UNINSTALL_NOTE)).toBeInTheDocument();
    });

    it("gives a plugin the owner added an Uninstall button, described by that same note", () => {
      renderUninstallable();

      const uninstall = within(row("Meal Planner")).getByRole("button", { name: "Uninstall Meal Planner" });
      expect(uninstall).toBeEnabled();
      expect(uninstall).toHaveAccessibleDescription(UNINSTALL_NOTE);
    });

    it.each([
      { choice: "Uninstall · keep memory", deleteMemory: false },
      { choice: "Uninstall and delete memory", deleteMemory: true },
    ])("asks first, then uninstalls with \"$choice\" and drops only that row", async ({ choice, deleteMemory }) => {
      const { uninstallAgentPlugin } = renderUninstallable();

      await userEvent.click(within(row("Meal Planner")).getByRole("button", { name: "Uninstall Meal Planner" }));
      const dialog = screen.getByRole("dialog", { name: "Uninstall Meal Planner" });
      expect(uninstallAgentPlugin).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole("button", { name: choice }));

      await waitFor(() => expect(screen.queryByRole("listitem", { name: "Meal Planner" })).not.toBeInTheDocument());
      expect(uninstallAgentPlugin).toHaveBeenCalledTimes(1);
      expect(uninstallAgentPlugin).toHaveBeenCalledWith({ pluginId: "meal-planner", input: { deleteMemory } });
      expect(row("Site Compliance")).toBeInTheDocument();
    });

    it("leaves the plugin alone when the owner cancels", async () => {
      const { uninstallAgentPlugin } = renderUninstallable();

      await userEvent.click(within(row("Meal Planner")).getByRole("button", { name: "Uninstall Meal Planner" }));
      // The dialog's header close control is named "Cancel" as well as the action row's button, so
      // the first pass takes the last match (the action row) and the second the first (the header).
      const closeControls = within(screen.getByRole("dialog", { name: "Uninstall Meal Planner" })).getAllByRole("button", { name: "Cancel" });
      await userEvent.click(closeControls.at(-1)!);

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(uninstallAgentPlugin).not.toHaveBeenCalled();
      expect(row("Meal Planner")).toBeInTheDocument();

      await userEvent.click(within(row("Meal Planner")).getByRole("button", { name: "Uninstall Meal Planner" }));
      await userEvent.click(within(screen.getByRole("dialog", { name: "Uninstall Meal Planner" })).getAllByRole("button", { name: "Cancel" })[0]!);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(uninstallAgentPlugin).not.toHaveBeenCalled();
    });

    it("keeps the row and shows the server's reason when the uninstall is refused", async () => {
      const uninstallAgentPlugin = vi.fn(async (_required: { pluginId: string; input: { deleteMemory?: boolean } }) => {
        throw new Error("this plugin can't be uninstalled");
      });
      const { listAgentPlugins } = renderUninstallable({ uninstallAgentPlugin });
      listAgentPlugins.mockResolvedValue({ agentPlugins: [BUILT_IN, UPLOADED] });

      await userEvent.click(within(row("Meal Planner")).getByRole("button", { name: "Uninstall Meal Planner" }));
      await userEvent.click(within(screen.getByRole("dialog", { name: "Uninstall Meal Planner" })).getByRole("button", { name: "Uninstall · keep memory" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("this plugin can't be uninstalled");
      expect(row("Meal Planner")).toBeInTheDocument();
    });
  });

  it("moves components behind the row's own expander and leaves keywords out", () => {
    const { rerender } = renderAgentPlugins();

    const summary = within(row("Site Compliance")).getByRole("button", { name: "Site Compliance v1.0.0" });
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(row("Site Compliance").querySelector(".jini-agent-plugin-row-detail")).not.toBeVisible();

    function useExpanded(): AgentPluginsController {
      return fakeController({ expandedIds: new Set(["site-compliance"]) });
    }
    rerender(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useExpanded }} />);

    const expandedRow = row("Site Compliance");
    expect(within(expandedRow).getByRole("button", { name: "Site Compliance v1.0.0" })).toHaveAttribute("aria-expanded", "true");
    // Keywords are the assistant's search data, not owner copy (owner, 2026-10-17): not shown.
    expect(within(expandedRow).queryByText("Keywords")).not.toBeInTheDocument();
    expect(within(expandedRow).queryByText("gdpr")).not.toBeInTheDocument();
    // Its one skill is named after the plugin itself, so a Skills chip would only repeat the name
    // (owner, 2026-10-17) — the row hides it.
    expect(within(expandedRow).queryByText("Skills")).not.toBeInTheDocument();
    expect(within(expandedRow).queryByText("Portable components")).not.toBeInTheDocument();

    // An MCP server id is shown only by the package that declares one — an empty "MCP servers"
    // heading would assert the question was asked and answered "none".
    expect(within(row("Tovu Deploy Example")).getByText("example-host-mcp")).toBeInTheDocument();
    expect(within(expandedRow).queryByText("MCP servers")).not.toBeInTheDocument();

    // The full description repeats, UNCLAMPED, at the top of the expanded area — the same text the
    // collapsed summary clips to one line is not lost, it just needs the expander to read in full.
    // Scoped with `selector` because the collapsed summary's own (clamped) copy of the identical
    // string is still in the DOM, hidden only by CSS `-webkit-line-clamp`, not removed.
    const fullDescription = within(expandedRow).getByText("Evidence-based compliance screening.", {
      selector: ".jini-agent-plugin-detail-description p",
    });
    expect(fullDescription).toBeVisible();
  });

  it("puts the full description in a hover tooltip on the row's clamped summary line", () => {
    renderAgentPlugins();

    const summaryDescription = within(row("Site Compliance")).getByText("Evidence-based compliance screening.", {
      selector: ".jini-agent-plugin-row-desc",
    });
    expect(summaryDescription).toHaveAttribute("title", "Evidence-based compliance screening.");
  });

  it("renders no description line, tooltip, or expanded paragraph for a plugin whose manifest carries none", () => {
    renderAgentPlugins({ expandedIds: new Set(["tovu-deploy-example"]) });

    const exampleRow = row("Tovu Deploy Example");
    expect(within(exampleRow).getByRole("button", { name: "Tovu Deploy Example" })).toHaveAttribute("aria-expanded", "true");
    expect(exampleRow.querySelector(".jini-agent-plugin-row-desc")).toBeNull();
    expect(exampleRow.querySelector(".jini-agent-plugin-detail-description")).toBeNull();
  });

  it("calls the controller with the row's own id when the expander is activated", async () => {
    const onToggleExpanded = vi.fn();
    renderAgentPlugins({ onToggleExpanded });

    await userEvent.click(within(row("Tovu Deploy Example")).getByRole("button", { name: "Tovu Deploy Example" }));

    expect(onToggleExpanded).toHaveBeenCalledWith({ pluginId: "tovu-deploy-example" });
  });

  it("shows a loading note while agentPlugins has not yet loaded, and no rows", () => {
    renderAgentPlugins({ agentPlugins: null });
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("shows the load error instead of any row when the port rejects", () => {
    renderAgentPlugins({ agentPlugins: null, error: "failed to load agent plugins" });
    expect(screen.getByRole("status")).toHaveTextContent("failed to load agent plugins");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("says what enabling actually does, and still offers no install or run action", () => {
    renderAgentPlugins();
    // Installed is the default tab, so its own lede is what's on screen at load. Since 2026-09-13 it
    // lists switched-off plugins too, so the lede says only switched-on ones reach the prompt.
    expect(screen.getByText(/Only switched-on plugins reach the assistant's prompt/i)).toBeInTheDocument();
    // Kept from this suite's pre-redesign version. Enable is no longer in this list — the screen
    // now has a real one — but Install and Run remain things Tovu genuinely cannot do from here.
    for (const action of [/^Install$/i, /^Run$/i]) {
      expect(screen.queryByRole("button", { name: action })).not.toBeInTheDocument();
    }
  });

  it("keeps a tab button keyboard reachable", async () => {
    renderAgentPlugins();
    const tab = screen.getByRole("button", { name: /^Add a plugin/ });
    const user = userEvent.setup();
    screen.getByRole("button", { name: "Installed" }).focus();
    await user.tab();
    expect(tab).toHaveFocus();
    expect(tab).toHaveAttribute("aria-pressed", "false");
    await user.keyboard("{Enter}");
    expect(tab).toHaveFocus();
    expect(tab).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Drop a .zip here")).toBeInTheDocument();
  });

  it("Installed's row keeps the switch, with no Remove action", async () => {
    renderAgentPlugins();
    await userEvent.click(screen.getByRole("button", { name: "Installed" }));
    const complianceRow = row("Site Compliance");
    expect(within(complianceRow).getByRole("switch")).toBeInTheDocument();
    expect(within(complianceRow).queryByRole("button", { name: /^Remove /i })).not.toBeInTheDocument();
  });

  it("Installed's rows have the switch and no separate Turn off or Enable button", () => {
    renderAgentPlugins();
    for (const name of ["Site Compliance", "Tovu Deploy Example"]) {
      const listed = row(name);
      expect(within(listed).getByRole("switch")).toBeInTheDocument();
      expect(within(listed).queryByRole("button", { name: new RegExp(`^(Turn off|Enable) ${name}$`) })).not.toBeInTheDocument();
    }
  });

  it("keeps Marketplace explicitly future-only, with no listing and no install control", async () => {
    renderAgentPlugins();

    const marketplaceTab = screen.getByRole("button", { name: /^Marketplace/ });
    expect(marketplaceTab).toHaveTextContent("Soon");
    await userEvent.click(marketplaceTab);

    expect(screen.getByRole("note")).toHaveTextContent(
      "Marketplace is planned for a future release. Tovu does not fetch, install, or list marketplace packages yet.",
    );
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    for (const action of [/^Install$/i, /^Enable$/i, /^Run$/i]) {
      expect(screen.queryByRole("button", { name: action })).not.toBeInTheDocument();
    }
    // The designed empty state must not have smuggled a live-looking control in with the artwork.
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("the production Marketplace tab does not send owners to a Downloaded tab that no longer exists", async () => {
    render(<HostAgentPlugins useAgentPluginsHook={() => fakeController()} />);

    await userEvent.click(screen.getByRole("button", { name: /^Marketplace/ }));

    expect(screen.getByRole("note")).not.toHaveTextContent(/Downloaded/);
    expect(screen.queryByRole("button", { name: "Downloaded" })).not.toBeInTheDocument();
  });
});

/**
 * Regression coverage for the disable-confirm dialog (2026-09-09): before this, a single click on
 * ANY row's switch called `controller.onToggleEnabled` immediately — turning off a bundled plugin
 * an assistant run might currently depend on had no interstitial at all. These tests were run and
 * confirmed RED against the pre-dialog `AgentPlugins.tsx` (the switch called the controller directly
 * with no dialog ever appearing) before `AgentPluginDisableConfirmDialog` was wired in.
 */
describe("AgentPlugins disable-confirm dialog", () => {
  it("opens a confirm dialog naming the plugin instead of calling the controller when disabling an enabled plugin", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));

    expect(onToggleEnabled).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Disable Site Compliance for this site?" });
    expect(within(dialog).getByText(/stays on disk and can be enabled again/)).toBeInTheDocument();
    expect(within(dialog).getByText(/ships with Tovu/)).toBeInTheDocument();
  });

  it("does not open a confirm dialog when enabling a disabled plugin — only disabling asks first", async () => {
    // Installed lists switched-off plugins too, so the disabled row's own switch is the way to enable it.
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Tovu Deploy Example")).getByRole("switch"));

    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(onToggleEnabled).toHaveBeenCalledWith(TOVU_DEPLOY_EXAMPLE);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Installed's switch-off confirms with the plugin's own copy, calls the controller once, and keeps the row listed", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));

    expect(onToggleEnabled).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Disable Site Compliance for this site?" });
    // Jini 0.7.5's body (pinned by its agent-plugin-rules test) says the package "stays on disk".
    expect(within(dialog).getByText(/stays on disk and can be enabled again/)).toBeInTheDocument();
    expect(within(dialog).getByText(/ships with Tovu/)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Disable" }));

    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(onToggleEnabled).toHaveBeenCalledWith(SITE_COMPLIANCE);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Switching off does not remove the package from the list: Installed shows switched-off plugins too.
    expect(row("Site Compliance")).toBeInTheDocument();
  });

  it("Cancel on Installed's switch-off dialog closes it without calling the controller, and offers no Turn off button", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onToggleEnabled).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The row itself is untouched: still enabled, and the only control is the switch.
    expect(within(row("Site Compliance")).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(within(row("Site Compliance")).queryByRole("button", { name: "Turn off Site Compliance" })).not.toBeInTheDocument();
  });

  it("calls the controller only once Confirm is pressed, then closes the dialog", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Disable" }));

    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(onToggleEnabled).toHaveBeenCalledWith(SITE_COMPLIANCE);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Cancel closes the dialog without ever calling the controller", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onToggleEnabled).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The row itself is untouched — still reporting the server-confirmed Enabled state.
    expect(within(row("Site Compliance")).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });

  it("Escape closes the dialog without calling the controller", async () => {
    const onToggleEnabled = vi.fn(async () => {});
    renderAgentPlugins({ onToggleEnabled });

    await userEvent.click(within(row("Site Compliance")).getByRole("switch"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");

    expect(onToggleEnabled).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("AgentPlugins inspector (stateful)", () => {
  // The inspector reads AGENT_PLUGIN_FILES through the real api client (2026-09-13); every other
  // request (`useAdminLocale()`'s settings read) gets an empty default-locale body. The modal's
  // Memory tab (Layout B, 852d711e6) reads `/memory` on open, so it gets the server's empty listing
  // shape (`routes/agent-plugins/memory.ts` always sends `learned` and `notes` arrays). The modal's
  // admin-surface tabs (2026-10-20) read `/surfaces` on open, so it gets the empty listing too.
  beforeEach(() => {
    vi.stubGlobal("fetch", (url: string) => {
      const body = String(url).includes("/agent-plugins/site-compliance/files")
        ? {
            pluginId: "site-compliance",
            files: [{ relativePath: "plugin.json", sizeBytes: 27, content: '{ "name": "site-compliance" }', omitted: null }],
            truncated: false,
            limits: { maxFiles: 200, maxEntries: 2000, maxFileBytes: 524288, maxTotalBytes: 4194304 },
          }
        : String(url).includes("/agent-plugins/site-compliance/memory")
          ? { pluginId: "site-compliance", learned: [], notes: [], limits: { learned: 1048576, notes: 16384, files: 128 } }
          : String(url).includes("/agent-plugins/site-compliance/surfaces")
            ? { pluginId: "site-compliance", surfaces: [] }
            : { data: [] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  function useStatefulFakeAgentPlugins(): AgentPluginsController {
    // A minimal, real `useState`-backed fake — mirrors this suite's own precedent
    // (`AgentPluginDetailsModal.unit.test.tsx`'s `useFakeMultiFileDetails`) for a hook fake whose
    // state must actually change across a user interaction, not just describe one fixed snapshot.
    const [inspectedPlugin, setInspectedPlugin] = useState<InspectedAgentPlugin | null>(null);
    return {
      publisherNotice: null,
      agentPlugins: [SITE_COMPLIANCE],
      error: null,
      toggleError: null,
      togglingIds: new Set<string>(),
      onToggleEnabled: async () => {},
      onInstalled: () => {},
      expandedIds: new Set<string>(),
      onToggleExpanded: () => {},
      inspectedPlugin,
      inspectPlugin: setInspectedPlugin,
      closeInspector: () => setInspectedPlugin(null),
      t: (key: string) => key,
      locale: "en",
    };
  }

  it("opens the read-only package inspector for the clicked plugin and closes it", async () => {
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useStatefulFakeAgentPlugins }} />);

    // The eye control REPLACED a text button and kept its accessible name verbatim — so this
    // assertion is unchanged across the redesign, which is exactly the point of preserving it.
    await userEvent.click(screen.getByRole("button", { name: "Inspect package files — Site Compliance" }));

    const dialog = screen.getByRole("dialog", { name: /Site Compliance package files preview/i });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    // The inspector lists the plugin's installed files from AGENT_PLUGIN_FILES (2026-09-13), not a
    // compile-time catalog — so any installed plugin, switched on or off, shows its real files.
    expect(await within(dialog).findByRole("treeitem", { name: "plugin.json" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "plugin.json" })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the clicked plugin's files through the production Agent Plugins surface", async () => {
    const user = userEvent.setup();
    render(<HostAgentPlugins useAgentPluginsHook={useStatefulFakeAgentPlugins} />);
    await user.click(screen.getByRole("button", { name: "Inspect package files — Site Compliance" }));
    const dialog = await screen.findByRole("dialog", { name: /Site Compliance package files preview/i });
    expect(await within(dialog).findByRole("treeitem", { name: "plugin.json" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "plugin.json" })).toBeVisible();
    const releaseRoute = publishAgentScreenRoute({ path: "/addons/agent-plugins", section: "agent-plugins", view: null });
    try {
      expect(readAgentScreenContext()?.entry).toMatchObject({ kind: "agent-plugin", id: "site-compliance" });
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(readAgentScreenContext()?.entry).toBeUndefined();
    } finally {
      releaseRoute();
    }
  });

  it("closes the package inspector with Escape", async () => {
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useStatefulFakeAgentPlugins }} />);
    await userEvent.click(screen.getByRole("button", { name: "Inspect package files — Site Compliance" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes on the true backdrop while interior clicks keep the package inspector open", async () => {
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useStatefulFakeAgentPlugins }} />);
    await userEvent.click(screen.getByRole("button", { name: "Inspect package files — Site Compliance" }));
    const dialog = screen.getByRole("dialog");
    const modalSurface = dialog.querySelector("[data-preview-modal]");
    expect(modalSurface).not.toBeNull();

    fireEvent.click(modalSurface!);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});


describe("AgentPlugins — real wired hook and HTTP adapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("confirms the switch then PATCHes the selected plugin with the enabled boolean", async () => {
    const serverRow = { ...SITE_COMPLIANCE, enabled: false };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      let body: unknown;
      if (url.endsWith("/agent-plugins")) body = { agentPlugins: [SITE_COMPLIANCE] };
      else if (url.endsWith("/agent-plugins/site-compliance")) body = { agentPlugin: serverRow };
      else if (url.includes("/settings/effective")) body = { data: [] };
      else throw new Error(`Unexpected request: ${url}`);
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useWiredAgentPlugins }} />);
    const pluginRow = await screen.findByRole("listitem", { name: "Site Compliance" });
    expect(within(pluginRow).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(pluginRow).getByRole("switch"));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/agent-plugins/site-compliance"))).toHaveLength(0);
    const dialog = screen.getByRole("dialog", { name: "Disable Site Compliance for this site?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(within(pluginRow).getByRole("switch")).toHaveAttribute("aria-checked", "false"));
    const writes = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/agent-plugins/site-compliance"));
    expect(writes).toHaveLength(1);
    expect(String(writes[0]![0])).toMatch(/\/workspaces\/workspace-local\/agent-plugins\/site-compliance$/);
    const init = writes[0]![1]!;
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ enabled: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("AgentPlugins Manage button", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the inspector on the plugin's listed admin screens", async () => {
    const surface = { id: "settings", title: "Compliance settings", src: "/plugin/settings.html", actions: [] };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes("/agent-plugins/site-compliance/surfaces") ? { surfaces: [surface] } : { surfaces: [], data: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const inspectPlugin = vi.fn();
    renderAgentPlugins({ inspectPlugin });
    fireEvent.click(await within(row("Site Compliance")).findByRole("button", { name: /^Manage / }));
    expect(inspectPlugin).toHaveBeenCalledWith({ id: "site-compliance", displayName: "Site Compliance", surfaces: [surface] });
  });
});



/** Exercise the real AG-UI request projection with the owner's two turns. A scripted daemon
 * chooses tools deterministically; it cannot substitute a prose link for the DOM effects below. */
async function sendOwnerTurns({ bindToken, afterFirstTurn }: { bindToken: string; afterFirstTurn: () => Promise<void> }) {
  const packets: RunAgentInput[] = [];
  const client = createAgUiRunClient({ ports: {
    endpoint: "/api/admin/v1/assistant/ag-ui-run", runIdPrefix: "test-", mintId: () => crypto.randomUUID(),
    customEventNames: { usage: "u", status: "s", extensionPrefix: "x." },
    createAgent: () => ({ abortController: new AbortController(), abortRun() {}, run: input => ({ subscribe: observer => {
      packets.push(input);
      observer.next({ type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId });
      observer.next({ type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId });
      observer.complete();
    } }) }),
  } });
  const history = [{ id: "u1", role: "user" as const, content: "can you bring up the agentic plugin for ui ux design?" }];
  const handlers = { onEvent() {}, onError(error: Error) { throw error; }, onDone() {} };
  await client.startAgUiRun({ input: { history, conversationId: "owner-conversation", context: { frontendBindToken: bindToken }, signal: new AbortController().signal }, handlers });
  // The first request must already navigate and expand details; a repeated request cannot
  // serve as the trigger that makes an otherwise passive first response look successful.
  await afterFirstTurn();
  const second = [...history, { id: "a1", role: "assistant" as const, content: "The plugin details are open." }, { id: "u2", role: "user" as const, content: "no can you open it for me?" }];
  await client.startAgUiRun({ input: { history: second, conversationId: "owner-conversation", context: { frontendBindToken: bindToken }, signal: new AbortController().signal }, handlers });
  expect(packets).toHaveLength(2);
  expect(packets[1]!.messages.at(-1)).toMatchObject({ content: "no can you open it for me?" });
  for (const packet of packets) {
    expect(packet.forwardedProps).toMatchObject({ frontendBindToken: bindToken });
  }
}

describe("assistant admin navigation regression", () => {
  it('handles "bring up the agentic plugin for ui ux design" then "no can you open it for me" with navigation and a published details click', async () => {
    const plugin = { ...SITE_COMPLIANCE, pluginId: "ui-ux-design", description: "Design the user interface" };
    function useController() {
      const [expandedIds, setExpandedIds] = useState(new Set<string>());
      return fakeController({ agentPlugins: [plugin], expandedIds,
        onToggleExpanded: ({ pluginId }) => setExpandedIds(new Set([pluginId])),
      });
    }
    const view = render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} tabId="installed" hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: useController }} />);
    const detailsControl = view.container.querySelector('.jini-agent-plugin-row-summary')!;
    const scroll = vi.fn();
    detailsControl.scrollIntoView = scroll;
    vi.spyOn(integrationsApi, "listAgentPlugins").mockResolvedValue({ agentPlugins: [plugin] });
    const driver = createDomPageDriver({ root: view.container, pages: buildAdminAgentPages() });
    const source = Object.assign(new EventTarget(), { close() {} });
    const responses: Record<string, unknown>[] = [];
    const invocations: { capabilityId: string; input: unknown }[] = [];
    const bridge = createFrontendSessionBridge({ baseUrl: "", openStream: () => source as unknown as EventSource,
      request: async ({ init }) => { responses.push(JSON.parse(init.body as string)); return new Response(JSON.stringify({ settled: true })); },
    }, { page: createDriverPagePort({ driver }), onInvocation: ({ capabilityId, input }) => invocations.push({ capabilityId, input }) });
    const emit = (frame: unknown) => source.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
    emit({ type: "attached", sessionId: "owner-tab", bindToken: "owner-tab-current" });
    try {
      await sendOwnerTurns({ bindToken: bridge.bindToken()!, afterFirstTurn: async () => {
        await act(async () => { emit({ type: "invocation", invocationId: "nav", capabilityId: "page.navigate", input: {
          page: "agent-plugins", entity: { type: "agent-plugin", id: "ui-ux-design" },
        } }); });
        await waitFor(() => expect(responses).toContainEqual(expect.objectContaining({ invocationId: "nav", ok: true })));
        expect(responses).toContainEqual(expect.objectContaining({ invocationId: "nav", output: expect.objectContaining({
          target: expect.objectContaining({ handle: detailsControl.getAttribute("data-agent-element"), state: expect.objectContaining({ expanded: false }) }),
        }) }));
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(scroll).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
        scroll.mockClear();
        expect(detailsControl).toHaveAttribute("aria-expanded", "false");
        expect(window.location.pathname).toBe("/admin/addons/agent-plugins");
        expect(window.location.search).toBe("?tab=installed");
        const found = await executePageCapability({ driver, capabilityId: "page.find_elements", input: { query: "ui-ux-design", withState: true } }) as FindElementsResult;
        expect(found.pages.find(page => page.id === "agent-plugins")?.navigation?.description).toBe("Manage agent plugins: install, view details, turn on/off. Tabs: Installed, Add a plugin and Marketplace.");
        const details = found.elements.find(element => element.handle.endsWith("-details"));
        expect(details, "use the handle published by the actual plugin row").toBeDefined();
        expect(directPageAction({ capabilityId: "page.click", input: { handle: details!.handle } })).toBe(true);
        await act(async () => { emit({ type: "invocation", invocationId: "details", capabilityId: "page.click", input: { handle: details!.handle } }); });
        expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
        await waitFor(() => expect(responses).toContainEqual(expect.objectContaining({ invocationId: "details", ok: true, output: expect.objectContaining({
          clicked: details!.handle, before: expect.objectContaining({ expanded: false }), after: expect.objectContaining({ expanded: true }), targetChanged: true,
        }) })));
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(scroll).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
        expect(view.container.querySelector(`[data-agent-element="${details!.handle}"]`)).toHaveAttribute("aria-expanded", "true");
        const detailsRegion = view.container.querySelector(".jini-agent-plugin-row-detail");
        expect(detailsRegion).toBeVisible();
        expect(detailsRegion).toHaveTextContent("Design the user interface");
      } });
      expect(invocations).toEqual([
        { capabilityId: "page.navigate", input: { page: "agent-plugins", entity: { type: "agent-plugin", id: "ui-ux-design" } } },
        { capabilityId: "page.click", input: { handle: detailsControl.getAttribute("data-agent-element") } },
      ]);
      expect(detailsControl).toHaveAttribute("aria-expanded", "true");
    } finally { bridge.close(); }
  });
});
