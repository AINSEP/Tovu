import { act, cleanup, render, renderHook, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminIdentityUser } from "@jini-ai/core/contracts/site/user-management-react";
import type { AdminTrashItemDto, AdminTrashPageDto, AdminTrashRestoreReportDto } from "@jini-ai/core/contracts/site/cms-trash";
import { useInvalidate, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { createFakeTrashPort, defaultTrashPort } from "../hooks/trash-dependencies.hooks";
import { trashApi } from "../api/trash-api";
import { useTrash } from "@jini-ai/admin/screens/trash/hooks/use-trash.hooks";
import { trashHostDeps, useWiredTrash } from "../hooks/use-trash.hooks";
import type { TrashPort } from "@jini-ai/admin/screens/trash/hooks/trash-port.hooks";
import { KEYS, TRASH_RESOURCE } from "@jini-ai/admin/screens/trash/rules";

/**
 * @file `useTrash` — the Trash screen's whole state, against an injected port.
 *
 * The cases here are the ones where getting it wrong is expensive: what the two batch endpoints are
 * actually SENT (a purge names trash row ids, a restore names `{entityType, entityId}` — sending
 * the wrong one would either 400 or, worse, act on the wrong row), what the operator is told when
 * only some items moved, and whether a background refresh can leave a stale id in the selection
 * that a later "Delete permanently" would then destroy.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function item(overrides: Partial<AdminTrashItemDto> = {}): AdminTrashItemDto {
  return {
    id: "trash-1",
    entityType: "post",
    entityId: "post-1",
    title: "A post",
    subtitle: null,
    trashedAt: "2026-09-01T00:00:00.000Z",
    purgeAfter: "2026-10-31T00:00:00.000Z",
    daysRemaining: 41,
    actorPrincipalId: "principal-1",
    actorPluginId: null,
    actorUsername: "jdoe",
    ...overrides,
  };
}

function user(overrides: Partial<AdminIdentityUser> = {}): AdminIdentityUser {
  return {
    principalId: "principal-1",
    workspaceId: "ws-1",
    username: "admin",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    roleIds: [],
    policyIds: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  resetContentRefreshBus();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useTrash", () => {
  it("restores through the bound client and retains its refusal projection", async () => {
    vi.spyOn(defaultTrashPort, "listTrash").mockResolvedValue({ items: [item()], nextCursor: null, retentionDays: 30 });
    vi.spyOn(defaultTrashPort, "listUsers").mockResolvedValue({ users: [] });
    const restore = vi.spyOn(trashApi, "restoreTrashItems").mockRejectedValue("offline");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const { result, unmount } = renderHook(() => useWiredTrash(), { wrapper });
    try {
      await waitFor(() => expect(result.current.items).toEqual([item()]));
      act(() => result.current.toggle("trash-1"));
      await act(async () => { await result.current.onRestoreSelected(); });
      expect(restore).toHaveBeenCalledTimes(1);
      expect(result.current.error).toBe("failed to restore");
      expect([...result.current.selected]).toEqual(["trash-1"]);
    } finally {
      unmount();
      vi.restoreAllMocks();
    }
  });
  it("ignores selection and batch actions before the first page arrives", async () => {
    const port = createFakeTrashPort();
    let resolvePage!: (page: AdminTrashPageDto) => void;
    port.listTrash = vi.fn(() => new Promise<AdminTrashPageDto>(resolve => { resolvePage = resolve; }));
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(port.listTrash).toHaveBeenCalledExactlyOnceWith({}));
    expect(result.current.items).toBeNull();
    act(() => result.current.toggleAll());
    await act(async () => { await result.current.onRestoreSelected(); await result.current.onPurgeConfirmed(); });
    expect(result.current.selected.size).toBe(0);
    expect(result.current.busy).toBe(false);
    expect(port.restoreCalls).toEqual([]);
    expect(port.purgeCalls).toEqual([]);
    await act(async () => resolvePage({ items: [item()], nextCursor: null, retentionDays: 30 }));
    await waitFor(() => expect(result.current.items).toEqual([item()]));
  });

  it("ignores a purge while a selected restore is pending", async () => {
    const port = createFakeTrashPort({ items: [item()] });
    let complete!: (report: AdminTrashRestoreReportDto) => void;
    port.restoreTrashItems = () => new Promise(resolve => { complete = resolve; });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual([item()]));
    act(() => result.current.toggle("trash-1"));
    let pending!: Promise<void>;
    act(() => { pending = result.current.onRestoreSelected(); });
    expect(result.current.busy).toBe(true);
    await act(() => result.current.onPurgeConfirmed());
    expect(port.purgeCalls).toEqual([]);
    expect([...result.current.selected]).toEqual(["trash-1"]);
    await act(async () => { complete({ restored: 1, results: [{ entityType: "post", entityId: "post-1", outcome: "restored" }] }); await pending; });
    expect(result.current.busy).toBe(false);
    expect(result.current.selected.size).toBe(0);
  });

  it("the wired controller loads rows and locale through the real API binding", async () => {
    const base = "/api/admin/v1/workspaces/workspace-local";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      calls.push(url);
      if (url === `${base}/trash`) return Response.json({ items: [item()], nextCursor: null, retentionDays: 30 });
      if (url === `${base}/users`) return Response.json({ users: [user()] });
      if (url === `${base}/settings/effective?namespace=core.language`) return Response.json({ data: [{ key: "locale", value: "es", sourceLayer: "user", defVersion: 1 }] });
      throw new Error(`Unexpected wired trash request: ${url}`);
    });
    const { result } = renderHook(() => useWiredTrash(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual([item()]));
    await waitFor(() => expect(result.current.locale).toBe("es"));
    await waitFor(() => expect([...result.current.actorUsernames]).toEqual([["principal-1", "admin"]]));
    expect(calls).toEqual(expect.arrayContaining([`${base}/trash`, `${base}/users`, `${base}/settings/effective?namespace=core.language`]));
    expect(result.current.error).toBeNull();
  });

  it("loads the first page through the injected port, without touching fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const port = createFakeTrashPort({ items: [item()], nextCursor: "cursor-2", retentionDays: 30 });

    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });

    await waitFor(() => expect(result.current.items).not.toBeNull());
    expect(result.current.items).toEqual([item()]);
    expect(result.current.nextCursor).toBe("cursor-2");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("purge sends TRASH ROW IDS and restore sends {entityType, entityId}", async () => {
    const port = createFakeTrashPort({ items: [item({ id: "row-9", entityId: "post-9" })] });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    act(() => result.current.toggle("row-9"));
    await act(async () => {
      await result.current.onRestoreSelected();
    });
    expect(port.restoreCalls).toEqual([{ items: [{ entityType: "post", entityId: "post-9" }] }]);
    expect(result.current.selected.size).toBe(0);

    await waitFor(() => expect(result.current.items).not.toBeNull());
    act(() => result.current.toggle("row-9"));
    await act(async () => {
      await result.current.onPurgeConfirmed();
    });
    expect(port.purgeCalls).toEqual([{ ids: ["row-9"] }]);
    expect(result.current.selected.size).toBe(0);
  });

  it.each(["restore", "purge"] as const)("reports a failed %s and retains the selection for retry", async (action) => {
    const port = createFakeTrashPort({ items: [item()] });
    const failed = vi.fn().mockRejectedValue("offline");
    if (action === "restore") port.restoreTrashItems = failed;
    else port.purgeTrashItems = failed;
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual([item()]));
    act(() => result.current.toggle("trash-1"));
    await act(() => action === "restore" ? result.current.onRestoreSelected() : result.current.onPurgeConfirmed());
    expect(failed).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(action === "restore" ? "failed to restore" : "failed to delete permanently");
    expect(result.current.busy).toBe(false);
    expect([...result.current.selected]).toEqual(["trash-1"]);
    expect(result.current.notice).toBeNull();
  });

  it("ignores another restore while busy and clears the selection after success", async () => {
    const port = createFakeTrashPort({ items: [item()] });
    let release!: (report: AdminTrashRestoreReportDto) => void;
    port.restoreTrashItems = vi.fn(() => new Promise<AdminTrashRestoreReportDto>((resolve) => { release = resolve; }));
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual([item()]));
    act(() => result.current.toggle("trash-1"));
    let first!: Promise<void>;
    act(() => { first = result.current.onRestoreSelected(); });
    expect(result.current.busy).toBe(true);
    await act(() => result.current.onRestoreSelected());
    expect(port.restoreTrashItems).toHaveBeenCalledTimes(1);
    await act(async () => { release({ restored: 1, results: [{ entityType: "post", entityId: "post-1", outcome: "restored" }] }); await first; });
    expect(result.current.busy).toBe(false);
    expect(result.current.selected.size).toBe(0);
    expect(result.current.error).toBeNull();
  });

  it.each([[1, "Restored. 1/2"], [0, "Nothing was restored."]] as const)("reports %i restored without claiming total success", async (restored, notice) => {
    const port = createFakeTrashPort({ items: [item(), item({ id: "row-2", entityId: "post-2" })], restoreReport: {
      restored, results: [{ entityType: "post", entityId: "post-1", outcome: restored ? "restored" : "forbidden" }, { entityType: "post", entityId: "post-2", outcome: "forbidden" }],
    } });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    act(() => result.current.toggleAll());
    await act(() => result.current.onRestoreSelected());
    expect(result.current.notice).toBe(notice);
    expect(result.current.selected.size).toBe(0);
  });

  it("select-all covers only the rows on screen, and toggles back off", async () => {
    const port = createFakeTrashPort({ items: [item({ id: "a" }), item({ id: "b" })], nextCursor: "more", retentionDays: 30 });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    act(() => result.current.toggleAll());
    expect([...result.current.selected].sort()).toEqual(["a", "b"]);
    expect(result.current.allSelected).toBe(true);

    act(() => result.current.toggleAll());
    expect(result.current.selected.size).toBe(0);
  });

  it("a partly forbidden purge says so, instead of reporting a silent success", async () => {
    const port = createFakeTrashPort({
      items: [item({ id: "a" }), item({ id: "b", entityType: "comment", entityId: "comment-1" })],
      purgeReport: {
        purged: 1,
        results: [
          { id: "a", outcome: "forbidden" },
          { id: "b", outcome: "purged" },
        ],
      },
    });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    act(() => { result.current.toggleAll(); result.current.setPurgeConfirmOpen(true); });
    expect(result.current.purgeConfirmOpen).toBe(true);
    await act(async () => {
      await result.current.onPurgeConfirmed();
    });

    expect(result.current.notice).toBe("Deleted permanently. 1/2");
    expect(result.current.purgeConfirmOpen).toBe(false);
  });

  it("a purge in which nothing succeeded does not claim anything was deleted", async () => {
    const port = createFakeTrashPort({
      items: [item({ id: "a" })],
      purgeReport: { purged: 0, results: [{ id: "a", outcome: "forbidden" }] },
    });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    act(() => result.current.toggle("a"));
    await act(async () => {
      await result.current.onPurgeConfirmed();
    });

    expect(result.current.notice).toBe("Nothing was deleted.");
  });

  it("an out-of-band write refreshes the list — the screen does not keep saying the Trash is empty", async () => {
    let page: AdminTrashItemDto[] = [];
    const port = {
      listCalls: [] as Array<{ cursor?: string }>,
      async listTrash(options: { cursor?: string }) {
        this.listCalls.push(options);
        return { items: page, nextCursor: null, retentionDays: 30 };
      },
      async restoreTrashItems() {
        return { restored: 0, results: [] };
      },
      async purgeTrashItems() {
        return { purged: 0, results: [] };
      },
    };

    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual([]));

    // An agent deletes a post: `content_post_delete` writes an index row and publishes on the bus.
    page = [item()];
    act(() => publishContentRefresh({ resources: [TRASH_RESOURCE] }));

    await waitFor(() => expect(result.current.items).toEqual([item()]));
  });

  it("a row that disappears from the list drops out of the selection", async () => {
    let page: AdminTrashItemDto[] = [item({ id: "a" }), item({ id: "b" })];
    const port = {
      async listTrash() {
        return { items: page, nextCursor: null, retentionDays: 30 };
      },
      async restoreTrashItems() {
        return { restored: 0, results: [] };
      },
      async purgeTrashItems() {
        return { purged: 0, results: [] };
      },
    };

    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());
    act(() => result.current.toggleAll());
    expect(result.current.selected.size).toBe(2);

    // The 60-day sweeper, or another operator, removed one of them.
    page = [item({ id: "a" })];
    act(() => publishContentRefresh({ resources: [TRASH_RESOURCE] }));

    await waitFor(() => expect([...result.current.selected]).toEqual(["a"]));
  });

  it("a failed load is reported rather than shown as an empty Trash", async () => {
    const port = createFakeTrashPort({ listError: new Error("boom") });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.items).toBeNull();
  });
});

/**
 * `actorUsernames` (2026-09-21): the client-side resolution table `rules.ts`'s `actorLabel` falls
 * back to when a row's `actorUsername` is absent — the owner's-own-deletions-read-'Unknown' report
 * against the desktop app's older server. Loaded through the SAME injected `port`, so these stay
 * fakeable exactly like every other call here; no direct `lib/api` reach.
 */
describe("useTrash — actorUsernames (2026-09-21)", () => {
  it("resolves the workspace's users into a principalId -> username map", async () => {
    const port = createFakeTrashPort({
      items: [item()],
      users: [user({ principalId: "principal-owner", username: "admin" }), user({ principalId: "principal-2", username: "jdoe" })],
    });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });

    await waitFor(() => expect(result.current.actorUsernames.get("principal-owner")).toBe("admin"));
    expect(result.current.actorUsernames.get("principal-2")).toBe("jdoe");
    expect(port.listUsersCalls).toBe(1);
  });

  it("degrades to an empty map, without touching `error`, when listUsers fails (an operator without user.manage/member.manage)", async () => {
    const port = createFakeTrashPort({ items: [item()] });
    let reject!: (reason: Error) => void;
    port.listUsers = vi.fn(() => new Promise<{ users: AdminIdentityUser[] }>((_, fail) => { reject = fail; }));
    const { result } = renderHook(() => ({ trash: useTrash({ port, locale: "en", ...trashHostDeps }), users: useFetchQuery({ key: KEYS.actorUsernames(), fetch: () => port.listUsers!() }) }), { wrapper });
    await waitFor(() => expect(result.current.trash.items).not.toBeNull());
    await waitFor(() => expect(port.listUsers).toHaveBeenCalledTimes(1));
    await act(async () => { reject(new Error("403 forbidden")); });
    await waitFor(() => expect(result.current.users.status).toBe("error"));
    expect(result.current.trash.actorUsernames.size).toBe(0);
    expect(result.current.trash.error).toBeNull();
  });

  it("stays an empty map, without calling listUsers, when the port carries no listUsers method at all", async () => {
    const port = {
      listCalls: [] as Array<{ cursor?: string }>,
      async listTrash(options: { cursor?: string }) {
        this.listCalls.push(options);
        return { items: [item()], nextCursor: null, retentionDays: 30 };
      },
      async restoreTrashItems() {
        return { restored: 0, results: [] };
      },
      async purgeTrashItems() {
        return { purged: 0, results: [] };
      },
    };

    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    expect(result.current.actorUsernames.size).toBe(0);
  });
});

