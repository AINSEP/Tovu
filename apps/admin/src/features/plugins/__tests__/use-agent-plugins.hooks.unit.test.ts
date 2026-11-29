import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentPluginListRow } from "@jini-ai/admin/agent-plugins/models";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { ApiError } from "@/lib/admin-http/request";
import { createFakeAgentPluginsPort } from "../hooks/agent-plugins-dependencies.hooks";
import { useAgentPlugins, useWiredAgentPlugins } from "../hooks/use-agent-plugins.hooks";
import { publishContentRefresh } from "@jini-ai/admin/shell/lib/content-refresh-bus";


/**
 * @file `useAgentPlugins` driven against the injected `AgentPluginsPort`, no `fetch` stub and no
 * `vi.spyOn(api, ...)` for the load path — mirrors `use-plugins.hooks.unit.test.ts`'s identical
 * "injected port" proof for this feature's sibling screen.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const SITE_COMPLIANCE: AgentPluginListRow = {
  pluginId: "site-compliance",
  version: "1.0.0",
  description: "Evidence-based compliance screening.",
  keywords: ["compliance"],
  enabled: true,
  skills: [{ name: "site-compliance", summary: "Screens a site for compliance risk." }],
  mcpServerIds: [],
};

/** Seeded DISABLED, so the two-row tests assert two different post-toggle values rather than one
 *  value twice — a bug that wrote every row the same way would still pass against two `true`s. */
const OTHER_PLUGIN: AgentPluginListRow = {
  pluginId: "tovu-deploy-example",
  version: "1.0.0",
  description: "Deploys a Tovu instance to example-host.io.",
  keywords: ["deploy"],
  enabled: false,
  skills: [{ name: "tovu-deploy-example", summary: "Deploys to example-host.io." }],
  mcpServerIds: [],
};

it("a late list read cannot revert a confirmed toggle", async () => {
  const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE] });
  let finish!: (value: { agentPlugins: AgentPluginListRow[] }) => void;
  const read = vi.spyOn(port, "listAgentPlugins")
    .mockResolvedValueOnce({ agentPlugins: [SITE_COMPLIANCE] })
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockImplementation(() => new Promise(() => {}));
  const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key) => key }));
  await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));
  act(() => publishContentRefresh({ resources: ["agent-plugins"] }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(async () => { await result.current.onToggleEnabled(SITE_COMPLIANCE); });
  expect(result.current.agentPlugins?.[0]?.enabled).toBe(false);
  await act(async () => { finish({ agentPlugins: [SITE_COMPLIANCE] }); });
  expect(result.current.agentPlugins?.[0]?.enabled).toBe(false);
});

describe("useAgentPlugins — injected port (no fetch stub, no api spy)", () => {
  it("loads the list from the injected port and never touches the real api client", async () => {
    const listSpy = vi.spyOn(integrationsApi, "listAgentPlugins");
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));
    expect(result.current.agentPlugins?.[0]?.pluginId).toBe("site-compliance");
    expect(result.current.error).toBeNull();
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("does not resolve `agentPlugins` while the injected port's list call is still pending", () => {
    const port = createFakeAgentPluginsPort();
    port.listAgentPlugins = () => new Promise(() => {});
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    expect(result.current.agentPlugins).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("surfaces a rejected load as `error`, leaving `agentPlugins` null", async () => {
    const port = createFakeAgentPluginsPort();
    port.listAgentPlugins = () => Promise.reject(new Error("boom"));
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.agentPlugins).toBeNull();
    expect(result.current.error).toBe("failed to load agent plugins");
  });

  it("expands and collapses each row independently", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(2));
    expect([...result.current.expandedIds]).toEqual([]);
    act(() => result.current.onToggleExpanded({ pluginId: "site-compliance" }));
    expect([...result.current.expandedIds]).toEqual(["site-compliance"]);
    act(() => result.current.onToggleExpanded({ pluginId: "tovu-deploy-example" }));
    expect(new Set(result.current.expandedIds)).toEqual(new Set(["site-compliance", "tovu-deploy-example"]));
    act(() => result.current.onToggleExpanded({ pluginId: "site-compliance" }));
    expect([...result.current.expandedIds]).toEqual(["tovu-deploy-example"]);
    act(() => result.current.onToggleExpanded({ pluginId: "tovu-deploy-example" }));
    expect([...result.current.expandedIds]).toEqual([]);
  });

  it("inspectPlugin/closeInspector track the open inspector without touching the port", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    expect(result.current.inspectedPlugin).toBeNull();
    act(() => result.current.inspectPlugin({ id: "site-compliance", displayName: "Site Compliance" }));
    expect(result.current.inspectedPlugin).toEqual({ id: "site-compliance", displayName: "Site Compliance" });

    act(() => result.current.closeInspector());
    expect(result.current.inspectedPlugin).toBeNull();
  });
});

