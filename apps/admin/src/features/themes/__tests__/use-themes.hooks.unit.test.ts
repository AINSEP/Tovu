import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultAdminLocalePort } from "@/hooks/admin-locale-dependencies.hooks";
import type { PresentationSettings } from "@/features/themes/api/themes-api.types";
import { themesApi } from "@/features/themes/api/themes-api";
import { adminFailureChannel } from "@/lib/admin-failure-channel";
import { createFakeThemesPort, defaultThemesPort } from "../hooks/themes-dependencies.hooks";
import { useThemes, useWiredThemes } from "../hooks/use-themes.hooks";
import { t as translateThemes } from "../themes-i18n";
import { publishThemePreviewRefresh } from "../theme-preview-refresh";
import { publishContentRefresh } from "@jini-ai/admin/shell/lib/content-refresh-bus";

/**
 * @file `useThemes` driven against the injected `ThemesPort`, including the HTTP activation adapter.
 * `Themes.unit.test.tsx` covers the component's own rendering entirely through a full-controller
 * fake on `useThemesHook` (never the real hook), so this is the first test to exercise
 * `useThemes` itself.
 */

describe("useThemes — injected port (no fetch stub, no api spy)", () => {
  it("reloads external roster additions and removals from the theme SSE notification, then unsubscribes", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    let presentation = await port.getPresentation();
    const getPresentation = vi.fn(async () => presentation);
    const rescanThemes = vi.spyOn(port, "rescanThemes");
    port.getPresentation = getPresentation;
    const { result, unmount } = renderHook(() => useThemes({ port, t: (key) => key }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    presentation = { ...presentation, availableThemeIds: ["basic", "external"], availableThemes: [
      ...presentation.availableThemes, { id: "external", name: "External", tier: "static" },
    ] };
    act(() => publishThemePreviewRefresh({ revision: "external-roster-added" }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "external"]));
    expect(result.current.themeNames?.external).toBe("External");

    presentation = { ...presentation, availableThemeIds: ["external"], availableThemes: presentation.availableThemes.filter((theme) => theme.id === "external") };
    act(() => publishThemePreviewRefresh({ revision: "external-roster-removed" }));
    await waitFor(() => expect(result.current.themes).toEqual(["external"]));
    expect(rescanThemes).not.toHaveBeenCalled();
    unmount();
    const calls = getPresentation.mock.calls.length;
    act(() => publishThemePreviewRefresh({ revision: "external-roster-after-unmount" }));
    expect(getPresentation).toHaveBeenCalledTimes(calls);
  });

  it("re-reads the active theme when an assistant run announces a content refresh", async () => {
    // Owner 11-02: a chat theme_set_active left the Themes screen (and Dashboard) on the old theme.
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "ground"] });
    let presentation = await port.getPresentation();
    port.getPresentation = vi.fn(async () => presentation);
    const { result } = renderHook(() => useThemes({ port, t: (key) => key }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "ground"]));
    const before = result.current.settings?.activeThemeId;

    presentation = { ...presentation, settings: { ...presentation.settings, activeThemeId: "ground" } };
    act(() => publishContentRefresh());
    await waitFor(() => expect(result.current.settings?.activeThemeId).toBe("ground"));
    expect(before).not.toBe("ground");
  });

  it("loads settings/themes/tiers from the injected port and never touches the real api client", async () => {
    const getPresentationSpy = vi.spyOn(themesApi, "getPresentation");
    const port = createFakeThemesPort({
      availableThemeIds: ["basic", "quartz"],
      availableThemes: [{ id: "basic", name: "Basic", tier: "declarative" }, { id: "quartz", tier: "static" }],
    });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));

    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));
    expect(result.current.themeTiers).toEqual({ basic: "declarative", quartz: "static" });
    expect(result.current.themeNames).toEqual({ basic: "Basic" });
    expect(getPresentationSpy).not.toHaveBeenCalled();
  });

  it("routes activate through the injected port and updates settings from its response", async () => {
    const setActiveSpy = vi.spyOn(themesApi, "setActiveTheme");
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(result.current.settings?.activeThemeId).toBe("quartz");
    expect(setActiveSpy).not.toHaveBeenCalled();
  });

  /**
   * Negative verification (per this refactor's own required check): temporarily replacing
   * `port.getPresentation()`/`port.setActiveTheme(...)` in `use-themes.hooks.ts` with direct calls
   * to the real `api` import and re-running this suite fails both assertions above (no real
   * network in this test env) — see this feature's commit/handoff report for the recorded run.
   */
  it("stays with themes empty while the injected port's presentation call is still pending", () => {
    const port = createFakeThemesPort();
    port.getPresentation = () => new Promise(() => {});
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    expect(result.current.themes).toEqual([]);
    expect(result.current.settings).toBeNull();
  });
});

