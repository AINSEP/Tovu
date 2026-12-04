import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as settingsRefreshBus from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import { fakeBrowserOrigin, StreamFake } from "./browser-stream.fakes";
import { resetThemePreviewRefresh, subscribeThemePreviewRefresh } from "../../features/themes/theme-preview-refresh";
import { subscribeToSettingsChanges } from "../settings-events";

/**
 * @file `settings-events.ts` — the SSE feed that republishes server-side settings changes (another
 * tab, another operator, a background job) onto `settings-refresh-bus.ts`. 46.7% before this pass,
 * no dedicated test file.
 */

/** A controllable `EventSource` stand-in carrying the two things this module reads off it beyond
 *  `addEventListener`/`close`: the constructor's `(url, options)` args, and `readyState` (checked
 *  by the module's own `error` handler against the static `EventSource.CLOSED`). */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static CLOSED = 2;
  static shouldThrowOnConstruct = false;
  readonly url: string;
  readonly options: EventSourceInit | undefined;
  readyState = 1; // OPEN by default
  closed = false;
  private readonly listeners = new Map<string, Array<(event: { data?: string }) => void>>();

  constructor(url: string, options?: EventSourceInit) {
    if (FakeEventSource.shouldThrowOnConstruct) {
      throw new DOMException("insecure connection refused", "SecurityError");
    }
    this.url = url;
    this.options = options;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, handler: (event: { data?: string }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type: string, data?: string): void {
    if (this.closed) return;
    for (const handler of this.listeners.get(type) ?? []) handler({ data });
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  FakeEventSource.shouldThrowOnConstruct = false;
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("subscribeToSettingsChanges", () => {
  it("does not announce the first open as a change, but refreshes on reconnect", () => {
    const publishSettings = vi.fn();
    const dispose = subscribeToSettingsChanges({ workspaceId: "boot" }, { publishSettings });
    const source = FakeEventSource.instances[0]!;
    source.emit("open");
    expect(publishSettings).not.toHaveBeenCalled();
    source.emit("open");
    expect(publishSettings).toHaveBeenCalledTimes(1);
    source.emit("settings-changed", JSON.stringify({ namespaces: ["core.language"] }));
    expect(publishSettings).toHaveBeenLastCalledWith(["core.language"]);
    dispose();
  });

  it("opens the workspace's events URL, encoded, with credentials", () => {
    subscribeToSettingsChanges({ workspaceId: "ws with spaces" });

    expect(FakeEventSource.instances).toHaveLength(1);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe("/api/admin/v1/workspaces/ws%20with%20spaces/settings/events?themePreview=1");
    expect(source.options).toEqual({ withCredentials: true });
  });

  it("a 'settings-changed' frame with a namespace list republishes exactly that scope", () => {
    const publishSpy = vi.spyOn(settingsRefreshBus, "publishSettingsRefresh");
    subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;

    source.emit("settings-changed", JSON.stringify({ namespaces: ["appearance", "seo"] }));

    expect(publishSpy).toHaveBeenCalledWith(["appearance", "seo"]);
  });

  it("a 'settings-changed' frame with no namespaces field still refreshes everything (undefined scope)", () => {
    const publishSpy = vi.spyOn(settingsRefreshBus, "publishSettingsRefresh");
    subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;

    source.emit("settings-changed", JSON.stringify({}));

    expect(publishSpy).toHaveBeenCalledWith(undefined);
  });

  it("a 'settings-changed' frame whose namespaces field is not an array is treated as absent, not thrown on", () => {
    const publishSpy = vi.spyOn(settingsRefreshBus, "publishSettingsRefresh");
    subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;

    source.emit("settings-changed", JSON.stringify({ namespaces: "not-an-array" }));

    expect(publishSpy).toHaveBeenCalledWith(undefined);
  });

  it("malformed JSON in a 'settings-changed' frame still refreshes everything rather than throwing", () => {
    const publishSpy = vi.spyOn(settingsRefreshBus, "publishSettingsRefresh");
    subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;

    expect(() => source.emit("settings-changed", "{not valid json")).not.toThrow();
    expect(publishSpy).toHaveBeenCalledWith();
  });

  it("an EventSource constructor failure (e.g. an unsupported host) returns a no-op disposer instead of throwing", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    FakeEventSource.shouldThrowOnConstruct = true;

    let dispose: () => void;
    expect(() => {
      dispose = subscribeToSettingsChanges({ workspaceId: "ws1" });
    }).not.toThrow();
    expect(() => dispose()).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith("[admin] settings change feed unavailable", expect.any(DOMException));
  });

  it("an 'error' event while the connection is CLOSED logs a warning (no further auto-reconnect from here)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;
    source.readyState = FakeEventSource.CLOSED;

    source.emit("error");

    expect(warnSpy).toHaveBeenCalledWith(
      "[admin] settings change feed closed by the server; no further updates on this connection",
    );
  });

  it.each([0, 1])("an 'error' event at readyState %s preserves delivery without warning", (readyState) => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refreshed = vi.fn();
    const unsubscribe = settingsRefreshBus.subscribeToSettingsRefresh(refreshed);
    const dispose = subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;
    source.readyState = readyState;
    try {
      source.emit("error");
      expect(warnSpy).not.toHaveBeenCalled();
      expect(source.closed).toBe(false);
      source.readyState = 1; // the browser reconnects
      source.emit("settings-changed", JSON.stringify({ namespaces: ["appearance"] }));
      expect(refreshed).toHaveBeenCalledExactlyOnceWith(["appearance"]);
    } finally {
      unsubscribe();
      dispose();
    }
  });

  it("the returned disposer closes the connection", () => {
    const dispose = subscribeToSettingsChanges({ workspaceId: "ws1" });
    const source = FakeEventSource.instances[0]!;

    dispose();

    expect(source.closed).toBe(true);
  });
});

it("ignores malformed preview frames and consumes a throwing subscriber's revision before resuming", () => {
  const tab = fakeBrowserOrigin().tab();
  const sources: StreamFake[] = [];
  const failure = new Error("preview subscriber failed");
  const reportFailure = vi.fn(() => ({ errorId: "ERR-1234-5678-90AB-CDEF" }));
  const listener = vi.fn().mockImplementationOnce(() => { throw failure; });
  const stopListening = subscribeThemePreviewRefresh({ listener });
  const stop = subscribeToSettingsChanges({ workspaceId: "preview-cursor" }, {
    ports: { ...tab.ports, requestLock: undefined }, reportFailure,
    open: (url) => {
      const source = new StreamFake(url);
      sources.push(source);
      return source;
    },
  });
  try {
    sources[0]!.emit("theme-preview-refresh", "{broken", "7");
    sources[0]!.emit("theme-preview-refresh", '{"revision":42}', "8");
    expect(listener).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();

    sources[0]!.emit("theme-preview-refresh", '{"revision":"theme-9","path":"/posts"}', "9");
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith({ error: failure, operation: "admin.settings.preview.dispatch" });
    tab.hide();
    tab.advance(30_000);
    tab.show();
    expect(sources[1]!.url).toContain("afterRevision=9&themeRevision=theme-9");
    sources[1]!.emit("theme-preview-refresh", '{"revision":"theme-10"}', "10");
    expect(listener.mock.calls).toEqual([[{ revision: "theme-9", path: "/posts" }], [{ revision: "theme-10" }]]);
    expect(reportFailure).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    stopListening();
    resetThemePreviewRefresh();
  }
});
