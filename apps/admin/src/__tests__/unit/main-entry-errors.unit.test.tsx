// @vitest-environment jsdom
import { act, within } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import ReactDOM, { type Root } from "react-dom/client";
import { expect, it, vi } from "vitest";

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render(): ReactNode {
    return this.state.failed ? <p role="alert">The admin view failed.</p> : this.props.children;
  }
}

function FailingView({ error }: { error: Error }): never { throw error; }

// main mounts on import, so this scenario needs its own module registry, like the other entry tests.
it("logs the original error when a boundary catches a render failure on the admin entry root", async () => {
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  const previousUrl = window.location.href;
  window.history.replaceState(null, "", "/admin/");
  vi.stubGlobal("fetch", async () => Response.json(
    { error: "unauthenticated", code: "UNAUTHENTICATED" }, { status: 401 },
  ));
  // This spy calls through: React itself creates the root and delivers its caught-error callback.
  const createRoot = vi.spyOn(ReactDOM, "createRoot");
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  let root: Root | undefined;
  try {
    await act(async () => { await import("../../main"); });
    expect(createRoot).toHaveBeenCalledTimes(1);
    expect(createRoot.mock.calls[0]![0]).toBe(host);
    root = createRoot.mock.results[0]!.value;
    if (!root) throw new Error("The admin entry did not create a React root");
    const mountedRoot = root;
    const error = new Error("admin entry render failure");
    consoleError.mockClear();

    await act(async () => {
      mountedRoot.render(<ErrorBoundary><FailingView error={error} /></ErrorBoundary>);
    });

    expect(within(host).getByRole("alert")).toHaveTextContent("The admin view failed.");
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(error);
    expect(consoleError.mock.calls[0]![0]).toBe(error);
  } finally {
    if (root) await act(async () => { root.unmount(); });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    host.remove();
    window.history.replaceState(null, "", previousUrl);
    document.head.querySelectorAll("style[data-jini-remixicon]").forEach(style => style.remove());
  }
}, 30000);
