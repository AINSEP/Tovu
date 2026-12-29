import { PUBLISH_CONTENT_CAPABILITY } from "@tovu/publish-content-ui";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAdminWebMcpTool, useAgentPageBridge } from "../../App.hooks";

import { PAGE_CAPABILITIES, type WebMcpToolRegistration } from "@jini-ai/agentic";
import type { FrontendSessionBridge } from "@jini-ai/chat/react";
import { browserAgentSettingsPort } from "../../features/webmcp/browser-agent-settings.hooks";
import { adminFrontendTabId, subscribeToAdminPageSurfaces } from "@jini-ai/admin/shell/lib/admin-frontend-session";
import { navigate } from "@jini-ai/admin/shell/lib/router";

// Inject the transport factory; no module replacement or network is needed for page registration.
const createBridge = vi.fn((): FrontendSessionBridge => ({
  ready: Promise.resolve({ sessionId: "session-1", bindToken: "bind-1" }),
  rebind: async () => ({ sessionId: "session-1", bindToken: "bind-1" }),
  bindToken: () => "bind-1", close: vi.fn(),
  bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
}));

// The admin's DOM driver has no file upload or page screenshot implementation.
const adminPageToolIds = PAGE_CAPABILITIES.map(({ id }) => id)
  .filter(id => id !== "page.upload_file" && id !== "page.screenshot");

const documentContextDescriptor = Object.getOwnPropertyDescriptor(document, "modelContext");
const navigatorContextDescriptor = Object.getOwnPropertyDescriptor(navigator, "modelContext");

afterEach(() => {
  vi.restoreAllMocks();
  act(() => browserAgentSettingsPort.setEnabled({ enabled: true }));
  createBridge.mockClear();
  for (const [target, descriptor] of [[document, documentContextDescriptor], [navigator, navigatorContextDescriptor]] as const) {
    if (descriptor) Object.defineProperty(target, "modelContext", descriptor);
    else Reflect.deleteProperty(target, "modelContext");
  }
});

/**
 * @file `App.hooks.ts`'s `registerAdminWebMcpTool` — publish-criteria plan §4 S5 ("WebMCP on"),
 * the owner's 09-22 decision that WebMCP stays on now that P0 (plan §3 item 2) has removed the
 * Publish button's agent handle.
 *
 * Extracted as a plain function for the same reason `buildAdminCapabilityExecutors` (tested in
 * `app-hooks-admin-capability-executors.unit.test.tsx`) is: testable with no `EventSource`, no
 * `document.modelContext`/`navigator.modelContext` browser globals, and no React render. The real
 * `useAgentPageBridge` effect calls this with its own `executors` (from
 * `buildAdminCapabilityExecutors`) and an `AbortController` it aborts on cleanup — this file drives
 * that same contract directly.
 */

