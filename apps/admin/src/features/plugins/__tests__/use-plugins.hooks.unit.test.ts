import { HOST_PLUGINS, HOST_INSTALL, HOST_AGENT_INSTALL } from "./plugin-host-deps";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { pluginsApi } from "@/features/plugins/plugins-host-ports";
import { createFakePluginsPort } from "../hooks/plugins-dependencies.hooks";
import { usePlugins } from "@jini-ai/admin/screens/plugins/hooks/use-plugins.hooks";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";

/**
 * @file `usePlugins` driven against the injected `PluginsPort`, no `fetch` stub and no
 * `vi.spyOn(api, ...)`. `Plugins.unit.test.tsx` already covers the real-client path via
 * `useWiredPlugins` (the component's default DI prop); this is the "injected port" half, proving
 * the conversion in this session's `refactor(admin): Plugins onto useWiredX + i18n hook-injection`
 * commit actually delivers testability, not just a relocated import.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe("usePlugins — injected port (no fetch stub, no api spy)", () => {
  it("loads the list from the injected port and never touches the real api client", async () => {
    const listSpy = vi.spyOn(pluginsApi, "listPlugins");
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    expect(result.current.plugins?.[0]?.id).toBe("p1");
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("routes onToggleEnabled through the injected port and never touches the real api client", async () => {
    const setEnabledSpy = vi.spyOn(pluginsApi, "setPluginEnabled");
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.plugins![0]!);
    });

    expect(result.current.plugins?.[0]?.enabled).toBe(true);
    expect(setEnabledSpy).not.toHaveBeenCalled();
  });

  /**
   * Negative verification (per this refactor's own required check, and per the sweep's "one spot
   * check on a sample" cadence — this is that sample): temporarily replacing `port.listPlugins(...)`
   * in `use-plugins.hooks.ts` with a direct call to the real `api.listPlugins(...)` and re-running
   * this suite fails the first test above (no real network in this test env, so `result.current
   * .plugins` never settles and `waitFor` times out) — confirmed live, then reverted. Recorded here
   * rather than left as a silent claim.
   */
  it("surfaces an enable refused for a name conflict as rowError, through the injected translator, and the row stays off", async () => {
    const port = createFakePluginsPort({
      plugins: [
        {
          id: "seo-boost", name: "SEO Boost", version: "1.0.0", source: "site", tier: "tier-3", status: "valid", enabled: false, quarantine: null, errors: [],
          conflicts: [{ kind: "tool", key: "seo_audit", heldBy: "seo-pro", heldByName: "SEO Pro", heldKey: "seo_audit" }],
        },
      ],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => `T:${key}` }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.plugins![0]!);
    });

    expect(result.current.rowError).toBe(
      "T:This plugin uses names that core or another plugin already has. Open its details to see which, and turn the other plugin off first.",
    );
    expect(result.current.plugins?.[0]?.enabled).toBe(false);
  });

  it("does not resolve `plugins` while the injected port's list call is still pending", () => {
    const port = createFakePluginsPort();
    port.listPlugins = () => new Promise(() => {});
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    expect(result.current.plugins).toBeNull();
  });

  /**
   * `onToggleEnabled(plugin, {enabled: true})` on a currently-disabled plugin — this exact call is
   * what the pre-split table's AC-19 exercised through the rendered UI. The Installed/Downloaded tab
   * split (2026-09-09) removed every UI path that can reach it (Installed pre-filters to
   * `enabled: true`; Downloaded's action slot is Remove, not the toggle — see `Plugins.unit
   * .test.tsx`'s own header for the full reasoning), but the underlying mechanism in this hook is
   * unchanged and still correct. Proven directly here so that fact stays covered even though no
   * component test can reach it anymore.
   */
  it("still correctly enables a disabled plugin via the injected port, even though no tab in the rebuilt UI can trigger this direction anymore", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    await act(async () => {
      await result.current.onToggleEnabled(result.current.plugins![0]!);
    });

    expect(result.current.plugins?.[0]?.enabled).toBe(true);
  });
});

