import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSettingsSlice, SAVE_DEBOUNCE_MS } from "@jini-ai/ui/panel-kit";
import { publishSettingsRefresh, subscribeToSettingsRefresh, resetSettingsRefreshBus } from "@jini-ai/admin/shell/lib/settings-refresh-bus";

/**
 * @file The external-refresh half of the slice.
 *
 * The happy path (a remote change appears without a reload) is one test. The rest are all the same
 * question from different angles: **can a refresh overwrite something the operator typed?** It must
 * not — that is data loss, and this hook has already had two distinct data-loss bugs found in it by
 * audit. A missed refresh is recoverable in a second; a swallowed keystroke is not.
 */

afterEach(() => {
  resetSettingsRefreshBus();
  vi.useRealTimers();
});

describe("useSettingsSlice external refresh", () => {
  it("picks up a value changed elsewhere, with no reload and no edit in progress", async () => {
    let stored = "en";
    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        load: async () => stored,
        save: async () => [],
        defaultValue: "en",
        namespaces: ["core.language"],
        refreshPort: {
          publish: ({ namespaces }) => publishSettingsRefresh(namespaces),
          subscribe: ({ listener }) => subscribeToSettingsRefresh(listener),
        },
      }),
    );

    await waitFor(() => expect(result.current.value).toBe("en"));

    stored = "es"; // an agent run, another tab, another operator
    await act(async () => {
      publishSettingsRefresh(["core.language"]);
    });

    await waitFor(() => expect(result.current.value).toBe("es"));
  });

  it("IGNORES a refresh while the operator has an uncommitted edit", async () => {
    vi.useFakeTimers();
    let stored = "en";
    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        refreshPort: settingsRefreshPort,
        load: async () => stored,
        save: async () => [],
        defaultValue: "en",
        namespaces: ["core.language"],
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.value).toBe("en");

    // Operator types. The debounce has not fired, so nothing is persisted yet.
    act(() => result.current.onChange("fr"));
    expect(result.current.value).toBe("fr");

    stored = "es";
    await act(async () => {
      publishSettingsRefresh(["core.language"]);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.value).toBe("fr");
  });

  it("still ignores a refresh whose load resolves AFTER an edit begins", async () => {
    // The race the post-await re-check exists for: the reload was legitimately in flight when the
    // operator started typing, and its response predates their keystroke.
    let stored = "en";
    let releaseLoad: (() => void) | null = null;
    let loadCount = 0;

    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        refreshPort: settingsRefreshPort,
        load: async () => {
          loadCount += 1;
          if (loadCount > 1) await new Promise<void>((resolve) => (releaseLoad = resolve));
          return stored;
        },
        save: async () => [],
        defaultValue: "en",
      }),
    );

    await waitFor(() => expect(result.current.value).toBe("en"));

    stored = "es";
    act(() => publishSettingsRefresh());
    await waitFor(() => expect(releaseLoad).not.toBeNull());

    // Operator types while the reload is still awaiting.
    act(() => result.current.onChange("fr"));

    await act(async () => {
      releaseLoad!();
      await Promise.resolve();
    });

    expect(result.current.value).toBe("fr");
  });

  it("discards a reload response that predates a save which COMMITTED during its await", async () => {
    // The gap the two post-await flag checks cannot see. `timer` and
    // `hasUnsavedEdits` both describe work that is still outstanding; a save
    // that started AND finished inside the reload's await window clears both,
    // so the stale response passes every check — and it does not merely repaint
    // the old value, it installs it as the diff base, so the next edit diffs
    // against a base the store never held.
    vi.useFakeTimers();
    let stored = "en";
    let releaseLoad: (() => void) | null = null;
    let loadCount = 0;
    const save = vi.fn(async ({ next }: { next: string }, _optional = {}) => {
      stored = next;
      return ["locale"];
    });

    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        refreshPort: settingsRefreshPort,
        load: async () => {
          loadCount += 1;
          if (loadCount === 1) return stored;
          // The response is decided NOW, before the operator's edit lands.
          const snapshot = stored;
          await new Promise<void>((resolve) => (releaseLoad = resolve));
          return snapshot;
        },
        save,
        defaultValue: "en",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.value).toBe("en");

    // A refresh starts and blocks, having already captured "en".
    act(() => publishSettingsRefresh());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(releaseLoad).not.toBeNull();

    // The operator edits and their save fully commits while the reload waits.
    act(() => result.current.onChange("fr"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    });
    expect(stored).toBe("fr");

    // Only now does the stale reload resolve.
    await act(async () => {
      releaseLoad!();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.value).toBe("fr");

    // And the diff base must still be "fr": a subsequent edit has to diff
    // against what was actually persisted, not against the stale "en".
    act(() => result.current.onChange("de"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    });
    expect(save).toHaveBeenLastCalledWith({ next: "de", previous: "fr" }, {});
  });

  it("ignores a refresh naming only namespaces this slice does not read", async () => {
    const load = vi.fn(async () => "en");
    renderHook(() =>
      useSettingsSlice<string>({ refreshPort: settingsRefreshPort, load, save: async () => [], defaultValue: "en", namespaces: ["core.language"] }),
    );

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await act(async () => {
      publishSettingsRefresh(["core.privacy"]);
    });

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reloads on an unscoped refresh even when it declares namespaces", async () => {
    // `null` scope means "something changed but we do not know what" — the run-completion publisher
    // always sends this. A slice must not filter it out.
    const load = vi.fn(async () => "en");
    renderHook(() =>
      useSettingsSlice<string>({ refreshPort: settingsRefreshPort, load, save: async () => [], defaultValue: "en", namespaces: ["core.language"] }),
    );

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await act(async () => {
      publishSettingsRefresh();
    });

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("reloads on everything when the slice declares no namespaces", async () => {
    // The safe default: a slice that forgot to declare stays correct, just chattier.
    const load = vi.fn(async () => "en");
    renderHook(() => useSettingsSlice<string>({ refreshPort: settingsRefreshPort, load, save: async () => [], defaultValue: "en" }));

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await act(async () => {
      publishSettingsRefresh(["core.privacy"]);
    });

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("keeps showing the last good value when a background reload fails", async () => {
    let fail = false;
    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        refreshPort: settingsRefreshPort,
        load: async () => {
          if (fail) throw new Error("network blip");
          return "en";
        },
        save: async () => [],
        defaultValue: "en",
      }),
    );

    await waitFor(() => expect(result.current.value).toBe("en"));

    fail = true;
    await act(async () => {
      publishSettingsRefresh();
    });

    // A refresh the operator never asked for must not replace a working panel with an error state.
    expect(result.current.value).toBe("en");
    expect(result.current.loadError).toBeNull();
  });

  it("stops refreshing once unmounted", async () => {
    const load = vi.fn(async () => "en");
    const { unmount } = renderHook(() =>
      useSettingsSlice<string>({ refreshPort: settingsRefreshPort, load, save: async () => [], defaultValue: "en" }),
    );

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    unmount();

    await act(async () => {
      publishSettingsRefresh();
    });

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("an older background refresh does not land over a newer one, even when it settles last (S2, plan-components.md 2026-09-20)", async () => {
    // Two direct refresh() calls, neither via the bus, so both are in flight before either
    // resolves — `canAcceptRefresh`'s `commitsUnchanged` check cannot tell them apart on its own
    // since no save happens between them; only settlement (mint order) can.
    let stored = "en";
    let loadCount = 0;
    const releases: Array<() => void> = [];
    const load = vi.fn(async () => {
      loadCount += 1;
      if (loadCount === 1) return stored; // the mount load resolves immediately
      const value = stored;
      return new Promise<string>((resolve) => releases.push(() => resolve(value)));
    });

    const { result } = renderHook(() =>
      useSettingsSlice<string>({ refreshPort: settingsRefreshPort, load, save: async () => [], defaultValue: "en" }),
    );
    await waitFor(() => expect(result.current.value).toBe("en"));

    stored = "older-refresh";
    let olderRefresh!: Promise<void>;
    act(() => {
      olderRefresh = result.current.refresh(); // call #1
    });
    await waitFor(() => expect(releases.length).toBe(1));

    stored = "newer-refresh";
    let newerRefresh!: Promise<void>;
    act(() => {
      newerRefresh = result.current.refresh(); // call #2, the newer of the two
    });
    await waitFor(() => expect(releases.length).toBe(2));

    // The NEWER call's load settles first.
    await act(async () => {
      releases[1]!();
      await newerRefresh;
    });
    // The OLDER call's load settles last — it must not win just because it resolved after.
    await act(async () => {
      releases[0]!();
      await olderRefresh;
    });

    expect(result.current.value).toBe("newer-refresh");
  });

  it("resumes accepting refreshes once the operator's edit is saved", async () => {
    vi.useFakeTimers();
    let stored = "en";
    const { result } = renderHook(() =>
      useSettingsSlice<string>({
        refreshPort: settingsRefreshPort,
        load: async () => stored,
        save: async ({ next }, _optional = {}) => {
          stored = next;
          return ["locale"];
        },
        defaultValue: "en",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => result.current.onChange("fr"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    });
    expect(stored).toBe("fr");

    stored = "es";
    await act(async () => {
      publishSettingsRefresh();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.value).toBe("es");
  });
});