/**
 * `onToggleEnabled` — the enable/disable switch's wiring. The activation write it drives is a real
 * gate (a disabled plugin refuses an assistant run), so these cover the two properties that make
 * the rendered switch trustworthy: it never shows a position the server did not confirm, and two
 * rows toggled in quick succession cannot overwrite each other's answer.
 */
describe("useAgentPlugins — onToggleEnabled", () => {
  it("flips the row through the port and replaces that row with the server's answer", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });

    expect(result.current.agentPlugins?.[0]?.enabled).toBe(false);
    expect(result.current.toggleError).toBeNull();
    // The rest of the row survives the replacement — a toggle must not blank the description or
    // skills the row is also rendering.
    expect(result.current.agentPlugins?.[0]?.skills).toHaveLength(1);
    expect(result.current.agentPlugins?.[0]?.description).toBe(SITE_COMPLIANCE.description);
  });

  it("adopts the full server answer even when it differs from the requested toggle", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN] });
    const serverRow: AgentPluginListRow = {
      ...SITE_COMPLIANCE,
      enabled: true,
      version: "2.0.0",
      description: "Updated server description",
      keywords: ["updated"],
      skills: [{ name: "new-skill", summary: "Server skill" }],
      mcpServerIds: ["new-server"],
    };
    // Since c348ee3ba an accepted toggle also invalidates the list, and this fake's list still
    // holds the old row (a real server's would hold `serverRow`). Holding that re-read in flight
    // keeps the assertion on the toggle's own answer instead of a race with an inconsistent list.
    const toggle = vi.fn(async () => {
      port.listAgentPlugins = () => new Promise(() => {});
      return { agentPlugin: serverRow };
    });
    port.setAgentPluginEnabled = toggle;
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(2));
    await act(async () => { await result.current.onToggleEnabled(result.current.agentPlugins![0]!); });
    expect(toggle).toHaveBeenCalledExactlyOnceWith({ pluginId: "site-compliance", input: { enabled: false } });
    expect(result.current.agentPlugins).toEqual([serverRow, OTHER_PLUGIN]);
    expect(result.current.toggleError).toBeNull();
    expect(result.current.togglingIds.size).toBe(0);
  });

  it("marks only the toggling row as in-flight, and clears it when the request settles", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN], deferToggles: true });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(2));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });

    await waitFor(() => expect(result.current.togglingIds.has("site-compliance")).toBe(true));
    expect(result.current.togglingIds.has("tovu-deploy-example")).toBe(false);

    await act(async () => {
      port.pendingToggles.forEach((settle) => settle());
      await pending;
    });
    expect(result.current.togglingIds.size).toBe(0);
  });

  it("keeps the server-confirmed position when the toggle is refused, and reports it separately from a load failure", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE], failToggleWith: new Error("forbidden") });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });

    expect(result.current.agentPlugins?.[0]?.enabled).toBe(true);
    expect(result.current.toggleError).toBe("failed to update agent plugin");
    expect(result.current.error).toBeNull();
    expect(result.current.togglingIds.size).toBe(0);
  });

  it("a plugin this Tovu cannot run is refused in the operator's language, not the server's sentence", async () => {
    const refusal = new ApiError({ message: "Plugin 'site-compliance' is not compatible with this host's Agent Plugin contract.", status: 409 }, { code: "PLUGIN_HOST_INCOMPATIBLE" });
    const port = createFakeAgentPluginsPort({ agentPlugins: [{ ...SITE_COMPLIANCE, enabled: false }], failToggleWith: refusal });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "es", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });

    expect(result.current.toggleError).toBe("Este plugin no está hecho para esta versión de Tovu.");
    expect(result.current.agentPlugins?.[0]?.enabled).toBe(false);
  });

  it("a plugin whose interrupted update awaits recovery says to restart Tovu", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE], failToggleWith: new ApiError({ message: "Restart the host to recover the interrupted update.", status: 409 }, { code: "PLUGIN_UPDATE_PENDING" }) });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));
    await act(async () => {
      await result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });
    expect(result.current.toggleError).toBe("An earlier update is still being recovered. Restart Tovu and try again.");
  });

  it("ignores a second activation of a row whose own request is still in flight", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE], deferToggles: true });
    const toggleSpy = vi.spyOn(port, "setAgentPluginEnabled");
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });
    await waitFor(() => expect(result.current.togglingIds.has("site-compliance")).toBe(true));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.agentPlugins![0]!);
    });
    expect(toggleSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      port.pendingToggles.forEach((settle) => settle());
      await pending;
    });
  });

  // Regression (found 2026-10-21 by a coverage pass): a toggle that settled while no list was cached
  // yet wrote `[]` as the list. Because `replace` wins over an older in-flight read, that `[]` also
  // superseded the list read the toggle's own invalidation had started, so the screen settled on
  // "no plugins installed" although the server had answered with every installed plugin.
  it("a toggle that settles before the list has loaded does not replace the list with an empty one", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN] });
    const pendingReads: Array<() => void> = [];
    const realList = port.listAgentPlugins.bind(port);
    port.listAgentPlugins = () => new Promise((resolve) => { pendingReads.push(() => { void realList().then(resolve); }); });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    expect(result.current.agentPlugins).toBeNull();

    await act(async () => {
      await result.current.onToggleEnabled(OTHER_PLUGIN);
    });
    await act(async () => {
      for (const release of pendingReads.splice(0)) release();
    });

    await waitFor(() => expect(result.current.agentPlugins?.map((plugin) => [plugin.pluginId, plugin.enabled])).toEqual([["site-compliance", true], ["tovu-deploy-example", true]]));
    expect(result.current.toggleError).toBeNull();
  });

  it("two rows settling out of order each keep their own answer", async () => {
    // The stale-settlement case a `reload()`-after-PATCH shape gets wrong: the SECOND toggle
    // settles FIRST, so the first row's later settlement is holding a list snapshot that predates
    // it. Both answers must survive.
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN], deferToggles: true });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(2));

    let firstRow!: Promise<void>;
    let secondRow!: Promise<void>;
    act(() => {
      firstRow = result.current.onToggleEnabled(result.current.agentPlugins![0]!);
      secondRow = result.current.onToggleEnabled(result.current.agentPlugins![1]!);
    });
    await waitFor(() => expect(port.pendingToggles).toHaveLength(2));

    await act(async () => {
      port.pendingToggles[1]!();
      await secondRow;
      port.pendingToggles[0]!();
      await firstRow;
    });

    const byId = new Map(result.current.agentPlugins!.map((plugin) => [plugin.pluginId, plugin.enabled]));
    expect(byId.get("site-compliance")).toBe(false);
    expect(byId.get("tovu-deploy-example")).toBe(true);
  });
});