describe("registerAdminWebMcpTool", () => {
  it("a disabled browser-agent setting refuses new registrations", () => {
    act(() => browserAgentSettingsPort.setEnabled({ enabled: false }));
    const registerTool = vi.fn();
    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: new AbortController().signal }, { modelContext: { registerTool } });
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("an unattached frontend bridge logs its failure and is still closed on unmount", async () => {
    const failure = new Error("frontend session unavailable");
    const close = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    createBridge.mockReturnValueOnce({
      ready: Promise.reject(failure), rebind: async () => { throw failure; }, bindToken: () => "", close,
      bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
    });
    const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
    await act(async () => result.current.setContentEl(document.createElement("main")));
    expect(error).toHaveBeenCalledWith("[admin] page control never attached", failure);
    expect(result.current.agentBridge).not.toBeNull();
    unmount();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["synchronous", "asynchronous"] as const)("a %s publish registration failure records one incident without breaking the shell", async (mode) => {
    const failure = new Error("browser host refused registration");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
    const registerTool = () => {
      if (mode === "synchronous") throw failure;
      return Promise.reject(failure);
    };
    expect(() => registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: new AbortController().signal }, {
      modelContext: { registerTool }, reportFailure,
    })).not.toThrow();
    await Promise.resolve();
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith({
      error: failure, operation: "admin.webmcp.publish.register", capabilityId: PUBLISH_CONTENT_CAPABILITY.id,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("a host failure after registration was aborted records no incident", async () => {
    const controller = new AbortController();
    let rejectRegistration!: (error: Error) => void;
    const registration = new Promise<void>((_, reject) => { rejectRegistration = reject; });
    const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: controller.signal }, { modelContext: { registerTool: () => registration }, reportFailure });
    controller.abort();
    rejectRegistration(new Error("closed host"));
    await Promise.resolve();
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("a host that aborts while throwing records no incident", () => {
    const controller = new AbortController();
    const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: controller.signal }, { modelContext: { registerTool: () => {
      controller.abort();
      throw new Error("closed host");
    } }, reportFailure });
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("an already-aborted registration never reaches the browser host", () => {
    const controller = new AbortController();
    controller.abort();
    const registerTool = vi.fn();
    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: controller.signal }, { modelContext: { registerTool } });
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("a retained publish callback refuses execution after its registration closes", async () => {
    const registerTool = vi.fn();
    const executor = vi.fn();
    const controller = new AbortController();
    registerAdminWebMcpTool({ executors: { "admin.": executor }, signal: controller.signal }, { modelContext: { registerTool } });
    controller.abort();
    await expect(registerTool.mock.calls[0][0].execute({})).rejects.toThrow("WebMCP admin access is disabled or closed");
    expect(executor).not.toHaveBeenCalled();
  });

  it("registers exactly one WebMCP tool, named admin.publish_content, when a model context is given", () => {
    const registerTool = vi.fn();
    const executors = { "admin.": vi.fn() };
    const controller = new AbortController();

    registerAdminWebMcpTool({ executors, signal: controller.signal }, { modelContext: { registerTool } });

    expect(registerTool).toHaveBeenCalledTimes(1);
    const [registration] = registerTool.mock.calls[0]!;
    expect(registration.name).toBe(PUBLISH_CONTENT_CAPABILITY.id);
    expect(registration.inputSchema).toEqual(PUBLISH_CONTENT_CAPABILITY.inputSchema);
  });

  it("calling its execute forwards to the SAME admin. executor buildAdminCapabilityExecutors builds — one implementation behind both doors", async () => {
    const registerTool = vi.fn();
    const adminExecutor = vi.fn().mockResolvedValue("planned");
    const executors = { "admin.": adminExecutor };
    const controller = new AbortController();

    registerAdminWebMcpTool({ executors, signal: controller.signal }, { modelContext: { registerTool } });
    const [registration] = registerTool.mock.calls[0]!;
    const result = await registration.execute({ types: ["page"] });

    expect(adminExecutor).toHaveBeenCalledWith(PUBLISH_CONTENT_CAPABILITY.id, { types: ["page"] });
    expect(result).toBe("planned");
  });

  it("projects an unexpected publish failure and leaves schema refusals incident-free", async () => {
    const registerTool = vi.fn<(tool: WebMcpToolRegistration) => void>();
    const failure = new Error("private dispatcher diagnostic");
    const execute = vi.fn().mockRejectedValue(failure);
    const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
    registerAdminWebMcpTool({ executors: { "admin.": execute }, signal: new AbortController().signal }, {
      modelContext: { registerTool }, reportFailure,
    });
    const [registration] = registerTool.mock.calls[0]!;
    await expect(registration.execute({ types: "page" })).rejects.toThrow(/Expected input/);
    expect(execute).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();

    await expect(registration.execute({ types: ["page"] })).rejects.toThrow(
      /^The browser action could not finish\. Share the error reference with support\. \(error ERR-1234-5678-90AB-CDEF\)$/,
    );
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith({
      error: failure, operation: "admin.webmcp.publish.execute", capabilityId: PUBLISH_CONTENT_CAPABILITY.id,
    });
  });

  it("forwards the caller's abort signal to the host", () => {
    const registerTool = vi.fn();
    const executors = { "admin.": vi.fn() };
    const controller = new AbortController();

    registerAdminWebMcpTool({ executors, signal: controller.signal }, { modelContext: { registerTool } });

    const [, registerOptions] = registerTool.mock.calls[0]!;
    expect(registerOptions.signal).toBe(controller.signal);
    expect(registerOptions.signal.aborted).toBe(false);

    // What `useAgentPageBridge`'s effect cleanup does on unmount/re-run.
    controller.abort();

    expect(registerOptions.signal.aborted).toBe(true);
  });

  it("no modelContext means no throw — most browsers have no WebMCP host today", () => {
    const executors = { "admin.": vi.fn() };
    const controller = new AbortController();

    expect(() => registerAdminWebMcpTool({ executors, signal: controller.signal }, { modelContext: undefined })).not.toThrow();
  });

  it("resolves document.modelContext before navigator.modelContext on the default path", () => {
    const documentHost = { registerTool: vi.fn() };
    const navigatorHost = { registerTool: vi.fn() };
    Object.defineProperty(document, "modelContext", { configurable: true, value: documentHost });
    Object.defineProperty(navigator, "modelContext", { configurable: true, value: navigatorHost });

    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: new AbortController().signal });

    expect(documentHost.registerTool).toHaveBeenCalledTimes(1);
    expect(navigatorHost.registerTool).not.toHaveBeenCalled();
  });

  it("falls back to navigator.modelContext when document has no host", () => {
    const navigatorHost = { registerTool: vi.fn() };
    Object.defineProperty(document, "modelContext", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "modelContext", { configurable: true, value: navigatorHost });

    registerAdminWebMcpTool({ executors: { "admin.": vi.fn() }, signal: new AbortController().signal });

    expect(navigatorHost.registerTool).toHaveBeenCalledTimes(1);
    expect(navigatorHost.registerTool.mock.calls[0][0].name).toBe(PUBLISH_CONTENT_CAPABILITY.id);
  });

  it("the real bridge registers on mount and aborts its registered signal on unmount", () => {
    const registerTool = vi.fn();
    Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
    const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
    const element = document.createElement("main");
    act(() => result.current.setContentEl(element));

    expect(createBridge).toHaveBeenCalledTimes(1);
    expect(registerTool).toHaveBeenCalledTimes(1 + adminPageToolIds.length);
    expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([PUBLISH_CONTENT_CAPABILITY.id, ...adminPageToolIds]);
    const [registration, options] = registerTool.mock.calls[0];
    expect(registration.name).toBe(PUBLISH_CONTENT_CAPABILITY.id);
    expect(options.signal.aborted).toBe(false);
    unmount();
    expect(options.signal.aborted).toBe(true);
  });

  it("opt-out aborts every browser tool without tearing down the assistant bridge", async () => {
    const registerTool = vi.fn();
    Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
    const { result } = renderHook(() => useAgentPageBridge({ createBridge }));
    act(() => result.current.setContentEl(document.createElement("main")));
    const bridge = result.current.agentBridge!;
    const callsBeforeToggle = createBridge.mock.calls.length;
    const signals = registerTool.mock.calls.map((call) => call[1].signal as AbortSignal);
    act(() => browserAgentSettingsPort.setEnabled({ enabled: false }));
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(result.current.agentBridge).toBe(bridge);
    expect(bridge.close).not.toHaveBeenCalled();
    act(() => browserAgentSettingsPort.setEnabled({ enabled: true }));
    expect(registerTool).toHaveBeenCalledTimes(2 * (1 + adminPageToolIds.length));
    expect(createBridge.mock.calls).toHaveLength(callsBeforeToggle);
  });

  it("stale publish callbacks cannot bypass an opt-out", async () => {
    const registerTool = vi.fn();
    const executor = vi.fn();
    registerAdminWebMcpTool({ executors: { "admin.": executor }, signal: new AbortController().signal }, { modelContext: { registerTool } });
    act(() => browserAgentSettingsPort.setEnabled({ enabled: false }));
    await expect(registerTool.mock.calls[0][0].execute({})).rejects.toThrow("WebMCP admin access is disabled or closed");
    expect(executor).not.toHaveBeenCalled();
  });
});

it('sends a protected browser call through the tab-bound authenticated stream and publishes its chat card before the result', async () => {
  const registerTool = vi.fn();
  Object.defineProperty(document, 'modelContext', { configurable: true, value: { registerTool } });
  const onSurface = vi.fn();
  const stop = subscribeToAdminPageSurfaces(onSurface);
  const card = { channel: 'mcp-ui', payload: { resource: { uri: 'ui://page-confirmation' } } };
  const encoder = new TextEncoder();
  let complete!: () => void;
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'surface', emission: card })}\n`));
      complete = () => {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'result', result: { status: 'completed', output: { clicked: 'post-delete-confirm' } } })}\n`));
        controller.close();
      };
    },
  }), { headers: { 'content-type': 'application/x-ndjson' } }));
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  const content = document.createElement('main');
  const click = vi.fn();
  content.innerHTML = '<button data-agent-element="post-delete-confirm">Delete permanently</button>';
  content.querySelector('button')!.addEventListener('click', click);
  act(() => result.current.setContentEl(content));
  const registrations = registerTool.mock.calls.map(([tool]) => tool as WebMcpToolRegistration);
  const pageClick = registrations.find(tool => tool.name === 'page.click')!;
  let settled = false;
  const pending = pageClick.execute({ handle: 'post-delete-confirm' }).then(output => { settled = true; return output; });
  try {
    await waitFor(() => expect(onSurface).toHaveBeenCalledExactlyOnceWith(card));
    expect(settled).toBe(false);
    expect(click).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    const [path, request] = send.mock.calls[0];
    expect(path).toBe('/api/frontend-sessions/request');
    expect(request).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'x-frontend-tab-id': adminFrontendTabId, 'content-type': 'application/json' } });
    expect(JSON.parse(request!.body as string)).toEqual({ capabilityId: 'page.click', input: { handle: 'post-delete-confirm' }, bindToken: 'bind-1' });
    expect(registrations.some(tool => tool.name === 'admin.respond_page_approval')).toBe(false);
    complete();
    expect(await pending).toEqual({ clicked: 'post-delete-confirm' });
    expect(click).not.toHaveBeenCalled();
  } finally { stop(); unmount(); }
});