describe("usePlugins — the Remove confirm dialog's target", () => {
  it("onRequestRemove opens it for that row; onCancelRemove closes it without removing anything", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    expect(result.current.pendingRemovePlugin).toBeNull();

    act(() => result.current.onRequestRemove(result.current.plugins![0]!));
    expect(result.current.pendingRemovePlugin?.id).toBe("p1");

    act(() => result.current.onCancelRemove());
    expect(result.current.pendingRemovePlugin).toBeNull();
    expect(result.current.plugins).toHaveLength(1);
  });

  it("onConfirmRemove closes it, then removes the plugin and re-fetches", async () => {
    // `enabled: false`: the fake port enforces the real route's PLUGIN_ENABLED refusal.
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    act(() => result.current.onRequestRemove(result.current.plugins![0]!));

    act(() => result.current.onConfirmRemove(result.current.pendingRemovePlugin!));
    expect(result.current.pendingRemovePlugin).toBeNull();
    await waitFor(() => expect(result.current.plugins).toHaveLength(0));
    expect(result.current.rowError).toBeNull();
  });
});

describe("usePlugins — onRemovePlugin (PLUGIN_UNINSTALL)", () => {
  it("removes the plugin via the injected port and re-fetches the list", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    await act(async () => {
      await result.current.onRemovePlugin(result.current.plugins![0]!);
    });

    expect(result.current.plugins).toHaveLength(0);
    expect(result.current.rowError).toBeNull();
  });

  it("surfaces a built-in plugin's refusal as rowError and leaves the list unchanged", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Word Count", version: "1.0.0", source: "built-in", tier: "tier-3", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    await act(async () => {
      await result.current.onRemovePlugin(result.current.plugins![0]!);
    });

    expect(result.current.rowError).toBe("This plugin ships with Tovu and cannot be removed.");
    expect(result.current.plugins).toHaveLength(1);
  });

  it("EC-11-style single-flight: a second removal request for the same row while one is outstanding is a no-op", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "p1", name: "Valid Site Plugin", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] }],
    });
    let resolveUninstall!: () => void;
    const uninstallCalls: string[] = [];
    const realUninstall = port.uninstallPlugin.bind(port);
    port.uninstallPlugin = ({ id }) => {
      uninstallCalls.push(id);
      return new Promise((resolve) => {
        resolveUninstall = () => resolve(realUninstall({ id }));
      });
    };

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));

    const plugin = result.current.plugins![0]!;
    let firstCall!: Promise<void>;
    act(() => {
      firstCall = result.current.onRemovePlugin(plugin);
    });
    await act(async () => {
      await result.current.onRemovePlugin(plugin);
    });

    expect(uninstallCalls).toHaveLength(1);
    resolveUninstall();
    await act(async () => {
      await firstCall;
    });
  });

  /**
   * Unwired sink of the same S4b bug fixed in `use-posts.hooks.ts` (26fbe22c5) and
   * `use-pages.hooks.ts` (f4f2fe899): `onToggleEnabled` and `onRemovePlugin` share ONE `rowSavingId`,
   * and the EC-11 single-flight guard above is per-row (`rowSavingId === plugin.id`), so a second
   * row's action starts freely while the first is still outstanding. Both `finally` blocks then
   * cleared the field unconditionally, so whichever request settled FIRST unlocked the other row too
   * — `Plugins.tsx` reads `rowSavingId === plugin.id` for both the toggle's busy state
   * (`pluginToggleControl`, `rules.ts`) and the Downloaded tab's Remove button, so that row's control
   * became clickable again while its own request was still on the wire.
   */
  it("an unrelated row's action settling does not unlock a DIFFERENT row's still-outstanding action", async () => {
    const port = createFakePluginsPort({
      plugins: [
        { id: "p1", name: "Removable", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] },
        { id: "p2", name: "Togglable", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] },
      ],
    });
    let resolveUninstall!: () => void;
    const realUninstall = port.uninstallPlugin.bind(port);
    port.uninstallPlugin = ({ id }) => new Promise((resolve) => (resolveUninstall = () => resolve(realUninstall({ id }))));
    let resolveToggle!: () => void;
    const realSetEnabled = port.setPluginEnabled.bind(port);
    port.setPluginEnabled = ({ id, patch }) => new Promise((resolve) => (resolveToggle = () => resolve(realSetEnabled({ id, patch }))));

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(2));

    let removeCall!: Promise<void>;
    act(() => {
      removeCall = result.current.onRemovePlugin(result.current.plugins![0]!);
    });
    await waitFor(() => expect(result.current.rowSavingId).toBe("p1"));

    let toggleCall!: Promise<void>;
    act(() => {
      toggleCall = result.current.onToggleEnabled(result.current.plugins![1]!);
    });
    await waitFor(() => expect(result.current.rowSavingId).toBe("p2"));

    await act(async () => {
      resolveUninstall();
      await removeCall;
    });

    // p1's uninstall settling must not unlock p2, whose PATCH is still on the wire.
    expect(result.current.rowSavingId).toBe("p2");

    await act(async () => {
      resolveToggle();
      await toggleCall;
    });
    expect(result.current.rowSavingId).toBeNull();
  });

  /** The reverse order, so BOTH `finally` guards are proven rather than just the one that happens to
   *  settle first above (verified by mutation: unguarding `onToggleEnabled`'s arm survived the test
   *  above, and dies on this one). */
  it("a toggle settling first does not unlock a different row's still-outstanding removal", async () => {
    const port = createFakePluginsPort({
      plugins: [
        { id: "p1", name: "Removable", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] },
        { id: "p2", name: "Togglable", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] },
      ],
    });
    let resolveToggle!: () => void;
    const realSetEnabled = port.setPluginEnabled.bind(port);
    port.setPluginEnabled = ({ id, patch }) => new Promise((resolve) => (resolveToggle = () => resolve(realSetEnabled({ id, patch }))));
    let resolveUninstall!: () => void;
    const realUninstall = port.uninstallPlugin.bind(port);
    port.uninstallPlugin = ({ id }) => new Promise((resolve) => (resolveUninstall = () => resolve(realUninstall({ id }))));

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(2));

    let toggleCall!: Promise<void>;
    act(() => {
      toggleCall = result.current.onToggleEnabled(result.current.plugins![1]!);
    });
    await waitFor(() => expect(result.current.rowSavingId).toBe("p2"));

    let removeCall!: Promise<void>;
    act(() => {
      removeCall = result.current.onRemovePlugin(result.current.plugins![0]!);
    });
    await waitFor(() => expect(result.current.rowSavingId).toBe("p1"));

    await act(async () => {
      resolveToggle();
      await toggleCall;
    });

    expect(result.current.rowSavingId).toBe("p1");

    await act(async () => {
      resolveUninstall();
      await removeCall;
    });
    expect(result.current.rowSavingId).toBeNull();
  });
});

