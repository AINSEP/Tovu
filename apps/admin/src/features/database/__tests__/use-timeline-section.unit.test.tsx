import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminLedgerRow } from "@jini-ai/admin/core";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { navigateToRecoveryWithDeepLink, useTimelineSection } from "@jini-ai/admin/screens/database/hooks/use-timeline-section.hooks";
import { TIMELINE_SECTION_HOST, createFakeTimelineSectionPort, useWiredTimelineSection } from "../hooks/timeline-section-dependencies.hooks";

/**
 * @file `useTimelineSection` (the Database screen's ledger browser) and its sibling plain function
 * `navigateToRecoveryWithDeepLink`. Follows the fetch-mocking harness `Comments.unit.test.tsx`/
 * `use-roles.unit.test.ts` established for this package (mock global `fetch`, not the `api`
 * module — asserting the actual query string is part of the point for a cursor-paginated GET). The
 * bodies below drive the WIRED hook (real `fetch`, same harness as always); the "injected port"
 * describe block at the bottom (2026-08-14, Orc-BASH pass) proves the pure hook is independently
 * testable against `createFakeTimelineSectionPort` with no `fetch` stub at all.
 *
 * `fetch-query` migration (2026-08-12): every `renderHook` now needs `wrapper: FetchQueryProvider`
 * — see `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s identical wrapper for the pilot
 * precedent.
 */

vi.mock("@jini-ai/admin/shell/lib/router", () => ({ navigate: vi.fn() }));

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ROW_WITH_RESTORE_POINT: AdminLedgerRow = {
  id: "row1",
  kind: "core.migration",
  createdAt: "2026-08-01T00:00:00.000Z",
  restorePointId: "rp1",
  outcome: "success",
};
const ROW_WITHOUT_RESTORE_POINT: AdminLedgerRow = { ...ROW_WITH_RESTORE_POINT, id: "row2", restorePointId: null };

