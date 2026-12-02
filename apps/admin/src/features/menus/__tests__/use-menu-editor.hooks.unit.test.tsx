import { defaultAdminLocalePort } from "@/hooks/admin-locale-dependencies.hooks";
import { useWiredMenuEditor } from "../hooks/use-menu-editor.hooks";
import * as router from "@jini-ai/admin/shell/lib/router";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminMenu } from "@jini-ai/admin/screens/menus/api/menus-api.types";
import { menusApi, menusHostKit, defaultMenusPort } from "@/features/menus/menus-host-ports";
import { ApiError } from "@/lib/admin-http/request";
import { VERSION_CONFLICT_MESSAGE } from "@jini-ai/admin/shell/lib/version-conflict";
import { createFakeMenusPort } from "@jini-ai/admin/screens/menus/hooks/menus-dependencies.hooks";
import { useMenuEditor } from "@jini-ai/admin/screens/menus/hooks/use-menu-editor.hooks";

/**
 * @file `useMenuEditor` driven against the injected `MenusPort`, no `fetch` stub and no `api`
 * spy. `MenuEditor.tsx` has no component-level DI seam (unlike `Jini redirects/react/pages/RedirectsPage.tsx`/`PageEditor.tsx`),
 * so `MenuEditor.unit.test.tsx` exercises the hook only indirectly through a full component
 * render with `fetch` stubbed — this is the first test to exercise the hook itself.
 */