function settingsFor(activeThemeId: string): PresentationSettings {
  return { workspaceId: "fake-ws", activeThemeId, updatedAt: new Date(0).toISOString() };
}

describe("useThemes — activate race safety", () => {
  it("the LAST-clicked activate wins even when an earlier click's response arrives while the later one is still queued", async () => {
    const deferred: Record<
      string,
      { promise: Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>; resolve: (value: { settings: PresentationSettings; availableThemeIds: string[] }) => void }
    > = {};
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz", "slate"] });
    const persistTheme = port.setActiveTheme;
    const setActiveTheme = vi.fn(({ activeThemeId }: { activeThemeId: string }) => {
      let resolve!: (value: { settings: PresentationSettings; availableThemeIds: string[] }) => void;
      const promise = new Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>((r) => {
        resolve = r;
      });
      deferred[activeThemeId] = { promise, resolve };
      return promise.then(async value => { await persistTheme({ activeThemeId: activeThemeId }); return value; });
    });
    port.setActiveTheme = setActiveTheme;

    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz", "slate"]));

    // Two rapid clicks on different themes: quartz first, slate second — slate is the operator's
    // actual, final choice. Activations are serialized onto one lane, so only quartz's call
    // reaches the port; slate's stays queued behind it.
    act(() => {
      void result.current.activate({ themeId: "quartz" });
    });
    act(() => {
      void result.current.activate({ themeId: "slate" });
    });
    await waitFor(() => expect(setActiveTheme).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(setActiveTheme).toHaveBeenCalledWith({ activeThemeId: "quartz" });

    // quartz (clicked first) resolves — but a newer activate (slate) already superseded it before
    // its result ever lands, so it must not paint, and slate's queued call now reaches the port.
    await act(async () => {
      deferred.quartz.resolve({ settings: settingsFor("quartz"), availableThemeIds: ["basic", "quartz", "slate"] });
      await deferred.quartz.promise;
    });
    await waitFor(() => expect(setActiveTheme).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(result.current.settings?.activeThemeId).toBe("basic");
    expect(result.current.busyTheme).toBe("slate");

    await act(async () => {
      deferred.slate.resolve({ settings: settingsFor("slate"), availableThemeIds: ["basic", "quartz", "slate"] });
      await deferred.slate.promise;
    });
    await waitFor(() => expect(result.current.busyTheme).toBeNull(), { timeout: 5000 });

    // The operator's LAST click (slate) is what is shown, reached the server AFTER quartz's stale
    // response had already been dropped.
    await waitFor(() => expect(result.current.settings?.activeThemeId).toBe("slate"));
  });

  /**
   * The `finally` block's own stale-settlement guard is a THIRD, independent check from the two
   * above (mutation-sweep flagged it separately: disabling only this one leaves the success/error
   * guards intact, so a test that merely lands on the correct FINAL `busyTheme` value doesn't prove
   * it — see this file's own handoff notes). It only diverges from "no-op" when the stale call
   * settles WHILE the newer one is still pending: clearing `busyTheme` here would hide the busy
   * indicator for a switch that hasn't actually finished yet.
   */
  it("a stale activate settling while a newer activate is still queued must not clear busyTheme early", async () => {
    const deferred: Record<string, { resolve: (value: { settings: PresentationSettings; availableThemeIds: string[] }) => void }> = {};
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz", "slate"] });
    port.setActiveTheme = vi.fn(
      ({ activeThemeId }: { activeThemeId: string }) =>
        new Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>((resolve) => {
          deferred[activeThemeId] = { resolve };
        })
    );

    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz", "slate"]));

    act(() => {
      void result.current.activate({ themeId: "quartz" });
    });
    act(() => {
      void result.current.activate({ themeId: "slate" });
    });
    await waitFor(() => expect(port.setActiveTheme).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(result.current.busyTheme).toBe("slate");

    // quartz (stale) settles now, while slate's own call is still QUEUED behind it.
    await act(async () => {
      deferred.quartz!.resolve({ settings: settingsFor("quartz"), availableThemeIds: ["basic", "quartz", "slate"] });
    });
    await waitFor(() => expect(port.setActiveTheme).toHaveBeenCalledTimes(2), { timeout: 5000 });

    // slate's activate has not settled yet — busyTheme must still show it, not be cleared by
    // quartz's stale settlement.
    expect(result.current.busyTheme).toBe("slate");

    // Now let slate settle too, and confirm busyTheme finally clears.
    await act(async () => {
      deferred.slate!.resolve({ settings: settingsFor("slate"), availableThemeIds: ["basic", "quartz", "slate"] });
    });
    await waitFor(() => expect(result.current.busyTheme).toBeNull(), { timeout: 5000 });
  });

  it("a stale FAILED activate settling while a newer, successful activate is still queued must not resurrect a stale error", async () => {
    const deferred: Record<string, { reject: (reason: unknown) => void; resolveOk: (value: { settings: PresentationSettings; availableThemeIds: string[] }) => void }> = {};
    const promises: Record<string, Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>> = {};
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz", "slate"] });
    const persistTheme = port.setActiveTheme;
    port.setActiveTheme = vi.fn(({ activeThemeId }: { activeThemeId: string }) => {
      const promise = new Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>((resolve, reject) => {
        deferred[activeThemeId] = { reject, resolveOk: resolve };
      });
      promises[activeThemeId] = promise;
      return promise.then(async value => { await persistTheme({ activeThemeId: activeThemeId }); return value; });
    });

    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz", "slate"]));

    act(() => {
      void result.current.activate({ themeId: "quartz" });
    });
    act(() => {
      void result.current.activate({ themeId: "slate" });
    });
    await waitFor(() => expect(port.setActiveTheme).toHaveBeenCalledTimes(1), { timeout: 5000 });

    // quartz — already superseded the instant slate was clicked — now fails, while slate's call is
    // still queued behind it. Its error must not surface.
    await act(async () => {
      deferred.quartz.reject(new Error("failed to switch theme"));
      await promises.quartz.catch(() => {});
    });
    expect(result.current.error).toBeNull();

    // slate's queued call now reaches the port and succeeds.
    await waitFor(() => expect(port.setActiveTheme).toHaveBeenCalledTimes(2), { timeout: 5000 });
    await act(async () => {
      deferred.slate.resolveOk({ settings: settingsFor("slate"), availableThemeIds: ["basic", "quartz", "slate"] });
      await promises.slate.catch(() => {});
    });
    await waitFor(() => expect(result.current.settings?.activeThemeId).toBe("slate"), { timeout: 5000 });

    expect(result.current.error).toBeNull();
  });
});

/**
 * The server persists whichever activation it processes LAST (mirrors `use-sites.hooks.ts`'s own
 * "two activations back to back" race, closed there by c2da0ddba), so two activations in flight at
 * once can leave the server on the earlier choice while this screen reports the later one.
 * `Themes.tsx` disables every Activate button (and "Turn the theme off") while `busyTheme !==
 * null`, so only a same-tick programmatic call reaches this — but the hook accepts one, and must
 * not let the screen and the server disagree when it does.
 */
describe("useThemes — two activations back to back persist the theme the screen reports", () => {
  it("sends the second activation only after the first settles, so the server ends on the theme the screen reports", async () => {
    let persisted: string | null = null;
    const pending: Array<() => void> = [];
    let maxInFlight = 0;
    let inFlight = 0;
    const calls: string[] = [];
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz", "slate"] });
    const persistTheme = port.setActiveTheme;
    port.setActiveTheme = vi.fn(({ activeThemeId: themeId }: { activeThemeId: string }) => {
      calls.push(themeId);
      return new Promise<{ settings: PresentationSettings; availableThemeIds: string[] }>((resolve) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        pending.push(() => {
          void persistTheme({ activeThemeId: themeId });
          persisted = themeId;
          inFlight -= 1;
          resolve({ settings: settingsFor(themeId), availableThemeIds: ["basic", "quartz", "slate"] });
        });
      });
    });

    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz", "slate"]));

    act(() => {
      void result.current.activate({ themeId: "quartz" });
    });
    act(() => {
      void result.current.activate({ themeId: "slate" });
    });

    // Release the NEWEST pending request each round — the network order that loses the last click
    // if activations are not serialized. Exactly two releases: two clicks, so two requests reach
    // the port whether they arrive together (today, unserialized) or one at a time (after the fix).
    // Generous timeout: up to 3 agents run vitest on this machine at once (see WRITER-RULES), and a
    // microtask that is logically instant can still lag past the default 1000ms under contention.
    for (let round = 0; round < 2; round += 1) {
      await waitFor(() => expect(pending.length).toBeGreaterThan(0), { timeout: 5000 });
      act(() => {
        pending.pop()!();
      });
    }
    await waitFor(() => expect(result.current.busyTheme).toBeNull(), { timeout: 5000 });

    expect(persisted).toBe("slate");
    await waitFor(() => expect(result.current.settings?.activeThemeId).toBe("slate"));
    expect(maxInFlight).toBe(1);
    expect(calls).toEqual(["quartz", "slate"]);
  });
});

describe("useThemes — initial load failure", () => {
  it("sets error and leaves themes empty when the initial getPresentation call rejects", async () => {
    const port = createFakeThemesPort();
    port.getPresentation = () => Promise.reject(new Error("network down"));
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));

    await waitFor(() => expect(result.current.error).toBe("network down"));
    expect(result.current.themes).toEqual([]);
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemesPort();
    port.getPresentation = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));

    await waitFor(() => expect(result.current.error).toBe("The theme list did not load. No details were returned. Check your connection to the site."));
  });

  it("leaves settings null and clears busyTheme when an activate succeeds with no loaded presentation to patch", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    port.getPresentation = () => Promise.reject(new Error("network down"));
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.error).toBe("network down"));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(result.current.settings).toBeNull();
    expect(result.current.busyTheme).toBeNull();
  });
});

