import { act, renderHook, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminSiteActivation, AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { ApiError } from "@/lib/admin-http/request";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { SITES_RESOURCE } from "../rules";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { createFakeSitesPort, defaultSitesPort, useHostSitesSnapshot } from "../hooks/sites-dependencies.hooks";
import { useSites, useWiredSites } from "../hooks/use-sites.hooks";

/**
 * @file `useSites` — the Sites screen's one read and two writes, driven against
 * `createFakeSitesPort` with real `fetch` stubbed, so no assertion here is about a URL or an HTTP
 * method. Same shape as `use-deployment-overview.unit.test.tsx`.
 *
 * The load-bearing case is the last describe block: an Activate must NOT move the serving marker.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const fakeT = (key: string): string => key;

describe("Sites port contracts", () => {
  it("unconfigured fake writes reject explicitly and leave the snapshot intact", async () => {
    const snapshot = snapshotFixture();
    const port = createFakeSitesPort({ snapshot: snapshot });
    await expect(port.manageLocalSite!({ name: "alpha", action: "switch" })).rejects.toThrow("manageLocalSite was not expected");
    await expect(port.createSite({ name: "gamma" })).rejects.toThrow("createSite was not expected");
    await expect(port.activateSite({ name: "beta" })).rejects.toThrow("activateSite was not expected");
    await expect(port.listSites()).resolves.toEqual(snapshot);
    await expect(port.listTokenSignInPlugins()).resolves.toEqual({ plugins: [] });
  });

  const base = "/api/admin/v1/workspaces/workspace-local/system/sites";
  it.each([
    { name: "listSites", run: () => defaultSitesPort.listSites(), path: "", method: "GET", body: undefined, response: snapshotFixture() },
    { name: "createSite", run: () => defaultSitesPort.createSite({ name: "gamma", adminPassword: "fixture-password" }), path: "", method: "POST", body: { name: "gamma", adminPassword: "fixture-password" }, response: { site: { name: "gamma", dir: "/sites/gamma", siteId: "gamma-id" } } },
    { name: "listTokenSignInPlugins", run: () => defaultSitesPort.listTokenSignInPlugins(), path: "/token-sign-in-plugins", method: "GET", body: undefined, response: { plugins: [{ pluginId: "example", displayName: "Example", helpUrl: "https://example.com/token" }] } },
    { name: "activateSite", run: () => defaultSitesPort.activateSite({ name: "beta" }), path: "/beta/activate", method: "POST", body: undefined, response: { ok: true, activeSiteName: "beta", restartRequired: true, restartInstructions: "Restart the server." } },
    { name: "manageLocalSite", run: () => defaultSitesPort.manageLocalSite!({ name: "alpha", action: "trash", confirmed: true, checked: true }), path: "/alpha/trash", method: "POST", body: { confirmed: true, checked: true }, response: { trashed: true } },
  ])("the live $name binding preserves the API request and response contract", async ({ run, path, method, body, response }) => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      expect(url).toBe(`${base}${path}`);
      expect(init?.method ?? "GET").toBe(method);
      requests.push({ url, method: init?.method ?? "GET", body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return Response.json(response);
    });
    try {
      await expect(run()).resolves.toEqual(response);
      expect(requests).toEqual([{ url: `${base}${path}`, method, body }]);
    } finally { vi.unstubAllGlobals(); }
  });
});

function snapshotFixture(overrides: Partial<AdminSitesSnapshot> = {}): AdminSitesSnapshot {
  return {
    switchingEnabled: true,
    sites: [
      { name: "alpha", dir: "/repo/sites/alpha", displayName: "Alpha", createdAt: "2026-01-01T00:00:00.000Z", active: true },
      { name: "beta", dir: "/repo/sites/beta", displayName: "Beta", createdAt: "2026-02-01T00:00:00.000Z", active: false },
    ],
    currentSite: { dir: "/repo/sites/alpha", name: "alpha", dirOverridden: false, listed: true },
    persistedSiteName: null,
    ...overrides,
  };
}

describe("useSites — list", () => {
  it("loads through the injected port, with no fetch involved", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeSitesPort({ snapshot: snapshotFixture() });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });

    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    expect(result.current.sites.map((site) => site.name)).toEqual(["alpha", "beta"]);
    expect(result.current.switchingEnabled).toBe(true);
    expect(networkMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("reports a first-load failure without inventing an empty site list", async () => {
    const port = createFakeSitesPort({ snapshot: () => Promise.reject(new Error("server down")) });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });

    await waitFor(() => expect(result.current.listStatus).toBe("error"));
    expect(result.current.snapshot).toBeUndefined();
    expect(result.current.sites).toEqual([]);
    // Never `true` on a failed load — a mid-load screen must not offer a write it cannot know is allowed.
    expect(result.current.switchingEnabled).toBe(false);
  });
});

it("the SQLite-only screen never requests optional token fields or sends a stop-serving request", async () => {
  const routes: string[] = [];
  const sitesPath = "/api/admin/v1/workspaces/workspace-local/system/sites";
  const fetchSites = async (input: RequestInfo | URL) => {
    const route = String(input);
    if (route.includes("/settings/effective?namespace=core.language")) return Response.json({ data: [] });
    routes.push(route);
    return route === sitesPath ? Response.json(snapshotFixture()) : Response.json({}, { status: 404 });
  };
  vi.stubGlobal("fetch", fetchSites);
  try {
    const { result } = renderHook(() => useWiredSites(), { wrapper });
    await waitFor(() => expect(result.current.listStatus).toBe("success"));
    expect(result.current.pluginTokens.fields).toEqual([]);
    await expect(defaultSitesPort.manageLocalSite!({ name: "alpha", action: "stop-serving" })).rejects.toThrow("unavailable");
    expect(routes).toEqual([sitesPath]);
  } finally { vi.unstubAllGlobals(); }
});

describe("useSites — create", () => {
  it("creates through the port, clears the field, and names what it made", async () => {
    const snapshot = snapshotFixture();
    const gamma = { name: "gamma", dir: "/repo/sites/gamma", displayName: "Gamma", createdAt: "2026-03-01T00:00:00.000Z", active: false };
    const createSite = vi.fn().mockImplementation(async () => {
      snapshot.sites.push(gamma);
      return { site: { name: "gamma", dir: "/repo/sites/gamma", siteId: "id-1" } };
    });
    const port = createFakeSitesPort({ snapshot: () => Promise.resolve({ ...snapshot, sites: [...snapshot.sites] }) }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("gamma"));
    await act(async () => {
      result.current.createSite();
    });

    await waitFor(() => expect(result.current.createdName).toBe("gamma"));
    expect(createSite).toHaveBeenCalledWith({ name: "gamma" });
    // Hidden creation (R1f): the admin never sends a storage choice; only `tovu init --storage` sets one.
    expect(Object.keys(createSite.mock.calls[0][0] as object)).toEqual(["name"]);
    expect(result.current.createdAdminLogin).toBe("Admin login: admin / the default password — change it later under Users");
    expect(result.current.createName).toBe("");
    await waitFor(() => expect(result.current.sites).toEqual([...snapshotFixture().sites, gamma]));
  });

  it("refuses to submit an invalid name — the port is never called", async () => {
    const createSite = vi.fn();
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("Bad Name!"));
    expect(result.current.createNameError).toBe("Use lowercase letters, digits, and dashes only.");

    await act(async () => {
      result.current.createSite();
    });
    expect(createSite).not.toHaveBeenCalled();
  });

  it("says nothing about an untouched empty field", async () => {
    const port = createFakeSitesPort({ snapshot: snapshotFixture() });
    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    expect(result.current.createNameError).toBeNull();
  });

  it("surfaces the occupied-folder conflict in this feature's own words", async () => {
    const createSite = vi.fn().mockRejectedValue(new ApiError({ message: "dir not empty", status: 409 }, { code: "SITE_ALREADY_EXISTS" }));
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("alpha"));
    await act(async () => {
      result.current.createSite();
    });

    await waitFor(() => expect(result.current.writeError).toBe("A folder with that name already exists under sites/."));
  });

  it("falls back to the server's own message for a code it has no copy for", async () => {
    const createSite = vi.fn().mockRejectedValue(new ApiError({ message: "internal error", status: 500 }, { code: "INTERNAL_ERROR" }));
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("gamma"));
    await act(async () => {
      result.current.createSite();
    });

    await waitFor(() => expect(result.current.writeError).toBe("internal error"));
  });

  it("ignores a second createSite call while the first is still in flight — a genuine no-op, not a second request", async () => {
    let resolveCreate!: (value: { site: { name: string; dir: string; siteId: string } }) => void;
    const createSite = vi.fn(
      () =>
        new Promise<{ site: { name: string; dir: string; siteId: string } }>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("gamma"));
    // Two clicks before the first request ever resolves — the doc comment on `createSite` already
    // claims this is a no-op; this test is what actually proves it. Both clicks are synchronous
    // (same tick) — `mutate` only reaches the port on a later microtask, so the guard has to be
    // a synchronous check-then-set, not a wait for `creating`/`status` to reflect the first click.
    act(() => result.current.createSite());
    act(() => result.current.createSite());

    // The port call itself is a microtask away — wait for it, then confirm there is only ever one.
    await waitFor(() => expect(createSite).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveCreate({ site: { name: "gamma", dir: "/repo/sites/gamma", siteId: "id-1" } });
    });
    await waitFor(() => expect(result.current.createdName).toBe("gamma"));
    // Still just the one request — the second click never reached the port at all.
    expect(createSite).toHaveBeenCalledTimes(1);
  });
});

describe("useSites — createdName staleness", () => {
  it("clears the success banner's name as soon as the operator types a new one, not just at the next submit", async () => {
    const createSite = vi.fn().mockResolvedValue({ site: { name: "gamma", dir: "/repo/sites/gamma", siteId: "id-1" } });
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("gamma"));
    await act(async () => {
      result.current.createSite();
    });
    await waitFor(() => expect(result.current.createdName).toBe("gamma"));

    // The operator starts typing an unrelated next name — the "Created." banner must not still
    // claim credit for it.
    act(() => result.current.setCreateName("delta"));
    expect(result.current.createdName).toBeNull();
  });
});

describe("useSites — activate does NOT switch anything", () => {
  it("keeps the serving marker on the site the server is still bound to, and marks the choice pending", async () => {
    // The server re-derives `currentSite` from what it actually booted with, so the refetch after
    // an activate returns the SAME `currentSite` and only gains `persistedSiteName`. This fixture is
    // that exact sequence — an optimistic hook would fail here.
    let listCall = 0;
    const port = createFakeSitesPort(
      { snapshot: () => {
        listCall += 1;
        return Promise.resolve(listCall === 1 ? snapshotFixture() : snapshotFixture({ persistedSiteName: "beta" }));
      } },
      {
        activateSite: ({ name }: { name: string }) =>
          Promise.resolve({ ok: true, activeSiteName: name, restartRequired: true, restartInstructions: "Restart `npm run dev`." }),
      },
    );

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    expect(result.current.outlook).toEqual({ kind: "none" });

    await act(async () => {
      result.current.activate("beta");
    });

    await waitFor(() => expect(result.current.outlook).toEqual({ kind: "pending", name: "beta" }));
    // The load-bearing assertion: the live binding did not move.
    expect(result.current.snapshot?.currentSite.name).toBe("alpha");
    expect(result.current.activatingName).toBeNull();
  });

  it("reports a post-activation navigation failure without exposing its message", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const port = {
      ...createFakeSitesPort({ snapshot: snapshotFixture() }, {
        activateSite: async ({ name }: { name: string }) => ({ ok: true, activeSiteName: name, restartRequired: false, restartInstructions: "", url: "/" }),
      }),
      openSite: () => { throw new Error("private-token"); },
    };
    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    await act(async () => { result.current.activate("beta"); });
    await waitFor(() => expect(logError).toHaveBeenCalledWith("[sites] Could not finish handling site activation", "Error"));
    expect(result.current.activatingName).toBeNull();
    logError.mockRestore();
  });

  it("reports a pending choice TOVU_SITE_DIR would defeat as ignored, not as queued", async () => {
    const port = createFakeSitesPort(
      { snapshot: snapshotFixture({
        persistedSiteName: "beta",
        currentSite: { dir: "/elsewhere/alpha", name: "alpha", dirOverridden: true, listed: false },
      }) },
    );

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });

    await waitFor(() => expect(result.current.outlook).toEqual({ kind: "pending-ignored", name: "beta" }));
  });

  it("surfaces the capability refusal rather than pretending the choice was saved", async () => {
    const port = createFakeSitesPort({ snapshot: snapshotFixture({ switchingEnabled: false }) }, {
      activateSite: () => Promise.reject(new ApiError({ message: "disabled", status: 403 }, { code: "SITE_SWITCHING_DISABLED" })),
    });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    await act(async () => {
      result.current.activate("beta");
    });

    await waitFor(() => expect(result.current.writeError).toBe("Site switching is turned off on this deployment."));
    expect(result.current.activatingName).toBeNull();
    expect(result.current.outlook).toEqual({ kind: "none" });
  });
});

describe("useSites — activate race safety", () => {
  it("the LAST-clicked activate wins even when an earlier click's response arrives after it", async () => {
    const deferred: Record<string, { promise: Promise<AdminSiteActivation>; resolve: (value: AdminSiteActivation) => void }> = {};
    const activateSite = vi.fn(({ name }: { name: string }) => {
      let resolve!: (value: AdminSiteActivation) => void;
      const promise = new Promise<AdminSiteActivation>((r) => {
        resolve = r;
      });
      deferred[name] = { promise, resolve };
      return promise;
    });
    const openSite = vi.fn();
    const port = { ...createFakeSitesPort({ snapshot: snapshotFixture() }, { activateSite }), openSite };

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    // Two rapid clicks on different rows: alpha first, beta second — beta is the operator's actual,
    // final choice.
    act(() => result.current.activate("alpha"));
    act(() => result.current.activate("beta"));
    // Activations reach the server one at a time (see `activateChainRef`), so only alpha is in
    // flight — beta waits for it. `mutate` invokes the mutation function on a microtask.
    await waitFor(() => expect(activateSite).toHaveBeenCalledTimes(1));
    expect(activateSite).toHaveBeenLastCalledWith({ name: "alpha" });

    // alpha settles while beta is still queued: alpha is stale (beta was clicked after it), so its
    // result must not be shown and must not clear beta's busy state.
    await act(async () => {
      deferred.alpha.resolve({ ok: true, activeSiteName: "alpha", restartRequired: true, restartInstructions: "Restart alpha.", url: "/alpha/admin/" });
      await deferred.alpha.promise;
    });
    await waitFor(() => expect(activateSite).toHaveBeenCalledTimes(2));
    expect(activateSite).toHaveBeenLastCalledWith({ name: "beta" });
    expect(openSite).not.toHaveBeenCalled();
    expect(result.current.activatingName).toBe("beta");

    await act(async () => {
      deferred.beta.resolve({ ok: true, activeSiteName: "beta", restartRequired: true, restartInstructions: "Restart beta.", url: "/beta/admin/" });
      await deferred.beta.promise;
    });
    await waitFor(() => expect(openSite).toHaveBeenCalledExactlyOnceWith({ url: "/beta/admin/" }));

    // The operator's LAST click (beta) is what is shown, and what the server received last.
    await waitFor(() => expect(result.current.activatingName).toBeNull());
  });
});

describe("useSites — write error precedence", () => {
  it.each([
    { inFlight: "createSite" as const, second: "activate" as const },
    { inFlight: "activate" as const, second: "createSite" as const },
  ])("still reports a $inFlight failure that lands after $second was started", async ({ inFlight }) => {
    let fail: (error: Error) => void = () => {};
    const pending = () => new Promise<never>((_resolve, reject) => { fail = reject; });
    const succeed = {
      createSite: vi.fn().mockResolvedValue({ site: { name: "gamma", dir: "/repo/sites/gamma", siteId: "id-1" } }),
      activateSite: vi.fn().mockResolvedValue({ ok: true, activeSiteName: "beta", restartRequired: true, restartInstructions: "Restart beta." }),
    };
    const writes = inFlight === "createSite"
      ? { createSite: vi.fn(pending), activateSite: succeed.activateSite }
      : { createSite: succeed.createSite, activateSite: vi.fn(pending) };
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, writes);
    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    act(() => result.current.setCreateName("gamma"));
    const start = { createSite: () => result.current.createSite(), activate: () => result.current.activate("beta") };

    await act(async () => { start[inFlight](); });
    await act(async () => { start[inFlight === "createSite" ? "activate" : "createSite"](); });
    await act(async () => { fail(new ApiError({ message: "dir not empty", status: 409 }, { code: "SITE_ALREADY_EXISTS" })); });

    await waitFor(() => expect(result.current.writeError).not.toBeNull());
  });

  it("does not let a stale Create failure mask a later, successful Activate", async () => {
    const createSite = vi.fn().mockRejectedValue(new ApiError({ message: "dir not empty", status: 409 }, { code: "SITE_ALREADY_EXISTS" }));
    const activateSite = vi
      .fn()
      .mockResolvedValue({ ok: true, activeSiteName: "beta", restartRequired: true, restartInstructions: "Restart beta." });
    const port = createFakeSitesPort({ snapshot: snapshotFixture() }, { createSite, activateSite });

    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => result.current.setCreateName("alpha"));
    await act(async () => {
      result.current.createSite();
    });
    await waitFor(() => expect(result.current.writeError).not.toBeNull());

    await act(async () => {
      result.current.activate("beta");
    });

    await waitFor(() => expect(activateSite).toHaveBeenCalledExactlyOnceWith({ name: "beta" }));
    await waitFor(() => expect(result.current.activatingName).toBeNull());
    // The earlier Create failure must not still be latched over this later, successful Activate.
    expect(result.current.writeError).toBeNull();
  });
});

/**
 * The server persists whichever activation it processes LAST (`system/sites.ts` awaits the
 * permission check before `persistActiveSite`), so two activations in flight at once can leave the
 * server on the earlier choice while this screen reports the later one. The row buttons are all
 * disabled while one activation is pending, so only a same-tick second call reaches this — but the
 * hook accepts one, and must not let the UI and the server disagree when it does.
 */
describe("useSites — two activations back to back persist the one the screen reports", () => {
  it("sends the second activation only after the first settles, so the server ends on the last-called site", async () => {
    let persisted: string | null = null;
    const pending: Array<() => void> = [];
    let maxInFlight = 0;
    let inFlight = 0;
    const activateSite = vi.fn(
      ({ name }: { name: string }) =>
        new Promise<AdminSiteActivation>((resolve) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          pending.push(() => {
            persisted = name;
            inFlight -= 1;
            resolve({ ok: true, activeSiteName: name, restartRequired: true, restartInstructions: `Restart ${name}.`, url: `/${name}/admin/` });
          });
        }),
    );
    const openSite = vi.fn();
    const port = { ...createFakeSitesPort({ snapshot: async () => snapshotFixture({ persistedSiteName: persisted }) }, { activateSite }), openSite };
    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());

    act(() => {
      result.current.activate("alpha");
      result.current.activate("beta");
    });
    // Release the NEWEST pending request each round — the network order that leaves the earlier
    // choice written last.
    for (let round = 0; round < 20; round += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        pending.pop()?.();
      });
      if (activateSite.mock.calls.length === 2 && pending.length === 0) break;
    }
    await waitFor(() => expect(result.current.activatingName).toBeNull());

    expect(openSite).toHaveBeenCalledExactlyOnceWith({ url: "/beta/admin/" });
    await waitFor(() => expect(result.current.outlook).toEqual({ kind: "pending", name: "beta" }));
    expect(persisted).toBe("beta");
    expect(maxInFlight).toBe(1);
    expect(activateSite.mock.calls.map(([{ name }]) => name)).toEqual(["alpha", "beta"]);
  });
});