const MENU: AdminMenu = {
  id: "m1",
  workspaceId: "ws1",
  slug: "main",
  title: "Main menu",
  status: "draft",
  items: [{ id: "i1", label: "Home", target: { kind: "url", href: "/" } }],
  locations: [],
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useMenuEditor — injected port (no fetch stub, no api spy)", () => {
  it("loads an existing menu from the injected port and never touches the real api client", async () => {
    const getSpy = vi.spyOn(menusApi, "getMenu");
    const port = createFakeMenusPort({ menus: [MENU] });
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.title).toBe("Main menu");
    expect(result.current.items).toEqual(MENU.items);
    expect(getSpy).not.toHaveBeenCalled();
  });

  it("appends children and roots without replacing existing items or the other parent", async () => {
    const child = { id: "child", label: "Child", target: { kind: "url" as const, href: "/child" } };
    const parent = { ...MENU.items[0]!, children: [child] };
    const other = { ...MENU.items[0]!, id: "other", children: [child] };
    const port = createFakeMenusPort({ menus: [{ ...MENU, items: [parent, other] }] });
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.addChildAt({ path: [0] }));
    expect(result.current.items[0]?.children).toHaveLength(2);
    expect(result.current.items[0]?.children?.[0]).toEqual(child);
    expect(result.current.items[0]?.children?.[1]).toEqual({ id: expect.any(String), label: "", target: { kind: "url", href: "" } });
    expect(result.current.items[1]).toEqual(other);
    const existing = result.current.items;
    act(() => result.current.addRootItem());
    expect(result.current.items).toHaveLength(3);
    expect(result.current.items.slice(0, 2)).toEqual(existing);
    expect(result.current.items[2]).toEqual({ id: expect.any(String), label: "", target: { kind: "url", href: "" } });
  });

  it.each([new Error("Load denied"), "unknown failure"])("surfaces a load rejection and clears loading (%s)", async (failure) => {
    const port = createFakeMenusPort();
    port.getMenu = vi.fn().mockRejectedValue(failure);
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(failure instanceof Error ? failure.message : "failed to load menu");
    expect(result.current.menu).toBeNull();
    expect(result.current.message).toBeNull();
  });

  it("reports save failure without success and keeps unsaved edits dirty", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    port.updateMenuTree = vi.fn().mockRejectedValue(new Error("Version conflict"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setTitle({ next: "Renamed" }));
    await act(async () => { await result.current.save(); });
    expect(result.current.error).toBe("Version conflict");
    expect(result.current.message).toBeNull();
    expect(result.current.saving).toBe(false);
    expect(result.current.menu?.version).toBe(1);
    expect(result.current.confirmLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("shows the translated conflict copy, not the raw server message, when a save loses the compare-and-set", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    port.updateMenuTree = vi.fn().mockRejectedValue(
      new ApiError({ message: "menu 'm1' was modified concurrently (expected version 1, found 2)", status: 409 }, { code: "VERSION_CONFLICT" })
    );
    const t = (key: string) => (key === VERSION_CONFLICT_MESSAGE ? "TRANSLATED CONFLICT" : key);
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.save(); });
    expect(result.current.error).toBe("TRANSLATED CONFLICT");
    expect(result.current.menu?.version).toBe(1);
  });

  it("keeps the server message for a code-less 409 (slug already taken)", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    port.updateMenuTree = vi.fn().mockRejectedValue(new ApiError({ message: "slug 'main' already exists", status: 409 }));
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: () => "TRANSLATED" } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.save(); });
    expect(result.current.error).toBe("slug 'main' already exists");
  });

  it("falls back to 'save failed' when the save rejects with a non-Error value", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    port.updateMenuTree = vi.fn().mockRejectedValue("boom");
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.save(); });
    expect(result.current.error).toBe("save failed");
  });

  it("saves the edited metadata and tree with the loaded version, then re-baselines the dirty guard", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    const update = vi.spyOn(port, "updateMenuTree");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => {
      result.current.setTitle({ next: "Renamed" });
      result.current.setSlug({ next: "renamed-menu" });
      result.current.changeAt({ path: [0], fn: (item) => ({ ...item, label: "Start" }) });
    });
    expect(result.current.confirmLeave()).toBe(false);
    confirm.mockClear();
    const items = result.current.items;
    await act(async () => { await result.current.save(); });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      target: { id: "m1", expectedVersion: 1, items },
      options: { title: "Renamed", slug: "renamed-menu" },
    });
    expect(result.current.message).toBe("Saved · version 2");
    expect(result.current.error).toBeNull();
    expect(result.current.confirmLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    // The next update must use the newly saved version too.
    await act(async () => { await result.current.save(); });
    expect(update).toHaveBeenLastCalledWith({
      target: { id: "m1", expectedVersion: 2, items },
      options: { title: "Renamed", slug: "renamed-menu" },
    });
  });

  it("routes create through the injected port and calls the injected navigate, never the real router", async () => {
    const createSpy = vi.spyOn(menusApi, "createMenu");
    const port = createFakeMenusPort();
    const fakeNavigate = vi.fn();
    const { result } = renderHook(() => useMenuEditor({ menuId: null, dependencies: { kit: menusHostKit, port, navigate: fakeNavigate, t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.setTitle({ next: "New menu" }));
    act(() => result.current.setSlug({ next: "new-menu" }));
    await act(async () => {
      await result.current.save();
    });

    expect(port.menus).toHaveLength(1);
    expect(port.menus[0]?.title).toBe("New menu");
    expect(port.menus[0]?.slug).toBe("new-menu");
    // readable-slugs S6b: address bar after "New menu" reads the slug, not the raw id.
    expect(fakeNavigate).toHaveBeenCalledWith(`/menus/${port.menus[0]?.slug}`);
    expect(fakeNavigate).toHaveBeenCalledWith("/menus/new-menu");
    expect(createSpy).not.toHaveBeenCalled();
  });

  /**
   * Negative verification (per this refactor's own required check): temporarily replacing
   * `port.getMenu(...)`/`port.createMenu(...)`/`navigate(...)` in `use-menu-editor.hooks.ts` with
   * direct calls to the real `api`/`lib/router` imports and re-running this suite fails both
   * assertions above (no real network in this test env) — see this feature's commit/handoff report
   * for the recorded run.
   */
  it("stays loading while the injected port's get call is still pending", () => {
    const port = createFakeMenusPort();
    port.getMenu = () => new Promise(() => {});
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    expect(result.current.loading).toBe(true);
    expect(result.current.menu).toBeNull();
  });

  it("ignores an older getMenu response that arrives after the next menu has loaded", async () => {
    const menuB: AdminMenu = { ...MENU, id: "m2", title: "Menu B", slug: "menu-b", items: [] };
    const port = createFakeMenusPort();
    let resolveA!: (value: { menu: AdminMenu }) => void;
    let resolveB!: (value: { menu: AdminMenu }) => void;
    const pendingA = new Promise<{ menu: AdminMenu }>((resolve) => { resolveA = resolve; });
    const pendingB = new Promise<{ menu: AdminMenu }>((resolve) => { resolveB = resolve; });
    port.getMenu = ({ id }) => id === "m1" ? pendingA : pendingB;
    const navigate = vi.fn();
    const { result, rerender } = renderHook(
      ({ id }) => useMenuEditor({ menuId: id, dependencies: { kit: menusHostKit, port, navigate, t: (k) => k } }),
      { initialProps: { id: "m1" } }
    );
    rerender({ id: "m2" });
    expect(result.current.loading).toBe(true);
    await act(async () => { resolveB({ menu: menuB }); await pendingB; });
    expect(result.current.loading).toBe(false);
    expect(result.current.title).toBe("Menu B");
    await act(async () => { resolveA({ menu: MENU }); await pendingA; });
    expect(result.current.menu).toEqual(menuB);
    expect(result.current.title).toBe("Menu B");
    expect(result.current.slug).toBe("menu-b");
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  /**
   * Stale-response race, save() half (2026-08-12 audit finding): clicking Save on menu A, then
   * navigating to menu B before `updateMenuTree` resolves, must not let A's (now-stale) response
   * overwrite B's state — that would silently show A's saved title/items under B's URL, and a
   * SECOND save from there would then write to the wrong record (`menu.id` would still read A's
   * id). Negatively verified per this fix's own commit: reverting the `activeMenuIdRef` guard in
   * `save()` (restoring the pre-fix body) makes this test fail — `title`/`items` end up A's
   * post-save values instead of B's.
   */
  it("does not let a stale updateMenuTree response (for a menu navigated away from while saving) overwrite the currently-viewed menu", async () => {
    const MENU_A: AdminMenu = { ...MENU, id: "menu-a", title: "Menu A", version: 2 };
    const MENU_B: AdminMenu = {
      ...MENU,
      id: "menu-b",
      title: "Menu B",
      version: 7,
      items: [{ id: "i2", label: "About", target: { kind: "url", href: "/about" } }],
    };
    const port = createFakeMenusPort({ menus: [MENU_A, MENU_B] });

    let resolveSaveA!: (value: { menu: AdminMenu }) => void;
    const pendingSaveA = new Promise<{ menu: AdminMenu }>((resolve) => {
      resolveSaveA = resolve;
    });
    port.updateMenuTree = ({ target }) => (target.id === "menu-a" ? pendingSaveA : Promise.reject(new Error("unexpected updateMenuTree call")));

    const { result, rerender } = renderHook(
      (props: { menuId: string }) => useMenuEditor({ menuId: props.menuId, dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }),
      { initialProps: { menuId: "menu-a" } }
    );
    await waitFor(() => expect(result.current.title).toBe("Menu A"));

    // Click Save on menu A — its updateMenuTree call is now in flight.
    act(() => {
      void result.current.save();
    });

    // Navigate to menu B before A's save resolves.
    rerender({ menuId: "menu-b" });
    await waitFor(() => expect(result.current.title).toBe("Menu B"));

    // Resolve A's save last — the exact out-of-order arrival a slow connection can produce.
    await act(async () => {
      resolveSaveA({ menu: { ...MENU_A, version: 3, title: "Menu A edited after navigating away" } });
      await Promise.resolve();
    });

    expect(result.current.menu?.id).toBe("menu-b");
    expect(result.current.title).toBe("Menu B");
    expect(result.current.items).toEqual(MENU_B.items);
    expect(result.current.message).toBeNull();
  });

  /**
   * S4a (sink of M4, 2026-09-20) — the Save button had no `disabled` at all, so a double click sent
   * two `updateMenuTree` calls carrying the same (now-stale-by-the-second-call) `expectedVersion`.
   * Today there is no re-entry guard, so both same-tick calls reach the port — this is RED.
   */
  it("saving is true while a save is in flight, and two same-tick save() calls reach updateMenuTree only once", async () => {
    let updateCalls = 0;
    let resolveSave!: () => void;
    const port = createFakeMenusPort({ menus: [MENU] });
    port.updateMenuTree = () => {
      updateCalls += 1;
      return new Promise((resolve) => {
        resolveSave = () => resolve({ menu: { ...MENU, version: MENU.version + 1, title: "Renamed" } });
      });
    };
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.setTitle({ next: "Renamed" }));
    expect(result.current.saving).toBe(false);

    act(() => {
      void result.current.save();
      void result.current.save();
    });

    expect(result.current.saving).toBe(true);
    await waitFor(() => expect(updateCalls).toBe(1));

    await act(async () => {
      resolveSave();
      await Promise.resolve();
    });

    expect(result.current.saving).toBe(false);
  });
});

// readable-slugs S6b (2026-09-23): an old id-based bookmark quietly catches up to the slug URL,
// same `slugRedirectPath` (`lib/slug-redirect-path.ts`) rule posts/pages/widgets already apply.
describe("useMenuEditor — slug redirect on load", () => {
  const MENU_UUID = "b7e6c8a0-1f2d-4e3a-9c5b-6a7d8e9f0a1b";

  it("replace-navigates to the slug URL when menuId is the menu's raw (UUID-shaped) id", async () => {
    const port = createFakeMenusPort({ menus: [{ ...MENU, id: MENU_UUID, slug: "hello-menu" }] });
    const navigate = vi.fn();
    const { result } = renderHook(() => useMenuEditor({ menuId: MENU_UUID, dependencies: { kit: menusHostKit, port, navigate, t: (k) => k } }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(navigate).toHaveBeenCalledWith("/menus/hello-menu", { replace: true });
  });

  it("does not navigate when menuId already IS the menu's slug", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    const navigate = vi.fn();
    const { result } = renderHook(() => useMenuEditor({ menuId: MENU.slug, dependencies: { kit: menusHostKit, port, navigate, t: (k) => k } }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(navigate).not.toHaveBeenCalled();
  });
});


it('translates a menu load fallback while preserving a real server error message', async () => {
  const port = createFakeMenusPort();
  port.getMenu = async () => { throw 'unstructured failure'; };
  const { result } = renderHook(() => useMenuEditor({ menuId: 'm1', dependencies: { kit: menusHostKit, port, navigate: () => {},
    t: key => key === 'failed to load menu' ? 'Impossible de charger le menu' : key } }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Impossible de charger le menu');
});

it("edits and removes nested items without changing their siblings or the loaded tree", async () => {
  const leaf = { id: "leaf", label: "Leaf", target: { kind: "url" as const, href: "/leaf" } };
  const sibling = { ...leaf, id: "sibling", label: "Sibling" };
  const parent = { ...leaf, id: "parent", children: [leaf, sibling] };
  const other = { ...leaf, id: "other" };
  const port = createFakeMenusPort({ menus: [{ ...MENU, items: [parent, other] }] });
  const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key } }));
  await waitFor(() => expect(result.current.loading).toBe(false));

  act(() => result.current.changeAt({ path: [0, 0], fn: (item) => ({ ...item, label: "Changed" }) }));
  expect(result.current.items[0]?.children).toEqual([{ ...leaf, label: "Changed" }, sibling]);
  expect(result.current.items[1]).toEqual(other);
  expect(parent.children).toEqual([leaf, sibling]);
  act(() => result.current.removeAt({ path: [0, 0] }));
  expect(result.current.items).toEqual([{ ...parent, children: [sibling] }, other]);
  act(() => result.current.removeAt({ path: [1] }));
  expect(result.current.items).toEqual([{ ...parent, children: [sibling] }]);
});

it("empty edit and removal paths preserve the tree and absent child paths preserve existing items", async () => {
  const port = createFakeMenusPort({ menus: [MENU] });
  const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key } }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => {
    result.current.changeAt({ path: [], fn: () => { throw new Error("empty path must not edit an item"); } });
    result.current.removeAt({ path: [] });
  });
  expect(result.current.items).toEqual(MENU.items);
  act(() => result.current.changeAt({ path: [0, 0], fn: () => { throw new Error("missing child must not be edited"); } }));
  expect(result.current.items).toEqual([{ ...MENU.items[0], children: [] }]);
  act(() => result.current.removeAt({ path: [0, 0] }));
  expect(result.current.items).toEqual([{ ...MENU.items[0], children: [] }]);
});