describe("useThemes — presentation-derived fields", () => {
  it("exposes empty maps for every per-theme field while the presentation call is still pending", () => {
    const port = createFakeThemesPort();
    port.getPresentation = () => new Promise(() => {});
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));

    expect(result.current.themeTiers).toEqual({});
    expect(result.current.themeNames).toEqual({});
    expect(result.current.themePreviewImages).toEqual({});
    expect(result.current.themeBuiltIn).toEqual({});
  });

  it("maps each available theme's preview URL as given, keeping null and undefined distinct", async () => {
    const port = createFakeThemesPort({
      availableThemeIds: ["basic", "quartz", "old"],
      availableThemes: [
        { id: "basic", tier: "declarative", previewImageUrl: "/preview/basic.png" },
        { id: "quartz", tier: "static", previewImageUrl: null },
        { id: "old", tier: "static" },
      ],
    });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz", "old"]));

    expect(result.current.themePreviewImages).toEqual({ basic: "/preview/basic.png", quartz: null, old: undefined });
    expect(Object.keys(result.current.themePreviewImages ?? {})).toEqual(["basic", "quartz", "old"]);
  });

  it("marks a theme built-in only when the server says builtIn: true", async () => {
    const port = createFakeThemesPort({
      availableThemeIds: ["basic", "mine", "older"],
      availableThemes: [
        { id: "basic", tier: "declarative", builtIn: true },
        { id: "mine", tier: "static", builtIn: false },
        { id: "older", tier: "static" },
      ],
    });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "mine", "older"]));

    expect(result.current.themeBuiltIn).toEqual({ basic: true, mine: false, older: false });
  });
});