/**
 * X1 (2026-09-20 platform review, not in the original review — found while triaging it):
 * `reload()` has no generation guard and never calls `setError(null)` anywhere. Two consequences:
 * a transient failure of a post-write reload sticks forever (nothing ever clears `error` again), and
 * two reloads in flight at once (from two different rows' toggles — the single-flight guard is
 * per-row, see the `describe` above) can let an OLDER response overwrite a NEWER one if it settles
 * last.
 */
describe("X1: reload() generation guard", () => {
  it("a later successful reload clears a failed reload's error", async () => {
    const pluginA: AdminPluginDto = { id: "p1", name: "A", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] };
    const pluginB: AdminPluginDto = { id: "p2", name: "B", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [] };
    const port = createFakePluginsPort({ plugins: [pluginA, pluginB] });

    let listCall = 0;
    const listResponses: Array<() => Promise<{ plugins: AdminPluginDto[] }>> = [
      () => Promise.resolve({ plugins: [pluginA, pluginB] }), // initial mount load
      () => Promise.reject(new Error("reload failed")), // after toggling A
      () => Promise.resolve({ plugins: [pluginA, pluginB] }), // after toggling B
    ];
    port.listPlugins = () => listResponses[listCall++]!();

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(2));

    await act(async () => {
      await result.current.onToggleEnabled(pluginA);
    });
    await waitFor(() => expect(result.current.error).not.toBeNull());

    await act(async () => {
      await result.current.onToggleEnabled(pluginB);
    });
    // RED today: the error set by A's failed reload is never cleared, even though B's reload
    // that follows it succeeds.
    await waitFor(() => expect(result.current.error).toBeNull());
  });

  it("an older reload that settles last does not overwrite a newer one", async () => {
    const pluginA: AdminPluginDto = { id: "p1", name: "A", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] };
    const pluginB: AdminPluginDto = { id: "p2", name: "B", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] };
    const port = createFakePluginsPort({ plugins: [pluginA, pluginB] });

    let listCall = 0;
    let resolveD1!: (v: { plugins: AdminPluginDto[] }) => void;
    let resolveD2!: (v: { plugins: AdminPluginDto[] }) => void;
    const d1 = new Promise<{ plugins: AdminPluginDto[] }>((resolve) => (resolveD1 = resolve));
    const d2 = new Promise<{ plugins: AdminPluginDto[] }>((resolve) => (resolveD2 = resolve));
    port.listPlugins = () => {
      listCall += 1;
      if (listCall === 1) return Promise.resolve({ plugins: [pluginA, pluginB] }); // initial mount load
      if (listCall === 2) return d1; // A's post-toggle reload
      return d2; // B's post-toggle reload
    };

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(2));

    act(() => {
      void result.current.onToggleEnabled(pluginA);
    });
    await waitFor(() => expect(listCall).toBe(2));

    act(() => {
      void result.current.onToggleEnabled(pluginB);
    });
    await waitFor(() => expect(listCall).toBe(3));

    const aOn = { ...pluginA, enabled: true };
    const bOn = { ...pluginB, enabled: true };
    const bOff = { ...pluginB, enabled: false };

    // The NEWER reload (B's, d2) settles first...
    await act(async () => {
      resolveD2({ plugins: [aOn, bOn] });
      await Promise.resolve();
    });
    // ...then the OLDER reload (A's, d1) settles last. RED today: `d1`'s stale list wins and
    // overwrites `d2`'s newer one.
    await act(async () => {
      resolveD1({ plugins: [aOn, bOff] });
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.plugins).toEqual([aOn, bOn]));
  });

  // The `.catch` arm's own generation guard (3b16b07d5). The test above only proves the `.then` arm:
  // with the `.catch` guard removed, every test in this file still passed, and an older reload that
  // FAILED after a newer one had already succeeded put its error banner over a list that is current.
  it("an older reload that fails after a newer one succeeded does not raise its error", async () => {
    const pluginA: AdminPluginDto = { id: "p1", name: "A", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] };
    const pluginB: AdminPluginDto = { id: "p2", name: "B", version: "1.0.0", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] };
    const port = createFakePluginsPort({ plugins: [pluginA, pluginB] });

    let listCall = 0;
    let rejectD1!: (reason: Error) => void;
    let resolveD2!: (v: { plugins: AdminPluginDto[] }) => void;
    const d1 = new Promise<{ plugins: AdminPluginDto[] }>((_resolve, reject) => (rejectD1 = reject));
    const d2 = new Promise<{ plugins: AdminPluginDto[] }>((resolve) => (resolveD2 = resolve));
    port.listPlugins = () => {
      listCall += 1;
      if (listCall === 1) return Promise.resolve({ plugins: [pluginA, pluginB] }); // initial mount load
      if (listCall === 2) return d1; // A's post-toggle reload
      return d2; // B's post-toggle reload
    };

    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(2));

    act(() => {
      void result.current.onToggleEnabled(pluginA);
    });
    await waitFor(() => expect(listCall).toBe(2));
    act(() => {
      void result.current.onToggleEnabled(pluginB);
    });
    await waitFor(() => expect(listCall).toBe(3));

    const aOn = { ...pluginA, enabled: true };
    const bOn = { ...pluginB, enabled: true };

    // The NEWER reload (B's, d2) succeeds first...
    await act(async () => {
      resolveD2({ plugins: [aOn, bOn] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.plugins).toEqual([aOn, bOn]));

    // ...then the OLDER reload (A's, d1) fails. Flushed through several microtasks so its `.catch`
    // handler has certainly run before the assertion below.
    await act(async () => {
      rejectD1(new Error("stale reload failed"));
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });

    expect(result.current.error).toBeNull();
    expect(result.current.plugins).toEqual([aOn, bOn]);
  });
});