it("adds nested children and reorders siblings while respecting the first and last positions", async () => {
  const first = { ...MENU.items[0]!, id: "first" };
  const second = { ...first, id: "second" };
  const parent = { ...first, id: "parent", children: [first, second] };
  const other = { ...first, id: "other" };
  const port = createFakeMenusPort({ menus: [{ ...MENU, items: [parent, other] }] });
  const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key } }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => result.current.moveAt({ path: [0, 0], direction: -1 }));
  expect(result.current.items).toEqual([parent, other]);
  act(() => result.current.moveAt({ path: [9, 0], direction: 1 }));
  expect(result.current.items).toEqual([parent, other]);
  act(() => result.current.moveAt({ path: [1, 0], direction: 1 }));
  expect(result.current.items).toEqual([parent, other]);
  act(() => result.current.moveAt({ path: [0, 1], direction: 1 }));
  expect(result.current.items).toEqual([parent, other]);
  act(() => result.current.moveAt({ path: [0, 0], direction: 1 }));
  expect(result.current.items).toEqual([{ ...parent, children: [second, first] }, other]);
  act(() => result.current.moveAt({ path: [1], direction: -1 }));
  expect(result.current.items).toEqual([other, { ...parent, children: [second, first] }]);
  act(() => result.current.addChildAt({ path: [0, 0] }));
  expect(result.current.items[0]).toEqual({ ...other, children: [] });
  act(() => result.current.addChildAt({ path: [1, 0] }));
  expect(result.current.items[1]?.children?.[0]?.children).toEqual([
    { id: expect.any(String), label: "", target: { kind: "url", href: "" } },
  ]);
  act(() => result.current.addChildAt({ path: [] }));
  expect(result.current.items).toHaveLength(3);
  expect(result.current.items[2]).toEqual({ id: expect.any(String), label: "", target: { kind: "url", href: "" } });
  expect(parent.children).toEqual([first, second]);
});

