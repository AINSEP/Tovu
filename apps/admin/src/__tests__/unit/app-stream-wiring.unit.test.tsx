import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { expect, it, vi } from "vitest";
import { useAdminSession, useAgentPageBridge } from "../../App.hooks";
import { adminFrontendTabId } from "@jini-ai/admin/shell/lib/admin-frontend-session";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import type { FrontendSessionBridge, createFrontendSessionBridge } from "@jini-ai/chat/react";

/** sseshare: the app passes identity and the visibility-managed page-stream adapter via DI. */
it("scopes shared settings to the current principal and disposes on logout", async () => {
  const subscriptions: { workspace: string; principal?: string; closed: boolean }[] = [];
  const { result, unmount } = renderHook(() => useAdminSession({}, {
    sessionApi: {
      me: async () => ({ user: { id: "owner-a", username: "admin" }, effectivePermissions: [] }),
      signInLocalOwner: async () => ({ user: { id: "owner-a" } }),
      redeemBootSession: async () => ({ user: { id: "owner-a" } }),
      logout: async () => ({ ok: true }),
    },
    location: { hostname: "example.com", hash: "", pathname: "/admin/", search: "" },
    history: { replaceState() {} }, subscribeUnauthenticated: () => () => {},
    subscribeSettingsChanges: ({ workspaceId }, options) => {
      const entry = { workspace: workspaceId, principal: options?.principalId, closed: false };
      subscriptions.push(entry);
      return () => { entry.closed = true; };
    },
  }));
  await waitFor(() => expect(result.current.checking).toBe(false));
  expect(subscriptions).toHaveLength(1);
  expect(subscriptions[0]!.principal).toBe("owner-a");
  await act(async () => result.current.logout());
  expect(subscriptions[0]!.closed).toBe(true);
  unmount();
});

it("uses the tab-stream adapter in the bridge's openStream port", () => {
  let openStream: Parameters<typeof createFrontendSessionBridge>[0]["openStream"] | undefined;
  let headers: Parameters<typeof createFrontendSessionBridge>[0]["headers"];
  let closed = false;
  const stream = Object.assign(new EventTarget(), { close() {} }) as unknown as EventSource;
  const openTabStream = vi.fn(() => stream);
  const bridge: FrontendSessionBridge = {
    ready: Promise.resolve({ sessionId: "a", bindToken: "b" }), bindToken: () => "b",
    rebind: async () => ({ sessionId: "a", bindToken: "b" }),
    close: () => { closed = true; },
    bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
  };
  const createBridge: typeof createFrontendSessionBridge = (required) => {
    openStream = required.openStream;
    headers = required.headers;
    return bridge;
  };
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge, openStream: openTabStream }));
  act(() => result.current.setContentEl(document.createElement("main")));
  const streamHeaders = { ...headers!(), "x-frontend-bind-token": "resume-fixture" };
  expect(openStream!({ url: "/api/frontend-sessions/stream?capability=page.click", headers: streamHeaders })).toBe(stream);
  expect(openTabStream).toHaveBeenCalledExactlyOnceWith(
    { url: `/api/frontend-sessions/stream?capability=page.click&tabId=${encodeURIComponent(adminFrontendTabId)}`, headers: streamHeaders },
    // The host-built stream ports (rv-g FIX 3: Jini constructs no default ports).
    { ports: expect.objectContaining({ orFallbackSync: expect.any(Function) }), fetch: expect.any(Function) },
  );
  expect(headers!()).toEqual({ "x-frontend-tab-id": adminFrontendTabId });
  unmount();
  expect(closed).toBe(true);
});

/** Re-targeting the page root (a remount of the content area) must close the old bridge and expose
 *  the new one; detaching the root entirely must close it and clear `agentBridge` so nothing keeps
 *  routing `page.*` calls through a closed relay. */
it("closes the previous bridge when the content root changes, and clears it when the root detaches", () => {
  const made: Array<FrontendSessionBridge & { closed: boolean }> = [];
  const createBridge: typeof createFrontendSessionBridge = () => {
    const bridge = {
      closed: false,
      ready: Promise.resolve({ sessionId: `s${made.length}`, bindToken: "b" }), bindToken: () => "b",
      rebind: async () => ({ sessionId: "attached", bindToken: "b" }),
      close: () => { bridge.closed = true; },
      bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
    };
    made.push(bridge);
    return bridge;
  };
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  expect(result.current.agentBridge).toBeNull();

  act(() => result.current.setContentEl(document.createElement("main")));
  expect(made).toHaveLength(1);
  expect(result.current.agentBridge).toBe(made[0]);

  act(() => result.current.setContentEl(document.createElement("main")));
  expect(made).toHaveLength(2);
  expect(made[0].closed).toBe(true);
  expect(made[1].closed).toBe(false);
  expect(result.current.agentBridge).toBe(made[1]);

  act(() => result.current.setContentEl(null));
  expect(made[1].closed).toBe(true);
  expect(result.current.agentBridge).toBeNull();
  unmount();
});

it("invalidates pending page clicks on navigation away and back without replacing the live bridge", () => {
  let callbacks: NonNullable<Parameters<typeof createFrontendSessionBridge>[1]> | undefined;
  const bridge: FrontendSessionBridge = {
    ready: Promise.resolve({ sessionId: 'a', bindToken: 'b' }), bindToken: () => 'b',
    rebind: async () => ({ sessionId: 'a', bindToken: 'b' }), close: () => {},
    bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
  };
  const createBridge: typeof createFrontendSessionBridge = (_required, options) => { callbacks = options; return bridge; };
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  act(() => result.current.setContentEl(document.createElement('main')));
  const readAction = { invocationId: 'read', capabilityId: 'page.find_elements', input: {} };
  const before = callbacks!.onBeforeResponse!({ action: readAction, output: { elements: [] } }) as { navigationRevision: number };
  act(() => navigate({ routePath: '/confirmation-navigation-away' }));
  act(() => navigate({ routePath: '/confirmation-navigation-back' }));
  expect(result.current.agentBridge).toBe(bridge);
  const action = { invocationId: 'click', capabilityId: 'page.click', input: { handle: 'same-control', __frontendNavigationRevision: before.navigationRevision } };
  expect(() => callbacks!.preparePageInput!({ action })).toThrow(/page changed/i);
  const current = callbacks!.onBeforeResponse!({ action: readAction, output: { elements: [] } }) as { navigationRevision: number };
  expect(current.navigationRevision).toBe(before.navigationRevision + 2);
  expect(callbacks!.preparePageInput!({ action: { ...action, input: { ...action.input, __frontendNavigationRevision: current.navigationRevision } } })).toEqual({ handle: 'same-control' });
  unmount();
});