describe("navigateToRecoveryWithDeepLink", () => {
  beforeEach(() => {
    vi.mocked(navigate).mockClear();
    sessionStorage.clear();
  });

  it("is a no-op — no sessionStorage write, no navigation — when the row carries no restorePointId", () => {
    navigateToRecoveryWithDeepLink({ row: ROW_WITHOUT_RESTORE_POINT, navigate });
    expect(sessionStorage.getItem("recovery-deep-link-envelope")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("stashes a v1 envelope carrying the row's own id/restorePointId/kind, and navigates to /recovery", () => {
    navigateToRecoveryWithDeepLink({ row: ROW_WITH_RESTORE_POINT, navigate });

    expect(navigate).toHaveBeenCalledWith({ routePath: "/recovery" });
    const raw = sessionStorage.getItem("recovery-deep-link-envelope");
    expect(raw).not.toBeNull();
    const envelope = JSON.parse(raw!);
    expect(envelope).toMatchObject({
      v: 1,
      correlationId: "database-timeline-row1",
      siteId: "workspace-local",
      ledgerEventId: "row1",
      restorePointId: "rp1",
      drift: "core.migration",
      intent: "view",
    });
    expect(typeof envelope.issuedAt).toBe("string");
    expect(() => new Date(envelope.issuedAt).toISOString()).not.toThrow();
  });
});

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useTimelineSection` now also calls `useAdminLocale()` (real `fetch`, not this hook's own
  // concern), which would otherwise consume one of this file's strictly-ordered
  // `mockResolvedValueOnce` slots and shift every later assertion by one call. Routed to a fixed
  // default-locale response outside `fetchMock`'s own call queue — same interceptor pattern
  // `Members.unit.test.tsx` uses.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return fetchMock(url, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("initial load", () => {
  it("starts with rows=null, then resolves to the raw items + nextCursor", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    expect(result.current.rows).toBeNull();

    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT]);
    expect(result.current.nextCursor).toBe("c2");
  });

  it("requests with no query string when every filter is blank", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [], nextCursor: null }));
    renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/database\/timeline$/);
  });

  it("sets the ApiError's own message using the Database-specific fallback", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toBe("failed to load the Database Timeline");
    expect(result.current.rows).toBeNull();
  });
});

describe("applyFilters", () => {
  it("prevents default, and reloads with kind/outcome/fromDate/toDate in the query string, REPLACING rows rather than appending", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: null }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());

    act(() => {
      result.current.setKind("core.migration");
      result.current.setOutcome("success");
      result.current.setFromDate("2026-01-01");
      result.current.setToDate("2026-12-31");
    });

    const preventDefault = vi.fn();
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: null }));
    await act(async () => {
      result.current.applyFilters({ preventDefault } as unknown as React.FormEvent);
      await Promise.resolve();
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls.at(-1)![0]);
    expect(url).toContain("kind=core.migration");
    expect(url).toContain("outcome=success");
    expect(url).toContain("fromDate=2026-01-01");
    expect(url).toContain("toDate=2026-12-31");
    // Replaced, not appended — a filter change is a reset, not a continuation of the old page.
    // `rows` derives from `firstPage.data` after the cache notification reaches React;
    // `waitFor` observes the rendered result rather than racing that update.
    await waitFor(() => expect(result.current.rows).toEqual([ROW_WITHOUT_RESTORE_POINT]));
  });
});

describe("loadMore", () => {
  it("discards an old page's rejection after filters change without showing its error", async () => {
    let rejectOld!: (error: Error) => void;
    const oldPage = new Promise<{ items: AdminLedgerRow[]; nextCursor: string | null }>((_resolve, reject) => { rejectOld = reject; });
    const filteredRow = { ...ROW_WITH_RESTORE_POINT, id: "filtered" };
    const port = {
      getDatabaseTimeline: async (_required: {}, { options: { kind, cursor } = {} }: { options?: { kind?: string; cursor?: string } } = {}) => {
        if (cursor === "c2") return oldPage;
        if (kind === "core.backup") return { items: [filteredRow], nextCursor: null };
        return { items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" };
      },
    };
    const { result } = renderHook(() => useTimelineSection({ port, host: TIMELINE_SECTION_HOST }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));
    act(() => { void result.current.loadMore(); });
    expect(result.current.loadingMore).toBe(true);

    act(() => result.current.setKind("core.backup"));
    act(() => result.current.applyFilters({ preventDefault: () => {} } as React.FormEvent));
    await waitFor(() => expect(result.current.rows).toEqual([filteredRow]));
    await act(async () => { rejectOld(new Error("old filter is unavailable")); });

    expect(result.current.error).toBeNull();
    expect(result.current.rows).toEqual([filteredRow]);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.loadingMore).toBe(false);
  });

  it("discards an old filter's page and releases its loading lock without unlocking a newer request", async () => {
    const getDatabaseTimeline = vi.fn().mockResolvedValueOnce({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" });
    const { result } = renderHook(() => useTimelineSection({ port: { getDatabaseTimeline }, host: TIMELINE_SECTION_HOST }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));

    let resolveOld!: (page: { items: AdminLedgerRow[]; nextCursor: string | null }) => void;
    getDatabaseTimeline.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    act(() => { void result.current.loadMore(); });
    expect(result.current.loadingMore).toBe(true);

    const filteredRow = { ...ROW_WITH_RESTORE_POINT, id: "filtered" };
    getDatabaseTimeline.mockResolvedValueOnce({ items: [filteredRow], nextCursor: "filtered-c2" });
    act(() => { result.current.setKind("core.backup"); });
    act(() => { result.current.applyFilters({ preventDefault: vi.fn() } as unknown as React.FormEvent); });
    await waitFor(() => expect(result.current.rows).toEqual([filteredRow]));
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.nextCursor).toBe("filtered-c2");

    let resolveNew!: typeof resolveOld;
    getDatabaseTimeline.mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve; }));
    act(() => { void result.current.loadMore(); });
    await act(async () => { resolveOld({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: "stale-c3" }); });
    expect(result.current.rows).toEqual([filteredRow]);
    expect(result.current.nextCursor).toBe("filtered-c2");
    expect(result.current.loadingMore).toBe(true);

    await act(async () => { resolveNew({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: null }); });
    expect(getDatabaseTimeline.mock.calls.at(-1)?.[1]).toMatchObject({ options: { kind: "core.backup", cursor: "filtered-c2" } });
    expect(result.current.rows).toEqual([filteredRow, ROW_WITHOUT_RESTORE_POINT]);
    expect(result.current.loadingMore).toBe(false);
  });

  it("sends only one page request for two same-tick loadMore calls", async () => {
    const getDatabaseTimeline = vi.fn().mockResolvedValueOnce({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" });
    const { result } = renderHook(() => useTimelineSection({ port: { getDatabaseTimeline }, host: TIMELINE_SECTION_HOST }), { wrapper });
    await waitFor(() => expect(result.current.nextCursor).toBe("c2"));

    let resolvePage!: (page: { items: AdminLedgerRow[]; nextCursor: string | null }) => void;
    const pendingPage = new Promise<{ items: AdminLedgerRow[]; nextCursor: string | null }>((resolve) => { resolvePage = resolve; });
    getDatabaseTimeline.mockReturnValue(pendingPage);
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    await act(async () => { resolvePage({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: null }); });
    expect(getDatabaseTimeline).toHaveBeenCalledTimes(2); // initial page + one continuation
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT, ROW_WITHOUT_RESTORE_POINT]);
    expect(result.current.loadingMore).toBe(false);
  });

  it("sends the current nextCursor and APPENDS the new page to existing rows", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());

    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: null }));
    await act(async () => {
      result.current.loadMore();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("cursor=c2");
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT, ROW_WITHOUT_RESTORE_POINT]);
    expect(result.current.nextCursor).toBeNull();
  });

  it("sets loadingMore true immediately, and false again once the page settles (success or failure)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());

    let resolveNext: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (resolveNext = resolve)));
    // Block body, not `act(() => result.current.loadMore())`: `loadMore` is `async`, so an
    // expression-bodied arrow here returns loadMore's own Promise, which flips `act()` into async
    // mode and defers its flush — the very next synchronous read below would then race it (and the
    // dangling, never-awaited flush leaks into whichever test runs next in this file). A block body
    // makes the callback return `undefined`, keeping `act()` synchronous, matching the established
    // `act(() => { promise = result.current.X(); })` shape this suite uses elsewhere.
    act(() => {
      void result.current.loadMore();
    });
    expect(result.current.loadingMore).toBe(true);

    await act(async () => {
      resolveNext?.(jsonResponse({ items: [], nextCursor: null }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.loadingMore).toBe(false);
  });

  it("makes no request and preserves rows when loadMore is called with nextCursor already null", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: null }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(result.current.nextCursor).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [], nextCursor: null }));
    await act(async () => {
      await result.current.loadMore();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT]);
    expect(result.current.nextCursor).toBeNull();
    expect(String(fetchMock.mock.calls.at(-1)![0])).not.toContain("cursor=");
  });

  it("on failure, sets error and still clears loadingMore, but does NOT touch existing rows", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" }));
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "boom" }, 500));
    await act(async () => {
      result.current.loadMore();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.loadingMore).toBe(false);
    expect(result.current.error).toBe("boom");
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT]);

    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [ROW_WITHOUT_RESTORE_POINT], nextCursor: null }));
    await act(async () => {
      result.current.loadMore();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("cursor=c2");
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT, ROW_WITHOUT_RESTORE_POINT]);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.error).toBeNull();
  });
});

describe("t/locale (2026-08-11, standing i18n rule)", () => {
  /** `Database.tsx` no longer imports `useAdminLocale`/`database-i18n` for this section — `t`/
   *  `locale` must reflect this hook's OWN already-resolved locale (the same one it already used
   *  for its own error strings), not a hardcoded English pass-through. */
  it("t/locale reflect the locale settings fetch's resolved value, not the DEFAULT_LOCALE this hook starts with", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    // Cast rather than calling `fetchMock` directly — this vitest version's `Mock` type is not
    // itself callable without narrowing (a pre-existing tsc gap this whole file's `beforeEach`
    // already carries; scoped locally here rather than touching that shared declaration).
    const network = fetchMock as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
        return Promise.resolve(jsonResponse({ data: [{ key: "locale", value: "es" }] }));
      }
      return network(url, init);
    });

    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });

    await waitFor(() => expect(result.current.locale).toBe("es"));
    expect(result.current.t("Loading timeline…")).toBe("Cargando cronología…");
  });
});

describe("injected port (2026-08-14, Orc-BASH pass)", () => {
  /** Drives the pure hook directly against `createFakeTimelineSectionPort` — `fetchMock` (the
   *  real network `useWiredTimelineSection` above goes through) is asserted NEVER called for the
   *  timeline read itself; only this file's own `beforeEach` locale-settings shim still uses real
   *  `fetch`, since `useAdminLocale()` is a separate, un-injected concern from this port. */
  it("loads rows from the fake port with no real fetch call for the timeline itself", async () => {
    const port = createFakeTimelineSectionPort({ items: [ROW_WITH_RESTORE_POINT], nextCursor: "c2" });
    const { result } = renderHook(() => useTimelineSection({ port, host: TIMELINE_SECTION_HOST }), { wrapper });

    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(result.current.rows).toEqual([ROW_WITH_RESTORE_POINT]);
    expect(result.current.nextCursor).toBe("c2");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the applied filters through to the port's own call log", async () => {
    const port = createFakeTimelineSectionPort({ items: [] });
    const { result } = renderHook(() => useTimelineSection({ port, host: TIMELINE_SECTION_HOST }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());

    act(() => {
      result.current.setKind("core.migration");
    });
    await act(async () => {
      result.current.applyFilters({ preventDefault: () => {} } as unknown as React.FormEvent);
      await Promise.resolve();
    });

    await waitFor(() => expect(port.calls.at(-1)).toMatchObject({ kind: "core.migration" }));
  });

  it("surfaces a load failure from the fake port's rejected getDatabaseTimeline", async () => {
    const port = createFakeTimelineSectionPort({ getDatabaseTimelineError: new Error("boom from fake") });
    const { result } = renderHook(() => useTimelineSection({ port, host: TIMELINE_SECTION_HOST }), { wrapper });
    await waitFor(() => expect(result.current.error).toBe("failed to load the Database Timeline"));
    expect(result.current.rows).toBeNull();
  });
});