it("a failed previous load cannot clear the next menu's loading state or set its error", async () => {
  let rejectOld!: (error: Error) => void;
  let resolveCurrent!: (value: { menu: AdminMenu }) => void;
  const oldLoad = new Promise<{ menu: AdminMenu }>((_, reject) => { rejectOld = reject; });
  const currentLoad = new Promise<{ menu: AdminMenu }>((resolve) => { resolveCurrent = resolve; });
  const port = createFakeMenusPort();
  port.getMenu = ({ id }) => id === "old" ? oldLoad : currentLoad;
  const deps = { kit: menusHostKit, port, navigate: vi.fn(), t: (key: string) => key };
  const { result, rerender } = renderHook(({ id }) => useMenuEditor({ menuId: id, dependencies: deps }), { initialProps: { id: "old" } });
  rerender({ id: "m1" });
  await act(async () => { rejectOld(new Error("old request failed")); await oldLoad.catch(() => {}); });
  expect(result.current.loading).toBe(true);
  expect(result.current.error).toBeNull();
  await act(async () => { resolveCurrent({ menu: MENU }); await currentLoad; });
  expect(result.current.loading).toBe(false);
  expect(result.current.menu).toEqual(MENU);
  expect(result.current.error).toBeNull();
});

it("save while the initial menu is pending leaves the store untouched and releases the saving guard", async () => {
  let resolveLoad!: (value: { menu: AdminMenu }) => void;
  const port = createFakeMenusPort({ menus: [MENU] });
  port.getMenu = () => new Promise((resolve) => { resolveLoad = resolve; });
  const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key } }));
  await act(async () => { await result.current.save(); });
  expect(result.current.saving).toBe(false);
  expect(port.menus).toEqual([MENU]);
  expect(result.current.message).toBeNull();
  await act(async () => { resolveLoad({ menu: MENU }); });
  await act(async () => { await result.current.save(); });
  expect(port.menus[0]?.version).toBe(2);
});