describe("useAgentPlugins — onInstalled", () => {
  it("an update replaces its row in place, keeping the list's order", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE, OTHER_PLUGIN] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(2));

    act(() => result.current.onInstalled({ ...SITE_COMPLIANCE, version: "1.1.0" }));

    await waitFor(() => expect(result.current.agentPlugins!.map((plugin) => [plugin.pluginId, plugin.version])).toEqual([["site-compliance", "1.1.0"], ["tovu-deploy-example", "1.0.0"]]));
  });

  it("a fresh install is appended after the existing rows", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [SITE_COMPLIANCE] });
    const { result } = renderHook(() => useAgentPlugins({ port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    act(() => result.current.onInstalled(OTHER_PLUGIN));

    await waitFor(() => expect(result.current.agentPlugins!.map((plugin) => plugin.pluginId)).toEqual(["site-compliance", "tovu-deploy-example"]));
  });
});

it("keeps a refused plugin disabled and translates the live binding's typed refusal", async () => {
  const plugin = { ...SITE_COMPLIANCE, enabled: false };
  vi.spyOn(integrationsApi, "listAgentPlugins").mockResolvedValue({ agentPlugins: [plugin] });
  const setEnabled = vi.spyOn(integrationsApi, "setAgentPluginEnabled").mockRejectedValue(
    new ApiError({ message: "Raw host incompatibility details", status: 409 }, { code: "PLUGIN_HOST_INCOMPATIBLE" }),
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/settings/effective?namespace=core.language")) {
      return Response.json({ data: [{ key: "locale", value: "es" }] });
    }
    return Response.json({ error: "Unexpected plugin fetch" }, { status: 404 });
  });
  try {
    const { result } = renderHook(() => useWiredAgentPlugins());
    await waitFor(() => expect(result.current.agentPlugins).toEqual([plugin]));
    await waitFor(() => expect(result.current.locale).toBe("es"));
    await act(async () => { await result.current.onToggleEnabled(plugin); });
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith({ pluginId: "site-compliance", enabled: true });
    expect(result.current.toggleError).toBe("Este plugin no está hecho para esta versión de Tovu.");
    expect(result.current.agentPlugins?.find(row => row.pluginId === "site-compliance")?.enabled).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});