/**
 * Refresh (2026-09-21, forms plan §C): a "rescan" button plus automatic freshness, because a delete
 * from ANY other screen, the assistant, or a second desktop instance has no single write path that
 * could invalidate this query for it. `staleTime: 0` is what makes the remount case GREEN; before it
 * the query's own `useFetchQuery` call carried no `staleTime`, so a remount inside the client's
 * shared 10s default (`@jini-ai/ui/fetch-query`'s `provider cache factory`) served the stale cached page instead
 * of refetching.
 */
describe("useTrash — Refresh (2026-09-21)", () => {
  it("a remount within 10s shows freshly changed rows, not the stale cache (staleTime: 0)", async () => {
    let rows: AdminTrashItemDto[] = [item({ id: "a" })];
    const listTrash = vi.fn(async () => ({ items: rows, nextCursor: null, retentionDays: 30 }));
    const port: TrashPort = {
      listTrash,
      async restoreTrashItems() {
        return { restored: 0, results: [] };
      },
      async purgeTrashItems() {
        return { purged: 0, results: [] };
      },
    };

    function TrashChild() {
      const trash = useTrash({ port, locale: "en", ...trashHostDeps });
      return <span data-testid="ids">{trash.items?.map((i) => i.id).join(",") ?? "loading"}</span>;
    }
    function Harness({ mounted }: { mounted: boolean }) {
      return mounted ? <TrashChild /> : <span data-testid="ids">unmounted</span>;
    }

    const { rerender } = render(
      <FetchQueryProvider>
        <Harness mounted />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.getByTestId("ids")).toHaveTextContent("a"));

    rerender(
      <FetchQueryProvider>
        <Harness mounted={false} />
      </FetchQueryProvider>
    );
    expect(screen.getByTestId("ids")).toHaveTextContent("unmounted");

    rows = [item({ id: "b" })];
    rerender(
      <FetchQueryProvider>
        <Harness mounted />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.getByTestId("ids")).toHaveTextContent("b"));
    expect(listTrash).toHaveBeenCalledTimes(2);
  });

  it("'refreshing' is true only while the refresh's own fetch is pending", async () => {
    let resolveSecond!: (v: AdminTrashPageDto) => void;
    let call = 0;
    const port: TrashPort = {
      listTrash: vi.fn(() => {
        call++;
        if (call === 1) return Promise.resolve({ items: [item()], nextCursor: null, retentionDays: 30 });
        return new Promise<AdminTrashPageDto>((resolve) => {
          resolveSecond = resolve;
        });
      }),
      async restoreTrashItems() {
        return { restored: 0, results: [] };
      },
      async purgeTrashItems() {
        return { purged: 0, results: [] };
      },
    };
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());
    expect(result.current.refreshing).toBe(false);

    act(() => {
      result.current.refresh();
    });
    await waitFor(() => expect(result.current.refreshing).toBe(true));

    await act(async () => {
      resolveSecond({ items: [item()], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.refreshing).toBe(false));
  });

  it("refresh() drops accumulated 'more' pages, and a Load more still in flight when it lands does not append", async () => {
    let firstPageResult: AdminTrashPageDto = { items: [item({ id: "p1" })], nextCursor: "c2", retentionDays: 30 };
    const cursorCalls: Array<{ resolve: (v: AdminTrashPageDto) => void }> = [];
    const port: TrashPort = {
      listTrash: vi.fn((options: { cursor?: string }) => {
        if (options.cursor) {
          return new Promise<AdminTrashPageDto>((resolve) => {
            cursorCalls.push({ resolve });
          });
        }
        return Promise.resolve(firstPageResult);
      }),
      async restoreTrashItems() {
        throw new Error("not used by this test");
      },
      async purgeTrashItems() {
        throw new Error("not used by this test");
      },
    };
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));

    act(() => {
      void result.current.loadMore();
    });
    await waitFor(() => expect(cursorCalls).toHaveLength(1));
    await act(async () => { cursorCalls[0].resolve({ items: [item({ id: "p2" })], nextCursor: "c3", retentionDays: 30 }); });
    await waitFor(() => expect(result.current.items?.map((i) => i.id)).toEqual(["p1", "p2"]));
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(cursorCalls).toHaveLength(2));

    firstPageResult = { items: [item({ id: "fresh" })], nextCursor: null, retentionDays: 30 };
    act(() => {
      result.current.refresh();
    });
    await waitFor(() => expect(result.current.items?.map((i) => i.id)).toEqual(["fresh"]));

    // The Load more from before the refresh finally resolves — it must not append onto the
    // refreshed page.
    await act(async () => {
      cursorCalls[1].resolve({ items: [item({ id: "stale-more" })], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });
    expect(result.current.items?.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("refresh() does not clear the current selection", async () => {
    const port = createFakeTrashPort({ items: [item({ id: "a" })] });
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.items).not.toBeNull());

    act(() => result.current.toggle("a"));
    expect(result.current.selected.has("a")).toBe(true);

    act(() => {
      result.current.refresh();
    });
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    // The row is still on screen after the refresh, so the reconcile-selection effect keeps it.
    expect(result.current.selected.has("a")).toBe(true);
  });
});