it("copying an unsaved menu does not write an embed or show success feedback", async () => {
  const writes: string[] = [];
  const clipboard = { writeText: async (text: string) => { writes.push(text); } };
  const { result } = renderHook(() => useMenuEditor({ menuId: null, dependencies: { kit: menusHostKit, port: createFakeMenusPort(), navigate: vi.fn(), t: (key) => key, clipboard } }));
  await act(async () => { await result.current.copyHtmlEmbed(); });
  expect(writes).toEqual([]);
  expect(result.current.copyFeedback).toBeNull();
});

it("new menu items use the injected browser UUID without reading fallback entropy", () => {
  const port = createFakeMenusPort();
  const { result } = renderHook(() => useMenuEditor({ menuId: null, dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key,
    itemIdSource: { crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
      nowMs: () => { throw new Error("UUID creation must not read the clock"); },
      random: () => { throw new Error("UUID creation must not read fallback randomness"); },
    },
  } }));
  act(() => result.current.addRootItem());
  expect(result.current.items).toEqual([{ id: "00000000-0000-4000-8000-000000000001", label: "", target: { kind: "url", href: "" } }]);
});

it.each([undefined, {}])("new menu items use the clock and entropy fallback when UUID support is missing (%j)", (crypto) => {
  const port = createFakeMenusPort();
  const { result } = renderHook(() => useMenuEditor({ menuId: null, dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (key) => key,
    itemIdSource: { crypto, nowMs: () => 1000, random: () => 0.5 },
  } }));
  act(() => result.current.addChildAt({ path: [] }));
  expect(result.current.items).toEqual([{ id: "item-1000-i", label: "", target: { kind: "url", href: "" } }]);
});