describe("useSites — content refresh bus", () => {
  afterEach(() => resetContentRefreshBus());

  it("adopts a server-side site change after a sites refresh", async () => {
    let snapshot = snapshotFixture();
    const port = createFakeSitesPort({ snapshot: async () => snapshot });
    const { result, unmount } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.sites.map((site) => site.name)).toEqual(["alpha", "beta"]));
    snapshot = snapshotFixture({ sites: [{ ...snapshot.sites[0]!, name: "gamma", displayName: "Gamma" }] });
    expect(result.current.sites.map((site) => site.name)).toEqual(["alpha", "beta"]);
    act(() => publishContentRefresh({ resources: [SITES_RESOURCE] }));
    await waitFor(() => expect(result.current.sites.map((site) => site.name)).toEqual(["gamma"]));
    expect(result.current.sites[0]?.displayName).toBe("Gamma");
    unmount();
  });
});

it("does not request the sidebar's site list until it is enabled", async () => {
  const snapshot = snapshotFixture();
  const listSites = vi.fn(async () => snapshot);
  const { result, rerender } = renderHook(({ enabled }) => useHostSitesSnapshot({ port: { listSites } }, { enabled }), {
    initialProps: { enabled: false }, wrapper,
  });
  await act(async () => {});
  expect(listSites).not.toHaveBeenCalled();
  rerender({ enabled: true });
  await waitFor(() => expect(listSites).toHaveBeenCalledExactlyOnceWith());
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
});