/**
 * Load more paging (2026-09-21): same family of bugs already fixed in forms'
 * `use-form-submissions.hooks.ts` (`45f58ea16`) and comments' `use-comment-queue.hooks.ts`
 * (`c51d43854`) — `loadMore` had no in-flight guard, and a refetched first page (this screen's own
 * `reloadAfterAction`, or a background `useContentRefreshSubscription` refresh) kept the stale
 * accumulated "more" pages instead of dropping them, so a `loadMore` still in flight when the
 * refetch landed could append its page on top of the fresh page 1.
 *
 * `createControlledPort`'s cursorless calls resolve with whatever `setFirstPage` last set
 * (defaulting to page 1 with `nextCursor: "c2"`); cursor calls never resolve on their own — each
 * pushes a `{ resolve, reject }` pair onto `cursorCalls` for a test to settle manually, same
 * deferred idiom as `use-comment-queue.unit.test.tsx`'s `createControlledQueuePort`.
 */
describe("useTrash — Load more paging (2026-09-21)", () => {
  interface ControlledPort {
    port: TrashPort;
    cursorCalls: Array<{ resolve: (v: AdminTrashPageDto) => void; reject: (e: Error) => void }>;
    setFirstPage: (items: AdminTrashItemDto[], nextCursor: string | null) => void;
  }

  function createControlledPort(): ControlledPort {
    let firstPageResult: AdminTrashPageDto = { items: [item()], nextCursor: "c2", retentionDays: 30 };
    const cursorCalls: ControlledPort["cursorCalls"] = [];
    const port: TrashPort = {
      listTrash: vi.fn((options: { cursor?: string }) => {
        if (options.cursor) {
          return new Promise<AdminTrashPageDto>((resolve, reject) => {
            cursorCalls.push({ resolve, reject });
          });
        }
        return Promise.resolve(firstPageResult);
      }),
      async restoreTrashItems() {
        throw new Error("not used by this test");
      },
      async purgeTrashItems() {
        throw new Error("not used by this test");
      },
    };
    return {
      port,
      cursorCalls,
      setFirstPage(items, nextCursor) {
        firstPageResult = { items, nextCursor, retentionDays: 30 };
      },
    };
  }

  it("reports a current page failure, releases the load lock, and permits retrying that cursor", async () => {
    const { port, cursorCalls } = createControlledPort();
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));
    act(() => { void result.current.loadMore(); });
    expect(result.current.loadingMore).toBe(true);
    await act(async () => { cursorCalls[0]!.reject(new Error("next page unavailable")); });
    expect(result.current.error).toBe("failed to load the Trash. next page unavailable. Try refreshing the Trash.");
    expect(result.current.items).toEqual([item()]);
    expect(result.current.nextCursor).toBe("c2");
    expect(result.current.loadingMore).toBe(false);
    act(() => { void result.current.loadMore(); });
    expect(cursorCalls).toHaveLength(2);
    await act(async () => { cursorCalls[1]!.resolve({ items: [item({ id: "next" })], nextCursor: null, retentionDays: 30 }); });
    expect(result.current.items).toEqual([item(), item({ id: "next" })]);
    expect(result.current.loadingMore).toBe(false);
    act(() => { void result.current.loadMore(); });
    expect(cursorCalls, "an exhausted cursor must not fetch another page").toHaveLength(2);
  });

  it("two loadMore calls in the same tick send one request and append the page once", async () => {
    const { port, cursorCalls } = createControlledPort();
    const { result } = renderHook(() => useTrash({ port, locale: "en", ...trashHostDeps }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));

    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });

    // 1 first-page call (on mount) + 1 loadMore call — the second same-tick call must be dropped
    // by the in-flight guard. Without the `loadingMoreRef` guard this is 3.
    expect(port.listTrash).toHaveBeenCalledTimes(2);
    expect(cursorCalls).toHaveLength(1);

    await act(async () => {
      cursorCalls[0].resolve({ items: [item({ id: "page2" })], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.items?.map((i) => i.id)).toEqual(["trash-1", "page2"]));
  });

  it("a reload drops a stale Load more page instead of appending it onto the fresh page 1", async () => {
    const { port, cursorCalls, setFirstPage } = createControlledPort();
    const { result } = renderHook(() => ({ trash: useTrash({ port, locale: "en", ...trashHostDeps }), invalidate: useInvalidate() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.trash.nextCursor).toBe("c2"));

    act(() => {
      void result.current.trash.loadMore();
    });
    await waitFor(() => expect(cursorCalls).toHaveLength(1));

    // The reload lands (e.g. `reloadAfterAction` after a restore/purge, or a background
    // content-refresh) while the loadMore above is still in flight.
    setFirstPage([item({ id: "fresh" })], null);
    act(() => result.current.invalidate({ key: KEYS.listRoot }));
    await waitFor(() => expect(result.current.trash.items?.map((i) => i.id)).toEqual(["fresh"]));

    // The stale loadMore finally resolves.
    await act(async () => {
      cursorCalls[0].resolve({ items: [item({ id: "stale" })], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });

    // Must contain only the fresh page — the stale page must not have appended.
    expect(result.current.trash.items?.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("a stale loadMore's failure after a reload is not surfaced as an error", async () => {
    const { port, cursorCalls, setFirstPage } = createControlledPort();
    const { result } = renderHook(() => ({ trash: useTrash({ port, locale: "en", ...trashHostDeps }), invalidate: useInvalidate() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.trash.nextCursor).toBe("c2"));

    act(() => {
      void result.current.trash.loadMore();
    });
    await waitFor(() => expect(cursorCalls).toHaveLength(1));

    setFirstPage([item({ id: "fresh" })], null);
    act(() => result.current.invalidate({ key: KEYS.listRoot }));
    await waitFor(() => expect(result.current.trash.items?.map((i) => i.id)).toEqual(["fresh"]));

    await act(async () => {
      cursorCalls[0].reject(new Error("stale network error"));
      await Promise.resolve();
    });

    expect(result.current.trash.error).toBeNull();
  });

  it("a stale loadMore settling after a reload does not release a newer call's in-flight lock", async () => {
    const { port, cursorCalls, setFirstPage } = createControlledPort();
    const { result } = renderHook(() => ({ trash: useTrash({ port, locale: "en", ...trashHostDeps }), invalidate: useInvalidate() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.trash.nextCursor).toBe("c2"));

    act(() => {
      void result.current.trash.loadMore(); // call 1, cursor c2
    });
    await waitFor(() => expect(cursorCalls).toHaveLength(1));

    // The reload lands, releasing call 1's lock and superseding its generation.
    setFirstPage([item({ id: "fresh" })], "c3");
    act(() => result.current.invalidate({ key: KEYS.listRoot }));
    await waitFor(() => expect(result.current.trash.items?.map((i) => i.id)).toEqual(["fresh"]));
    expect(result.current.trash.nextCursor).toBe("c3");
    expect(result.current.trash.loadingMore).toBe(false);

    act(() => {
      void result.current.trash.loadMore(); // call 2, cursor c3 — owns the lock now
    });
    await waitFor(() => expect(cursorCalls).toHaveLength(2));
    expect(result.current.trash.loadingMore).toBe(true);

    // Call 1's stale response finally arrives. It must not release call 2's lock.
    await act(async () => {
      cursorCalls[0].resolve({ items: [item({ id: "stale" })], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });
    expect(result.current.trash.loadingMore).toBe(true);

    // A third loadMore attempt must be blocked — the lock still belongs to call 2, still pending.
    act(() => {
      void result.current.trash.loadMore();
    });
    expect(cursorCalls).toHaveLength(2);

    await act(async () => {
      cursorCalls[1].resolve({ items: [item({ id: "page2" })], nextCursor: null, retentionDays: 30 });
      await Promise.resolve();
    });

    expect(result.current.trash.items?.map((i) => i.id)).toEqual(["fresh", "page2"]);
    expect(result.current.trash.loadingMore).toBe(false);
  });
});