it.each(["success", "failure"] as const)("a late clipboard %s cannot set feedback on another menu", async (outcome) => {
  const other = { ...MENU, id: "m2", slug: "other", title: "Other" };
  const port = createFakeMenusPort({ menus: [MENU, other] });
  let resolveCopy!: () => void;
  let rejectCopy!: (error: Error) => void;
  const copying = new Promise<void>((resolve, reject) => { resolveCopy = resolve; rejectCopy = reject; });
  const writes: string[] = [];
  const clipboard = { writeText: (text: string) => { writes.push(text); return copying; } };
  const deps = { kit: menusHostKit, port, clipboard, navigate: vi.fn(), t: (key: string) => key };
  const { result, rerender } = renderHook(({ id }) => useMenuEditor({ menuId: id, dependencies: deps }), { initialProps: { id: "m1" } });
  await waitFor(() => expect(result.current.loading).toBe(false));
  let pending!: Promise<void>;
  act(() => { pending = result.current.copyHtmlEmbed(); });
  rerender({ id: "m2" });
  await waitFor(() => expect(result.current.menu?.id).toBe("m2"));
  await act(async () => {
    if (outcome === "success") resolveCopy();
    else rejectCopy(new Error("clipboard denied"));
    await pending;
  });
  expect(writes).toEqual([`<div data-embed-config='{"type":"menu","id":"main","mode":"html"}'></div>`]);
  expect(result.current.copyFeedback).toBeNull();
  expect(result.current.menu).toEqual(other);
});

