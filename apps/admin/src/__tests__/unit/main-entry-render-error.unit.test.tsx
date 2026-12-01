// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, expect, it, vi } from "vitest";
import { adminTelemetry } from "../../lib/browser-telemetry";

const { failure, consoleError } = vi.hoisted(() => {
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState(null, "", "/admin/");
  vi.stubGlobal("fetch", async () => Response.json({ error: "Unauthenticated", code: "UNAUTHENTICATED" }, { status: 401 }));
  return {
    failure: new Error("The admin screen failed during render"),
    consoleError: vi.spyOn(console, "error").mockImplementation(() => {}),
  };
});

// A real boundary makes React call onCaughtError even inside act; uncaught errors inside
// act are rethrown by React instead of reaching the root's onUncaughtError callback.
vi.mock("../../App", async () => {
  // This factory can run while the telemetry import graph is still initializing.
  const { Component } = await import("react");
  class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? <p role="alert">Screen unavailable</p> : this.props.children; }
  }
  function FailingApp(): ReactNode { throw failure; }
  return { App: () => <Boundary><FailingApp /></Boundary> };
});

const reportError = vi.spyOn(adminTelemetry, "reportError");
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("reports a caught screen render failure through the real entry root and logs the original error", async () => {
  await act(async () => { await import("../../main"); });

  expect(reportError).toHaveBeenCalledExactlyOnceWith({ error: failure, componentStack: expect.stringContaining("FailingApp") });
  expect(consoleError).toHaveBeenCalledWith(failure);
  expect(screen.getByRole("alert")).toHaveTextContent("Screen unavailable");
}, 30_000);