it("resolves inspector and removal targets from the current list, including missing ids", async () => {
  const plugin: AdminPluginDto = { id: "target", name: "Target", version: "1", source: "site", tier: "tier-1", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] };
  const port = createFakePluginsPort({ plugins: [plugin] });
  let finish!: (value: { plugins: AdminPluginDto[] }) => void;
  const pending = new Promise<{ plugins: AdminPluginDto[] }>(resolve => { finish = resolve; });
  port.listPlugins = () => pending;
  const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: key => key }));
  act(() => {
    result.current.onInspectPlugin(plugin.id);
    result.current.onRequestRemove(plugin);
  });
  expect(result.current.inspectedPlugin).toBeNull();
  expect(result.current.pendingRemovePlugin).toBeNull();
  await act(async () => { finish({ plugins: [plugin] }); await pending; });
  await waitFor(() => expect(result.current.inspectedPlugin).toEqual(plugin));
  expect(result.current.pendingRemovePlugin).toEqual(plugin);
  act(() => {
    result.current.onInspectPlugin("missing");
    result.current.onRequestRemove({ ...plugin, id: "missing" });
  });
  expect(result.current.inspectedPlugin).toBeNull();
  expect(result.current.pendingRemovePlugin).toBeNull();
  act(() => {
    result.current.onCloseInspector();
    result.current.onCancelRemove();
  });
  expect(result.current.inspectedPlugin).toBeNull();
  expect(result.current.pendingRemovePlugin).toBeNull();
});