it.each(['disabled', 'navigation'])("aborts a protected WebMCP request on %s while keeping the assistant bridge", async state => {
  const registerTool = vi.fn();
  Object.defineProperty(document, 'modelContext', { configurable: true, value: { registerTool } });
  let requestSignal: AbortSignal | undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation((_path, request) => new Promise((_, reject) => {
    requestSignal = request!.signal as AbortSignal;
    requestSignal.addEventListener('abort', () => reject(new Error('Page request cancelled')), { once: true });
  }));
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  act(() => result.current.setContentEl(document.createElement('main')));
  const bridge = result.current.agentBridge!;
  const pageClick = registerTool.mock.calls.map(([tool]) => tool as WebMcpToolRegistration).find(tool => tool.name === 'page.click')!;
  const pending = pageClick.execute({ handle: 'post-delete-confirm' });
  const rejected = expect(pending).rejects.toThrow('Page action cancelled');
  await waitFor(() => expect(requestSignal).toBeDefined());
  expect(requestSignal!.aborted).toBe(false);
  act(() => {
    if (state === 'disabled') browserAgentSettingsPort.setEnabled({ enabled: false });
    else navigate({ routePath: '/webmcp-abort-navigation' });
  });
  await rejected;
  expect(requestSignal!.aborted).toBe(true);
  expect(result.current.agentBridge).toBe(bridge);
  expect(bridge.close).not.toHaveBeenCalled();
  unmount();
});