describe("useThemes — activate failure (current, non-stale generation)", () => {
  it("sets error and clears busyTheme when the only activate call in flight fails", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    port.setActiveTheme = () => Promise.reject(new Error("failed to switch theme"));
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(result.current.error).toBe("The site did not confirm the theme change. No details were returned. Check your connection to the site.");
    expect(result.current.busyTheme).toBeNull();
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    port.setActiveTheme = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(result.current.error).toBe("The site did not confirm the theme change. No details were returned. Check your connection to the site.");
  });
});

describe("useThemes — activation through the admin HTTP client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    adminFailureChannel.reset();
  });

  // The mounted route test exercises the unstyled copy. Here the client must preserve
  // any refusal, including a message it cannot infer from the theme id or HTTP status.
  async function activateWithResponse(response: Response) {
    const send = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", send);
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    port.setActiveTheme = defaultThemesPort.setActiveTheme;
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(send).toHaveBeenCalledExactlyOnceWith("/api/admin/v1/workspaces/workspace-local/presentation",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ activeThemeId: "quartz" }) }));
    expect(result.current.settings?.activeThemeId).toBe("basic");
    expect(result.current.busyTheme).toBeNull();
    return result.current.error;
  }

  it("keeps the PATCH refusal verbatim without inventing an incident id", async () => {
    const response = Response.json({ error: "theme 'quartz' is not supported" }, { status: 400 });
    expect(await activateWithResponse(response)).toBe("theme 'quartz' is not supported");
  });

  it("adds the nested incident id when the explanation does not already include it", async () => {
    const response = Response.json({
      error: { message: "The theme could not be saved.", details: { errorId: "ERR-5B17-2016-A193-F8BC" } },
    }, { status: 500 });
    expect(await activateWithResponse(response)).toBe("The theme could not be saved. Reference ERR-5B17-2016-A193-F8BC.");
  });

  it("keeps an unexpected failure's server copy and its incident id, naming the id once", async () => {
    // `adminFailureResponse`'s actual envelope: the copy ends with the id and the body repeats it.
    const body = {
      code: "INTERNAL_ERROR",
      errorId: "ERR-5B17-2016-A193-F8BC",
      error: "The presentation setting operation could not be completed. Check the result before repeating this operation. Copy details and report this problem. (error ERR-5B17-2016-A193-F8BC)",
    };
    const message = await activateWithResponse(Response.json(body, { status: 500 }));
    expect(message).toBe(body.error);
    expect(message?.match(/ERR-5B17-2016-A193-F8BC/g)).toHaveLength(1);
  });
});