describe("usePlugins — expanders, single-flight toggles and failed refreshes", () => {
  const PLUGIN: AdminPluginDto = { id: "p1", name: "Word Count", version: "1.0.0", source: "site", tier: "tier-3", status: "valid", enabled: false, quarantine: null, errors: [], conflicts: [] } as AdminPluginDto;

  it("toggles a row open and closed again", async () => {
    const port = createFakePluginsPort({ plugins: [PLUGIN] });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    act(() => result.current.onToggleExpanded({ id: "p1" }));
    expect(result.current.expandedIds.has("p1")).toBe(true);
    act(() => result.current.onToggleExpanded({ id: "p1" }));
    expect(result.current.expandedIds.has("p1")).toBe(false);
  });

  it("ignores a second toggle of the same row while the first is still saving", async () => {
    const port = createFakePluginsPort({ plugins: [PLUGIN] });
    let release!: () => void;
    const setEnabled = port.setPluginEnabled;
    const calls: string[] = [];
    port.setPluginEnabled = async ({ id, patch }) => {
      calls.push(id);
      await new Promise<void>((resolve) => { release = resolve; });
      return setEnabled({ id, patch });
    };
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    let first!: Promise<void>;
    act(() => { first = result.current.onToggleEnabled(PLUGIN); });
    await waitFor(() => expect(result.current.rowSavingId).toBe("p1"));
    await act(async () => { await result.current.onToggleEnabled(PLUGIN); });
    await act(async () => { release(); await first; });
    expect(calls).toEqual(["p1"]);
  });

  it("keeps an accepted removal when the list re-read after it fails, and exposes that failure", async () => {
    const port = createFakePluginsPort({ plugins: [PLUGIN] });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    port.listPlugins = async () => { throw new Error("list offline"); };
    await act(async () => { await result.current.onRemovePlugin(PLUGIN); });
    expect(port.plugins).toEqual([]);
    expect(result.current.rowError).toBeNull();
    await waitFor(() => expect(result.current.error).toBe("failed to load plugins"));
  });

  it("swallows a failed refresh-bus reload, leaving the read error to the query", async () => {
    try {
      const port = createFakePluginsPort({ plugins: [PLUGIN] });
      const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
      await waitFor(() => expect(result.current.plugins).toHaveLength(1));
      port.listPlugins = async () => { throw new Error("refresh offline"); };
      act(() => publishContentRefresh({ resources: ["plugins"] }));
      await waitFor(() => expect(result.current.error).toBe("failed to load plugins"));
    } finally {
      resetContentRefreshBus();
    }
  });
});

describe("usePlugins — provider settings card", () => {
  it("a saved card closes and leaves a '<Name> settings saved' notice until dismissed", async () => {
    const port = createFakePluginsPort({
      plugins: [{ id: "analytics-posthog", name: "PostHog", version: "1.0.0", source: "site", tier: "tier-3", status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [], providerSettings: true }],
    });
    const { result } = renderHook(() => usePlugins({ ...HOST_PLUGINS, port, locale: "en", t: (key: string) => key }));
    await waitFor(() => expect(result.current.plugins).toHaveLength(1));
    act(() => result.current.onOpenSettings("analytics-posthog"));
    expect(result.current.settingsPlugin?.id).toBe("analytics-posthog");

    act(() => result.current.onSettingsSaved());
    expect(result.current.settingsPlugin).toBeNull();
    expect(result.current.settingsNotice).toBe("PostHog settings saved");

    act(() => result.current.dismissSettingsNotice());
    expect(result.current.settingsNotice).toBeNull();
  });
});