it("a failed save for a previous menu cannot put an error on the current menu", async () => {
  const other = { ...MENU, id: "m2", title: "Other", slug: "other" };
  const port = createFakeMenusPort({ menus: [MENU, other] });
  let rejectSave!: (error: Error) => void;
  port.updateMenuTree = () => new Promise((_, reject) => { rejectSave = reject; });
  const deps = { kit: menusHostKit, port, navigate: vi.fn(), t: (key: string) => key };
  const { result, rerender } = renderHook(({ id }) => useMenuEditor({ menuId: id, dependencies: deps }), { initialProps: { id: "m1" } });
  await waitFor(() => expect(result.current.loading).toBe(false));
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  rerender({ id: "m2" });
  await waitFor(() => expect(result.current.menu?.id).toBe("m2"));
  await act(async () => { rejectSave(new Error("old menu save failed")); await saving; });
  expect(result.current.error).toBeNull();
  expect(result.current.message).toBeNull();
  expect(result.current.saving).toBe(false);
  expect(result.current.menu).toEqual(other);
  expect(port.menus).toEqual([MENU, other]);
});

it.each([
  { failure: new ApiError({ message: "Raw conflict", status: 409 }, { code: "VERSION_CONFLICT" }), expected: `translated:${VERSION_CONFLICT_MESSAGE}` },
  { failure: new ApiError({ message: "Slug already exists", status: 409 }), expected: "Slug already exists" },
  { failure: new Error("Permission denied"), expected: "Permission denied" },
  { failure: new Error(""), expected: "" },
  { failure: "not an Error", expected: "save failed" },
  { failure: null, expected: "save failed" },
])("pins save error precedence and releases the saving guard: $expected", async ({ failure, expected }) => {
  const port = createFakeMenusPort({ menus: [MENU] });
  port.updateMenuTree = vi.fn().mockRejectedValue(failure);
  const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit,
    port, navigate: vi.fn(), t: (key) => `translated:${key}`,
  } }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => { await result.current.save(); });
  expect(result.current.error).toBe(expected);
  expect(result.current.message).toBeNull();
  expect(result.current.menu?.version).toBe(1);
  expect(result.current.saving).toBe(false);
  await act(async () => { await result.current.save(); });
  expect(port.updateMenuTree).toHaveBeenCalledTimes(2);
});

describe("useMenuEditor — remaining controller contracts", () => {
  it("removing a stale nested path under a leaf leaves that item's content intact", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.removeAt({ path: [0, 0] }));
    expect(result.current.items).toEqual([{ ...MENU.items[0], children: [] }]);
  });

  it("reports a non-Error load failure with the translated fallback", async () => {
    const port = createFakeMenusPort({ menus: [MENU] });
    port.getMenu = () => Promise.reject("offline");
    const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => `t:${k}` } }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("t:failed to load menu");
  });

  it("copies the embed through the browser clipboard when none is injected", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    try {
      const port = createFakeMenusPort({ menus: [MENU] });
      const { result } = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { kit: menusHostKit, port, navigate: vi.fn(), t: (k) => k } }));
      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () => { await result.current.copyHtmlEmbed(); });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0]?.[0]).toContain("main");
      expect(result.current.copyFeedback).toBe("Copied!");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("forwards replace navigation when a wired menu is opened by its legacy id", async () => {
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  const id = "b7e6c8a0-1f2d-4e3a-9c5b-6a7d8e9f0a1b";
  vi.spyOn(menusApi, "getMenu").mockResolvedValue({ menu: { ...MENU, id, slug: "canonical-menu" } });
  vi.spyOn(defaultMenusPort, "listPages").mockResolvedValue({ pages: [] });
  const navigate = vi.spyOn(router, "navigate").mockImplementation(() => {});
  const { result } = renderHook(() => useWiredMenuEditor({ menuId: id }));
  await waitFor(() => expect(result.current.title).toBe("Main menu"));
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/menus/canonical-menu" }, { replace: true });
});
