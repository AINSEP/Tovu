import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../../lib/admin-http/request";
import { NO_THEME_ID } from "../api/themes-api.types";
import type { ThemeBundlePlan, ThemeBundlePlugin } from "../api/theme-bundles-api";
import { useThemeBundle, type ThemeBundlePort } from "../hooks/use-theme-bundle.hooks";
import { translateThemeBundle } from "../theme-bundle-i18n";
import { ThemeBundleDialog } from "../ThemeBundleDialog";

afterEach(cleanup);

const en = (key: string) => translateThemeBundle({ locale: "en", key });
const gallery = (over: Partial<ThemeBundlePlugin> = {}): ThemeBundlePlugin => ({ id: "gallery", name: "Gallery", range: "^1", action: "enable", version: "1.0.0", ...over });
const planOf = (plugins: ThemeBundlePlugin[], planId = "p1"): ThemeBundlePlan =>
  ({ themeId: "static/shop", planId, plugins, ready: plugins.every(({ action }) => action === "present" || action === "enable") });

function setup({ plans, activate = async () => ({}), canInstall = true }: { plans: (ThemeBundlePlan | Error)[]; activate?: () => Promise<unknown>; canInstall?: boolean }) {
  const queue = [...plans];
  const port = {
    plan: vi.fn(async () => { const next = queue.length > 1 ? queue.shift()! : queue[0]!; if (next instanceof Error) throw next; return next; }),
    activate: vi.fn(activate),
    canInstall: vi.fn(async () => canInstall),
    pluginInstall: {} as ThemeBundlePort["pluginInstall"],
  };
  const deps = { ordinary: vi.fn(async () => {}), onActivated: vi.fn(), onCheckFailed: vi.fn() };
  const view = renderHook(() => useThemeBundle({ port, t: en, tPlugins: (key) => key, activate: deps.ordinary, onActivated: deps.onActivated, onCheckFailed: deps.onCheckFailed }));
  return { port, ...deps, view, open: () => act(() => view.result.current.requestActivate({ themeId: "static/shop" })) };
}

describe("useThemeBundle", () => {
  it("switches straight away when the theme needs no plugins", async () => {
    const { open, ordinary, view } = setup({ plans: [planOf([])] });
    await open();
    expect(ordinary).toHaveBeenCalledWith({ themeId: "static/shop" });
    expect(view.result.current.review).toBeNull();
  });

  it("does not check anything when themes are being turned off", async () => {
    const { ordinary, port, view } = setup({ plans: [planOf([])] });
    await act(() => view.result.current.requestActivate({ themeId: NO_THEME_ID }));
    expect(ordinary).toHaveBeenCalledWith({ themeId: NO_THEME_ID });
    expect(port.plan).not.toHaveBeenCalled();
  });

  it("asks first, then sends exactly the reviewed plan", async () => {
    const { open, ordinary, onActivated, port, view } = setup({ plans: [planOf([gallery()])] });
    await open();
    expect(ordinary).not.toHaveBeenCalled();
    expect(port.activate).not.toHaveBeenCalled();
    await act(() => view.result.current.confirm());
    expect(port.activate).toHaveBeenCalledExactlyOnceWith({ themeId: "static/shop", planId: "p1" });
    expect(onActivated).toHaveBeenCalled();
    expect(view.result.current.review).toBeNull();
  });

  it("changes nothing on cancel, even when the check answers late", async () => {
    let answer!: (plan: ThemeBundlePlan) => void;
    const { port, view } = setup({ plans: [planOf([gallery()])] });
    port.plan.mockImplementationOnce(() => new Promise<ThemeBundlePlan>((resolve) => { answer = resolve; }));
    let pending!: Promise<void>;
    act(() => { pending = view.result.current.requestActivate({ themeId: "static/shop" }); });
    act(() => view.result.current.cancel());
    await act(async () => { answer(planOf([gallery()])); await pending; });
    expect(view.result.current.review).toBeNull();
    expect(port.activate).not.toHaveBeenCalled();
  });

  it("offers the plugin install only when a file is needed and this server takes one", async () => {
    const missing = planOf([gallery({ action: "missing" })]);
    const allowed = setup({ plans: [missing] });
    await allowed.open();
    expect(allowed.view.result.current.install).not.toBeNull();
    expect(allowed.view.result.current.install?.t("It stays off in every workspace until you turn it on.")).toBe("It stays off until you turn on this theme.");
    await act(() => allowed.view.result.current.confirm());
    expect(allowed.port.activate).not.toHaveBeenCalled();

    const refused = setup({ plans: [missing], canInstall: false });
    await refused.open();
    expect(refused.view.result.current).toMatchObject({ install: null, installUnavailable: true });

    const ready = setup({ plans: [planOf([gallery()])] });
    await ready.open();
    expect(ready.view.result.current).toMatchObject({ install: null, installUnavailable: false });
    expect(ready.port.canInstall).not.toHaveBeenCalled();
  });

  it("shows the new list when something changed after the review opened", async () => {
    const { open, view } = setup({
      plans: [planOf([gallery()]), planOf([gallery({ action: "missing" })], "p2")],
      activate: async () => { throw new ApiError({ message: "changed", status: 409 }, { code: "THEME_BUNDLE_CHANGED" }); },
    });
    await open();
    await act(() => view.result.current.confirm());
    expect(view.result.current.review).toMatchObject({ planId: "p2", ready: false });
    expect(view.result.current.error).toBe("Something changed since you opened this. Check the list again.");
    expect(view.result.current.busyTheme).toBeNull();
  });

  it("reports a failed check on the screen and opens nothing", async () => {
    const { open, onCheckFailed, view } = setup({ plans: [new Error("offline")] });
    await open();
    expect(onCheckFailed).toHaveBeenLastCalledWith({ message: expect.any(String) });
    expect(view.result.current).toMatchObject({ review: null, busyTheme: null });
  });
});

describe("ThemeBundleDialog", () => {
  function Screen({ port }: { port: ThemeBundlePort }) {
    const controller = useThemeBundle({ port, t: en, tPlugins: (key) => key, activate: async () => {}, onActivated: () => {}, onCheckFailed: () => {} });
    return <><button onClick={() => void controller.requestActivate({ themeId: "static/shop" })}>open</button><ThemeBundleDialog controller={controller} themeNames={{ "static/shop": "Shop" }} /></>;
  }

  it("names the theme and what happens to each plugin, and holds the switch until nothing is left to do", async () => {
    const plugins = [gallery(), gallery({ id: "a", name: "Menus", action: "present" }), gallery({ id: "b", name: "Forms", action: "conflict", conflict: "taken", heldBy: "Old Forms" }),
      gallery({ id: "c", name: "Maps", action: "conflict", conflict: "version", version: "2.0.0" })];
    render(<Screen port={{ plan: async () => planOf(plugins), activate: async () => ({}), canInstall: async () => false, pluginInstall: {} as never }} />);
    fireEvent.click(screen.getByText("open"));
    await waitFor(() => expect(screen.getByText("Turn on Shop?")).toBeTruthy());
    for (const text of ["Will be turned on", "Already on", "Old Forms already does this job. Turn it off on the Plugins page first.", "Version 2.0.0 is installed, but this theme needs ^1."]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect((screen.getByText("Turn on theme and plugins").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});