describe("useThemes — a failed activate keeps the screen on the server's answer", () => {
  it("re-reads the presentation after a failed write, so the Activate switch cannot stay on a state the server did not confirm", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    let presentation = await port.getPresentation();
    port.getPresentation = vi.fn(async () => presentation);
    // The write reaches the server and is stored, but its reply never makes it back: the client
    // cannot tell that from "nothing happened" without asking again.
    port.setActiveTheme = vi.fn(async ({ activeThemeId }: { activeThemeId: string }) => {
      presentation = { ...presentation, settings: { ...presentation.settings, activeThemeId } };
      throw new Error("the reply was lost after the save");
    });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    await waitFor(() => expect(result.current.settings?.activeThemeId).toBe("quartz"), { timeout: 5000 });
    expect(result.current.error).toBe("the reply was lost after the save");
    expect(result.current.busyTheme).toBeNull();
  });

  it("leaves the active theme, and therefore the switch, untouched when the server stored nothing", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic", "quartz"] });
    port.setActiveTheme = () => Promise.reject(new Error("Choose a valid theme and check its presentation settings."));
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic", "quartz"]));

    await act(async () => {
      await result.current.activate({ themeId: "quartz" });
    });

    expect(result.current.settings?.activeThemeId).toBe("basic");
    expect(result.current.busyTheme).toBeNull();
  });
});