it('activates a parked page service before rebinding a protected WebMCP request', async () => {
  const registerTool = vi.fn();
  Object.defineProperty(document, 'modelContext', { configurable: true, value: { registerTool } });
  const order: string[] = [];
  let token: string | undefined;
  const rebind = vi.fn(async () => {
    order.push('rebind');
    token = 'private-token-after-activation';
    return { sessionId: 'cold-tab', bindToken: token };
  });
  createBridge.mockReturnValueOnce({
    ready: Promise.resolve({ sessionId: 'previous-session', bindToken: 'previous-token' }),
    bindToken: () => token, rebind, close: vi.fn(),
    bridgeAccess: { subscribe: () => () => {}, respondSuccess: async () => {}, respondError: async () => {} },
  });
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async path => {
    if (path === '/api/frontend-sessions/activate') {
      order.push('activate');
      return new Response(null, { status: 204 });
    }
    order.push('action');
    return new Response(`${JSON.stringify({ type: 'result', result: { status: 'completed', output: { clicked: 'post-delete-confirm' } } })}\n`,
      { headers: { 'content-type': 'application/x-ndjson' } });
  });
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  const content = document.createElement('main');
  const click = vi.fn();
  content.innerHTML = '<button data-agent-element="post-delete-confirm">Delete permanently</button>';
  content.querySelector('button')!.addEventListener('click', click);
  act(() => result.current.setContentEl(content));
  try {
    const pageClick = registerTool.mock.calls.map(([tool]) => tool as WebMcpToolRegistration).find(tool => tool.name === 'page.click')!;
    expect(await pageClick.execute({ handle: 'post-delete-confirm' })).toEqual({ clicked: 'post-delete-confirm' });
    expect(order).toEqual(['activate', 'rebind', 'action']);
    expect(rebind).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual(['/api/frontend-sessions/activate', expect.objectContaining({ method: 'POST', credentials: 'same-origin' })]);
    const [path, request] = send.mock.calls[1];
    expect(path).toBe('/api/frontend-sessions/request');
    expect(request).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'x-frontend-tab-id': adminFrontendTabId, 'content-type': 'application/json' } });
    expect(JSON.parse(request!.body as string)).toEqual({ capabilityId: 'page.click', input: { handle: 'post-delete-confirm' }, bindToken: 'private-token-after-activation' });
    expect(click).not.toHaveBeenCalled();
  } finally { unmount(); }
});

