// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useBrowserTelemetryFeed } from "@jini-ai/admin/react";
import { ADMIN_BASE } from "@jini-ai/admin/shell/lib/router";
import { installBrowserErrorListeners, createReactRootErrorHandlers, toRouteTemplate } from "@jini-ai/admin/browser";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

it("binds the collector's initial route to the admin root", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv("MODE", "production");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { adminTelemetry } = await import("../browser-telemetry");
  adminTelemetry.setSignedIn(true);
  adminTelemetry.reportError({ error: "initial" });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ type: "error", message: "initial", stack: "", route: "/admin" });
});

describe("route templates", () => {
  it("replaces captured params with their names and drops the query", () => {
    expect(toRouteTemplate({ base: ADMIN_BASE, routePath: "/posts/abc123?tab=seo", params: { postId: "abc123" } })).toBe("/admin/posts/:postId");
    expect(toRouteTemplate({ base: ADMIN_BASE, routePath: "/widgets/regions/sidebar%20left", params: { regionKey: "sidebar left" } })).toBe("/admin/widgets/regions/:regionKey");
    expect(toRouteTemplate({ base: ADMIN_BASE, routePath: "/", params: {} })).toBe("/admin");
    expect(toRouteTemplate({ base: ADMIN_BASE, routePath: "/bad%E0", params: {} })).toBe("/admin/bad%E0");
  });

  it("the hook reports sign-in and the template, and re-sends on sign-in", () => {
    const calls: string[] = [];
    const telemetry = { setSignedIn: (v: boolean) => { calls.push(`signedIn:${v}`); }, setRoute: (r: string) => { calls.push(r); } };
    const params = { postId: "p1" };
    const { rerender } = renderHook((props: { signedIn: boolean }) => useBrowserTelemetryFeed({ signedIn: props.signedIn, routePath: "/posts/p1", params, base: ADMIN_BASE, telemetry }), { initialProps: { signedIn: false } });
    rerender({ signedIn: true });
    expect(calls).toEqual(["signedIn:false", "/admin/posts/:postId", "signedIn:true", "/admin/posts/:postId"]);
  });
});

describe("error sources", () => {
  it("window errors and unhandled rejections are reported; a cross-origin 'Script error.' is not", () => {
    const reportError = vi.fn();
    const target = new EventTarget() as unknown as Window;
    const uninstall = installBrowserErrorListeners({ target, telemetry: { reportError } });
    const boom = new Error("boom");
    target.dispatchEvent(Object.assign(new Event("error"), { error: boom }));
    target.dispatchEvent(Object.assign(new Event("error"), { error: null, message: "Script error." }));
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "nope" }));
    uninstall();
    target.dispatchEvent(Object.assign(new Event("error"), { error: boom }));
    expect(reportError.mock.calls).toEqual([[{ error: boom }], [{ error: "nope" }]]);
  });

  it("the Jini root hook forwards the caught value and component stack once", async () => {
    const reportError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? <p>fallback</p> : this.props.children; }
    }
    function Exploding(): ReactNode { throw new Error("render failed"); }
    const host = document.createElement("div");
    const root = createRoot(host, createReactRootErrorHandlers({ telemetry: { reportError }, report: ({ error }) => { console.error(error); } }));
    await act(async () => { root.render(<Boundary><Exploding /></Boundary>); });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [{ error, componentStack }] = reportError.mock.calls[0]!;
    expect((error as Error).message).toBe("render failed");
    expect(componentStack).toContain("Exploding");
    expect(consoleError).toHaveBeenCalledWith(error);
    act(() => { root.unmount(); });
  });
});

it("posts only the settled pageview using the live host's cookie and keepalive settings", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv("MODE", "production");
  const telemetryPath = "/api/admin/v1/telemetry";
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === telemetryPath && init?.method === "POST") return Response.json({});
    return Response.json({ error: "Unexpected telemetry request" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  const { adminTelemetry } = await import("../browser-telemetry");
  adminTelemetry.setSignedIn(true);
  adminTelemetry.setRoute("/admin/posts/:postId");
  await vi.advanceTimersByTimeAsync(700);
  adminTelemetry.setRoute("/admin/pages/:slug");
  await vi.advanceTimersByTimeAsync(300);
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(700);

  expect(fetch).toHaveBeenCalledExactlyOnceWith(telemetryPath, expect.objectContaining({
    method: "POST", keepalive: true, credentials: "same-origin",
    body: JSON.stringify({ type: "pageview", route: "/admin/pages/:slug" }),
  }));
});

it("keeps a failed background diagnostic upload off the page-wide failure channel", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv("MODE", "production");
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetch);
  const { adminTelemetry } = await import("../browser-telemetry");
  const { adminFailureChannel } = await import("../admin-failure-channel");

  adminTelemetry.setSignedIn(true);
  adminTelemetry.reportError({ error: "stream disconnected" });
  await vi.advanceTimersByTimeAsync(0);

  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/admin/v1/telemetry", expect.objectContaining({ method: "POST" }));
  expect(adminFailureChannel.getSnapshot()).toBeNull();
});

it("caps live error posts per wall-clock minute, reopening the window once a minute passes", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  vi.resetModules();
  vi.stubEnv("MODE", "production");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { adminTelemetry } = await import("../browser-telemetry");
  adminTelemetry.setSignedIn(true);
  for (let n = 0; n < 11; n += 1) adminTelemetry.reportError({ error: new Error(`boom ${n}`) });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(10);
  await vi.advanceTimersByTimeAsync(60_001);
  adminTelemetry.reportError({ error: new Error("boom later") });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(11);
  expect(JSON.parse(String(fetch.mock.calls[10]?.[1]?.body))).toMatchObject({ type: "error", message: "boom later" });
});

it("under Vitest the shared instance accepts a signed-in error without any network request", async () => {
  vi.resetModules();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { adminTelemetry } = await import("../browser-telemetry");
  adminTelemetry.setSignedIn(true);
  expect(() => adminTelemetry.reportError({ error: new Error("boom in test") })).not.toThrow();
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
});