describe("useThemes — rescan", () => {
  it("reloads settings/themes/tiers and reports what changed", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    // Only reconfigure the port's post-rescan response AFTER the initial mount load already
    // settled to its own fixture above — swapping it before `renderHook` would make the INITIAL
    // load (not the rescan) resolve to the post-rescan fixture, since both go through the same
    // `getPresentation` binding.
    port.rescanThemes = () =>
      Promise.resolve({ added: ["quartz"], removed: [], total: 2, availableThemeIds: ["basic", "quartz"], duplicateIds: [] });
    port.getPresentation = () =>
      Promise.resolve({
        settings: settingsFor("basic"),
        availableThemeIds: ["basic", "quartz"],
        availableThemes: [{ id: "basic", tier: "declarative" as const }, { id: "quartz", tier: "static" as const }],
      });

    await act(async () => {
      await result.current.rescan!();
    });

    expect(result.current.themes).toEqual(["basic", "quartz"]);
    expect(result.current.themeTiers).toEqual({ basic: "declarative", quartz: "static" });
    expect(result.current.rescanNotice).toBe("added quartz");
    expect(result.current.rescanning).toBe(false);
  });

  it("reports no changes, with the current theme count, when nothing added or removed", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    await act(async () => {
      await result.current.rescan!();
    });

    expect(result.current.rescanNotice).toBe("no changes — 1 themes");
  });

  it("reports duplicate theme ids appended to the summary", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    port.rescanThemes = () =>
      Promise.resolve({ added: [], removed: ["quartz"], total: 1, availableThemeIds: ["basic"], duplicateIds: ["basic"] });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    await act(async () => {
      await result.current.rescan!();
    });

    expect(result.current.rescanNotice).toBe(
      "removed quartz. Duplicate theme ids: basic — only one of each will ever load."
    );
  });

  it("sets error and stops rescanning when rescanThemes rejects", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    port.rescanThemes = () => Promise.reject(new Error("rescan failed"));
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    await act(async () => {
      await result.current.rescan!();
    });

    expect(result.current.error).toBe("rescan failed");
    expect(result.current.rescanning).toBe(false);
  });

  it("falls back to a generic rescan error message when the rejection is not an Error instance", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    port.rescanThemes = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    await act(async () => {
      await result.current.rescan!();
    });

    expect(result.current.error).toBe("The theme scan did not finish. No details were returned. Check your connection to the site.");
  });

  it("dismissRescanNotice clears a standing notice", async () => {
    const port = createFakeThemesPort({ availableThemeIds: ["basic"] });
    const { result } = renderHook(() => useThemes({ port, t: (k) => k }));
    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));

    await act(async () => {
      await result.current.rescan!();
    });
    expect(result.current.rescanNotice).not.toBeNull();

    act(() => result.current.dismissRescanNotice!());
    expect(result.current.rescanNotice).toBeNull();
  });
});

describe("useWiredThemes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wires the real api-backed port and a themes-i18n-bound translator", async () => {
    vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("es");
    const getPresentationSpy = vi.spyOn(themesApi, "getPresentation").mockResolvedValue({
      settings: { workspaceId: "ws", activeThemeId: "basic", updatedAt: new Date(0).toISOString() },
      availableThemeIds: ["basic"],
      availableThemes: [{ id: "basic", tier: "declarative" }],
      activeThemeTemplates: [],
      activeThemeStaticPageIds: [],
    });

    const { result } = renderHook(() => useWiredThemes());

    expect(result.current.t("Themes")).toBe("Themes");
    await waitFor(() => expect(result.current.t("Themes")).toBe("Temas"));

    await waitFor(() => expect(result.current.themes).toEqual(["basic"]));
    expect(getPresentationSpy).toHaveBeenCalledTimes(1);
  });
});