it("forwards a bridge event's application error to the frontend-session logger", async () => {
  const create = vi.fn<typeof import("@jini-ai/chat/react").createFrontendSessionBridge>(() => createBridge());
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { result } = renderHook(() => useAgentPageBridge({ createBridge: create }));
  await act(async () => result.current.setContentEl(document.createElement("main")));
  const config = create.mock.calls[0]?.[1];
  const failure = new Error("Malformed frontend response frame");
  if (!config?.onError) throw new Error("the bridge has no error handler");

  config.onError(failure);

  expect(error).toHaveBeenCalledWith("[admin] frontend session", failure);
});

it("records the failing page capability once and keeps sibling registrations", async () => {
  const failure = new Error("browser refused page registration");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
  const registered = new Set<string>();
  const registerTool = vi.fn((registration: WebMcpToolRegistration) => {
    if (registration.name === "page.click") return Promise.reject(failure);
    registered.add(registration.name);
  });
  Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
  const { result } = renderHook(() => useAgentPageBridge({ createBridge }, { reportFailure }));
  await act(async () => result.current.setContentEl(document.createElement("main")));
  expect(registered).toEqual(new Set([
    PUBLISH_CONTENT_CAPABILITY.id, ...adminPageToolIds.filter(id => id !== "page.click"),
  ]));
  expect(reportFailure).toHaveBeenCalledExactlyOnceWith({
    error: failure, operation: "admin.webmcp.page.register", capabilityId: "page.click",
  });
  expect(warn).not.toHaveBeenCalled();
});

it("runs an admin control declared as a disclosure directly under an arbitrary handle", async () => {
  const registerTool = vi.fn();
  Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("A disclosure must not use the approval endpoint"));
  const { result, unmount } = renderHook(() => useAgentPageBridge({ createBridge }));
  const content = document.createElement("main");
  content.innerHTML = '<button type="button" data-agent-element="panel-primary" data-agent-label="Open the details panel">Details</button>';
  const clicked = vi.fn();
  content.querySelector("button")!.addEventListener("click", clicked);
  document.body.append(content);
  act(() => result.current.setContentEl(content));
  try {
    const click = registerTool.mock.calls.map(([tool]) => tool as WebMcpToolRegistration).find(tool => tool.name === "page.click")!;
    await click.execute({ handle: "panel-primary" });
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  } finally { unmount(); content.remove(); }
});