it("opens the selected site's own admin address through the browser", () => {
  const assign = vi.fn();
  vi.stubGlobal("window", { location: { assign } });
  try {
    defaultSitesPort.openSite!({ url: "https://site-b.example.test/admin/" });
    expect(assign).toHaveBeenCalledExactlyOnceWith("https://site-b.example.test/admin/");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("the wired sites hook releases Create after a malformed success and accepts the next valid reply", async () => {
  const request = "/api/admin/v1/workspaces/workspace-local/system/sites";
  const diag = vi.spyOn(console, "error").mockImplementation(() => {});
  const creates: unknown[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/settings/effective?namespace=core.language")) return Response.json({ data: [] });
    if (url === request && (init?.method ?? "GET") === "GET") return Response.json(snapshotFixture());
    if (url === `${request}/token-sign-in-plugins`) return Response.json({ plugins: [] });
    if (url === request && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      creates.push(body);
      if (creates.length === 1) return Response.json({});
      return Response.json({ site: { name: body.name, dir: "/sites/gamma", siteId: "gamma-1" } });
    }
    return Response.json({ error: "Unexpected request" }, { status: 404 });
  });
  try {
    const { result } = renderHook(() => useWiredSites(), { wrapper });
    await waitFor(() => expect(result.current.snapshot?.currentSite.name).toBe("alpha"));
    act(() => result.current.setCreateName("gamma"));
    await act(async () => result.current.createSite());
    await waitFor(() => expect(diag).toHaveBeenCalledWith("[sites] Could not finish handling the created site", "TypeError"));
    expect(result.current.createdName).toBeNull();
    expect(result.current.createName).toBe("gamma");
    await act(async () => result.current.createSite());
    await waitFor(() => expect(result.current.createdName).toBe("gamma"));
    expect(creates).toEqual([{ name: "gamma" }, { name: "gamma" }]);
  } finally {
    diag.mockRestore();
    vi.unstubAllGlobals();
  }
});
