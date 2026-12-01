import { useWiredMedia } from "@/features/media/hooks/use-media.hooks";
import { useMediaTabs } from "@jini-ai/admin/screens/media/hooks/use-media-tabs.hooks";
import { useWiredMediaPreview } from "@/features/media/hooks/use-media-preview.hooks";
import { useWiredEditMediaPanel } from "@/features/media/hooks/use-edit-media-panel.hooks";
import { useEditMediaModal } from "@jini-ai/admin/screens/media/hooks/use-edit-media-modal.hooks";
import { useAdminKitValues } from "@jini-ai/admin/react/kit";
import { useMediaCardMetadata } from "@jini-ai/admin/screens/media/hooks/use-media-card-metadata.hooks";
import { useMediaCardDetails } from "@jini-ai/admin/screens/media/hooks/use-media-card-details.hooks";
import { useMediaGridSize } from "@jini-ai/admin/screens/media/hooks/use-media-grid-size.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useMediaItemLink } from "@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks";
import { act, render, renderHook, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useWiredRedirects } from "./redirects-harness";
import { reactModuleUi } from "@jini-ai/admin/core/react";
import { FormsControllerContext } from "@jini-ai/admin/forms/react";
import { RedirectsControllerContext } from "@jini-ai/admin/redirects/react";
import { Media } from "@jini-ai/admin/screens/media/Media";
import { MEDIA_PROPS } from "@/media-panel";
import type { AdminFormDefinition } from "@jini-ai/admin/screens/forms/api/forms-api.types";
import { useWiredMediaProviderCatalog } from "@/features/media/hooks/media-dependencies.hooks";

const requiredMediaHooks = {
  ...MEDIA_PROPS.hooks,
  useMediaHook: useWiredMedia,
  useMediaTabsHook: useMediaTabs,
  useMediaPreviewHook: useWiredMediaPreview,
  useEditMediaPanelHook: useWiredEditMediaPanel,
  useEditMediaModalHook: useEditMediaModal,
  useAdminKitValuesHook: useAdminKitValues,
  useMediaCardMetadataHook: useMediaCardMetadata,
  useMediaCardDetailsHook: useMediaCardDetails,
  useMediaGridSizeHook: useMediaGridSize,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useMediaItemLinkHook: useMediaItemLink, useMediaProviderCatalogHook: useWiredMediaProviderCatalog,
};

/**
 * @file Measurement instrument — TM-TOVU-2026-08-12-A follow-up ("did `@jini-ai/ui/fetch-query` actually
 * reduce request volume, or just move it?"). Pins the measured request methods, endpoints and
 * multiplicities, so it fails on any deliberate change to invalidation topology; that's the point,
 * it's the before/after instrument for any Phase 2 change. Run with:
 * `cd apps/admin && npx vitest run src/__measurements__/request-volume.measurement.test.tsx --reporter=verbose`
 * — the `MEASURE\t...` lines in stdout are the actual data.
 *
 * Mounts each screen's REAL wired hook/component (real `api.ts` -> global `fetch`, no DI fake port)
 * so nothing bypasses the actual request seam, stubs `fetch` to record every call, and logs a table
 * row per action. Reuses the `vi.stubGlobal("fetch", ...)` + locale-bootstrap-interceptor convention
 * already established across this package's own test suite (Comments/roles/users/database/etc.).
 *
 * The "remount / re-navigation" block at the end is the one case where sharing a SINGLE
 * `FetchQueryProvider`/`FetchQueryCache` across both "visits" is load-bearing, not incidental — two
 * independent `render`/`renderHook` calls each mint their OWN client (`FetchQueryProvider`'s
 * `provider-local useMemo` runs fresh per mount), which would silently manufacture a guaranteed
 * cache miss and make "visit 2 also fetched" a foregone, meaningless conclusion. Those tests keep
 * `<FetchQueryProvider>` itself in a fixed position across `rerender()` calls (same component
 * instance, same memoized client) and only mount/unmount the SCREEN inside it — matching production,
 * where `main.tsx` mounts one `FetchQueryProvider` for the app's lifetime and the router mounts/
 * unmounts individual screens inside it.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type Call = { method: string; url: string };

/** Records every call NOT matched by an explicit route. Unmatched, non-locale calls fall through to
 *  a generic 200 with every plausible list-key present as `[]` (and a couple of common singular
 *  wrappers), so a screen this test isn't focused on can still mount without crashing — but the call
 *  is still counted and logged, which is exactly the "did something unexpected fire" signal this
 *  measurement wants. */
function createRecorder(routes: Array<{ match: string; method?: string; respond: () => Response }> = []) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/settings/effective") && url.includes("namespace=core.language")) {
      return jsonResponse({ data: [] }); // useAdminLocale() bootstrap — not part of the measured action
    }
    calls.push({ method, url });
    const route = routes.find((r) => url.includes(r.match) && (!r.method || r.method === method));
    if (route) return route.respond();
    return jsonResponse({
      data: [], items: [], roles: [], policies: [], users: [], subscriptions: [], media: [], deliveries: [],
    });
  });
  return { fn, calls };
}

// The Jini forms/redirects hooks run outside their module Provider here, so the wrapper supplies
// their injected controller hook the way the host's module Provider does (Jini J4).
function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <FetchQueryProvider>
      <FormsControllerContext.Provider value={reactModuleUi.useController}>
        <RedirectsControllerContext.Provider value={reactModuleUi.useController}>{children}</RedirectsControllerContext.Provider>
      </FormsControllerContext.Provider>
    </FetchQueryProvider>
  );
}

function logRow(feature: string, action: string, calls: Call[]) {
  const urls = calls.map((c) => `${c.method} ${c.url.replace(/^https?:\/\/[^/]+/, "")}`);
  // eslint-disable-next-line no-console
  console.log(`MEASURE\t${feature}\t${action}\t${calls.length}\t${JSON.stringify(urls)}`);
}

const ADMIN = "/api/admin/v1";
const WORKSPACE = `${ADMIN}/workspaces/workspace-local`;

/** Compare the complete multiset, including duplicates and unexpected requests. The recorder's
 * responses resolve immediately; drain their processing and React notifications before the final
 * count so a mutation's background invalidation is included. */
async function expectRequests(calls: Call[], expected: string[]) {
  const recorded = () => calls.map(({ method, url }) => `${method} ${url.replace(/^https?:\/\/[^/]+/, "")}`).sort();
  await waitFor(() => expect(recorded()).toEqual([...expected].sort()));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(recorded()).toEqual([...expected].sort());
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// redirects
// ---------------------------------------------------------------------------
describe("redirects", () => {
  /**
   * Historical diagnosis below: the redirects hook is now imported eagerly above so cold transform
   * cost is paid before the test starts, preserving the existing 15s bound and every assertion.
   * Explicit 15s timeout (2026-08-15 flaky-test investigation, `2026-08-15-coverage-and-tests-
   * worklist.md`): this is the FIRST test in the file, so its `await import(...)` below uniquely
   * pays for cold-transforming the whole `Jini redirects/react/hooks/use-redirects.hooks.ts` dependency graph AND every shared
   * dependency this file's later tests then reuse already-warm (jsdom env, `@testing-library/
   * react`, `lib/fetch-query`, etc.) — every later `it()` in this file imports a NEW feature's own
   * hooks but finishes in 30-400ms because the expensive shared infra is already transformed.
   * Instrumented timing on 4 successful runs: `import()` alone = 2.5s-3.8s of a ~2.6s-3.9s total;
   * `renderHook` ~26ms, `waitFor` ~53ms — the mocked fetch/render/assert path itself is not slow.
   * Measured 4 timeouts in 18 sequential whole-file runs (~22%) against the vitest.config.ts
   * default 5000ms `testTimeout`, entirely from this transform cost eating the budget before the
   * hook under test even starts — confirmed by the exact failure text ("Test timed out in 5000ms"
   * at the `it(...)` line itself, not a `waitFor`-specific message).
   *
   * Correction to an earlier version of this note: it claimed these numbers came from a "quiet"
   * machine with no other heavy vitest process running, based on point-in-time `ps` spot checks.
   * That inference was wrong — another agent was concurrently editing/testing a DIFFERENT feature
   * in this same working tree during part of this investigation (confirmed via file mtimes, not
   * just `ps`, since a live grep can miss a bursty test run). Re-measured with load average logged
   * per run (`uptime`, 8-core machine): at load ~10-11, this test took 3.2s-3.3s; at load ~14, it
   * took 7.7s-8.8s — both comfortably inside the 15s ceiling below, both would have FAILED against
   * the old 5000ms default. So contention is real and measurably widens this test's already-tight
   * margin; it does not replace the underlying mechanism (the cold `import()` transform cost is
   * what's being contended FOR). 15s gives ~1.7x headroom over the worst measured total (8.8s at
   * load ~14) while still catching a genuine hang.
   */
  it("initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/redirects", respond: () => jsonResponse({ data: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { result } = renderHook(() => useWiredRedirects(), { wrapper });
    await waitFor(() => expect(result.current.redirects).not.toBeUndefined());
    await expectRequests(calls, [`GET ${WORKSPACE}/redirects`]);
    logRow("redirects", "initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  }, 15000);

  it("create redirect (save)", async () => {
    let listCallCount = 0;
    const { fn, calls } = createRecorder([
      {
        match: "/redirects",
        respond: () => {
          listCallCount += 1;
          return jsonResponse({ data: [] });
        },
      },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRedirects } = await import("./redirects-harness");
    const { result } = renderHook(() => useWiredRedirects(), { wrapper });
    await waitFor(() => expect(result.current.redirects).not.toBeUndefined());
    calls.length = 0;

    const form = new FormData();
    form.set("matchType", "exact");
    form.set("fromPattern", "/old");
    form.set("toTarget", "/new");
    form.set("statusCode", "301");
    await act(async () => {
      await result.current.createRedirect(form);
    });
    await waitFor(() => expect(result.current.saving).toBe(false));
    await expectRequests(calls, [`POST ${WORKSPACE}/redirects`, `GET ${WORKSPACE}/redirects`]);
    logRow("redirects", "create (save)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("delete (tombstone)", async () => {
    const RULE = { id: "r1", workspaceId: "w1", matchType: "exact", fromPattern: "/old", toTarget: "/new", statusCode: 301, status: "active", override: false, priority: 0, source: "manual", sourceEntryId: null, fromPathAtCapture: null, toPathAtCapture: null, createdByPrincipal: "p1", createdByPluginId: null, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 };
    const { fn, calls } = createRecorder([
      { match: "/redirects/r1", method: "DELETE", respond: () => jsonResponse({ data: RULE }) },
      { match: "/redirects", respond: () => jsonResponse({ data: [RULE] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRedirects } = await import("./redirects-harness");
    const { result } = renderHook(() => useWiredRedirects(), { wrapper });
    await waitFor(() => expect(result.current.redirects).not.toBeUndefined());
    calls.length = 0;

    act(() => result.current.setPendingDelete(RULE as never));
    await act(async () => {
      await result.current.confirmDelete();
    });
    await waitFor(() => expect(result.current.pendingDelete).toBeNull());
    await expectRequests(calls, [`DELETE ${WORKSPACE}/redirects/r1`, `GET ${WORKSPACE}/redirects`]);
    logRow("redirects", "delete", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("PREFIX-FAN-OUT PROBE: does creating a redirect refetch an already-loaded hit-count cell for a DIFFERENT row?", async () => {
    const RULE_A = { id: "rA", workspaceId: "w1", matchType: "exact", fromPattern: "/a", toTarget: "/a2", statusCode: 301, status: "active", override: false, priority: 0, source: "manual", sourceEntryId: null, fromPathAtCapture: null, toPathAtCapture: null, createdByPrincipal: "p1", createdByPluginId: null, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 };
    const { fn, calls } = createRecorder([
      { match: "/redirects/rA/hits", respond: () => jsonResponse({ data: { hitCount: 5 } }) },
      { match: "/redirects", method: "POST", respond: () => jsonResponse({ data: RULE_A }) },
      { match: "/redirects", respond: () => jsonResponse({ data: [RULE_A] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRedirects } = await import("./redirects-harness");
    const { useWiredHitCountCell } = await import("./redirects-harness");
    // Both hooks MUST share one QueryClient to measure real cross-query fan-out — two independent
    // `renderHook(..., { wrapper })` calls each mint their OWN `FetchQueryProvider`/client (`useMemo
    // (provider cache factory, [])` runs fresh per mount), so an invalidation on one can never reach the
    // other. A real screen (Jini redirects/react/pages/RedirectsPage.tsx + its HitCountCell children) shares exactly one client via
    // `main.tsx`'s single top-level `FetchQueryProvider` — mount both hooks under one `renderHook`
    // call to match that.
    const combined = renderHook(
      () => ({
        list: useWiredRedirects(),
        hitCell: useWiredHitCountCell({ redirectId: "rA", t: (k: string) => k }),
      }),
      { wrapper }
    );
    await waitFor(() => expect(combined.result.current.list.redirects).not.toBeUndefined());
    act(() => combined.result.current.hitCell.request());
    await waitFor(() => expect(combined.result.current.hitCell.data).not.toBeUndefined());
    calls.length = 0;

    const form = new FormData();
    form.set("matchType", "exact");
    form.set("fromPattern", "/new");
    form.set("toTarget", "/new2");
    form.set("statusCode", "301");
    await act(async () => {
      await combined.result.current.list.createRedirect(form);
    });
    await waitFor(() => expect(combined.result.current.list.saving).toBe(false));
    // KEYS.list is currently a prefix of KEYS.hits: exactly one loaded hit cell refetches.
    // This measures the existing topology, without assuming that fan-out is a product defect.
    await expectRequests(calls, [
      `POST ${WORKSPACE}/redirects`, `GET ${WORKSPACE}/redirects`, `GET ${WORKSPACE}/redirects/rA/hits`,
    ]);

    logRow("redirects", "PREFIX PROBE: create -> did /hits/rA refetch?", calls);
    const hitsRefetched = calls.some((c) => c.url.includes("/hits"));
    // eslint-disable-next-line no-console
    console.log(`MEASURE\tredirects\tPREFIX PROBE hits refetched=${hitsRefetched}`);
    expect(hitsRefetched).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// taxonomy
// ---------------------------------------------------------------------------
describe("taxonomy", () => {
  it("initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/taxonomy", respond: () => jsonResponse({ items: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredTaxonomy } = await import("../features/taxonomy/taxonomy-wired.hooks");
    const { result } = renderHook(() => useWiredTaxonomy(), { wrapper });
    await waitFor(() => expect(result.current.taxonomies).not.toBeNull());
    await expectRequests(calls, [`GET ${ADMIN}/taxonomy`]);
    logRow("taxonomy", "initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// collections
// ---------------------------------------------------------------------------
describe("collections", () => {
  it("content-types list initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/content-types", respond: () => jsonResponse({ items: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredCollections } = await import("../features/collections/hooks/use-collections.hooks");
    const { result } = renderHook(() => useWiredCollections(), { wrapper });
    await waitFor(() => expect(result.current.types).not.toBeNull());
    await expectRequests(calls, [`GET ${ADMIN}/content-types`]);
    logRow("collections", "content-types list initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("entry editor: open existing entry (detail panel)", async () => {
    const CONTENT_TYPE = { workspaceId: "w1", key: "recipe", label: "Recipe", fields: [], status: "active", version: 1 };
    const ENTRY = {
      id: "e1", workspaceId: "w1", type: "recipe", slug: "r", status: "draft", title: "T",
      bodyJson: null, fieldsJson: {}, publishedAt: null, createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z", version: 1,
    };
    const { fn, calls } = createRecorder([
      { match: "/content-types", respond: () => jsonResponse({ items: [CONTENT_TYPE] }) },
      { match: "/entries", respond: () => jsonResponse({ items: [ENTRY] }) },
      { match: "/taxonomy", respond: () => jsonResponse({ items: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredCollectionEntryEditor } = await import("../features/collections/hooks/use-collection-entry-editor.hooks");
    const { result } = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await expectRequests(calls, [`GET ${ADMIN}/content-types`, `GET ${ADMIN}/entries?type=recipe`]);
    logRow("collections", "entry editor open (detail panel)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("entry editor: save an existing entry — historical '3 extra requests' regression check", async () => {
    const CONTENT_TYPE = { workspaceId: "w1", key: "recipe", label: "Recipe", fields: [], status: "active", version: 1 };
    const ENTRY = {
      id: "e1", workspaceId: "w1", type: "recipe", slug: "r", status: "draft", title: "T",
      bodyJson: null, fieldsJson: {}, publishedAt: null, createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z", version: 1,
    };
    const { fn, calls } = createRecorder([
      { match: "/content-types", respond: () => jsonResponse({ items: [CONTENT_TYPE] }) },
      { match: "/entries/e1", method: "PUT", respond: () => jsonResponse({ entry: { ...ENTRY, version: 2 } }) },
      { match: "/entries", respond: () => jsonResponse({ items: [ENTRY] }) },
      { match: "/taxonomy", respond: () => jsonResponse({ items: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredCollectionEntryEditor } = await import("../features/collections/hooks/use-collection-entry-editor.hooks");
    const { result } = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    calls.length = 0;

    await act(async () => {
      await result.current.save();
    });
    expect(result.current.entry?.version).toBe(2);
    await expectRequests(calls, [`PUT ${ADMIN}/entries/e1`]);
    logRow("collections", "entry editor save (this hook in isolation)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// roles
// ---------------------------------------------------------------------------
describe("roles", () => {
  it("initial load", async () => {
    const { fn, calls } = createRecorder([
      { match: "/roles", respond: () => jsonResponse({ roles: [] }) },
      { match: "/policies", respond: () => jsonResponse({ policies: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRoles } = await import("../features/roles/hooks/use-wired-roles.hooks");
    const { result } = renderHook(() => useWiredRoles(), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());
    await expectRequests(calls, [`GET ${WORKSPACE}/roles`, `GET ${WORKSPACE}/policies`]);
    logRow("roles", "initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("create role (save)", async () => {
    const { fn, calls } = createRecorder([
      { match: "/roles", respond: () => jsonResponse({ roles: [] }) },
      { match: "/policies", respond: () => jsonResponse({ policies: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRoles } = await import("../features/roles/hooks/use-wired-roles.hooks");
    const { result } = renderHook(() => useWiredRoles(), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());
    calls.length = 0;

    act(() => result.current.setRoleName("Editor"));
    await act(async () => {
      await result.current.onCreateRole({ preventDefault: () => {} } as unknown as React.FormEvent);
    });
    await expectRequests(calls, [`POST ${WORKSPACE}/roles`, `GET ${WORKSPACE}/roles`, `GET ${WORKSPACE}/policies`]);
    logRow("roles", "create role (save)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("delete role", async () => {
    const ROLE = { id: "r1", workspaceId: "w1", name: "Editor", isBuiltin: false };
    const { fn, calls } = createRecorder([
      { match: "/roles/r1", method: "DELETE", respond: () => jsonResponse({}) },
      { match: "/roles", respond: () => jsonResponse({ roles: [ROLE] }) },
      { match: "/policies", respond: () => jsonResponse({ policies: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredRoles } = await import("../features/roles/hooks/use-wired-roles.hooks");
    const { result } = renderHook(() => useWiredRoles(), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());
    calls.length = 0;

    act(() => result.current.setPendingRoleDelete(ROLE as never));
    await act(async () => {
      await result.current.onDeleteRole();
    });
    await expectRequests(calls, [`DELETE ${WORKSPACE}/roles/r1`, `GET ${WORKSPACE}/roles`, `GET ${WORKSPACE}/policies`]);
    logRow("roles", "delete role", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// users
// ---------------------------------------------------------------------------
describe("users", () => {
  it("initial load", async () => {
    const { fn, calls } = createRecorder([
      { match: "/users", respond: () => jsonResponse({ users: [] }) },
      { match: "/roles", respond: () => jsonResponse({ roles: [] }) },
      { match: "/policies", respond: () => jsonResponse({ policies: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredUsers } = await import("../features/users/hooks/use-wired-users.hooks");
    const { result } = renderHook(() => useWiredUsers(), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());
    await expectRequests(calls, [`GET ${WORKSPACE}/users`, `GET ${WORKSPACE}/roles`, `GET ${WORKSPACE}/policies`, `GET ${ADMIN}/auth/me`]);
    logRow("users", "initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// forms
// ---------------------------------------------------------------------------
describe("forms", () => {
  it("editor navigation forwards both tab paths to the real router", async () => {
    const FORM: AdminFormDefinition = { id: "f1", workspaceId: "w1", name: "Contact", slug: "contact", status: "active", fields: [], notify: { enabled: false, recipients: [] }, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z" };
    const { fn } = createRecorder([
      { match: "/forms/_providers", respond: () => jsonResponse({ data: [] }) },
      { match: "/forms/f1", respond: () => jsonResponse({ data: FORM }) },
    ]);
    vi.stubGlobal("fetch", fn);
    window.history.replaceState(null, "", "/admin/forms/f1");
    try {
      const { useWiredFormEditor } = await import("./forms-harness");
      const { result } = renderHook(() => useWiredFormEditor({ formId: "f1", tab: "fields" }), { wrapper });
      await waitFor(() => expect(result.current.form).toEqual(FORM));
      act(() => result.current.onTabChange("submissions"));
      expect(window.location.pathname).toBe("/admin/forms/f1/submissions");
      act(() => result.current.onTabChange("fields"));
      expect(window.location.pathname).toBe("/admin/forms/f1");
      expect(result.current.form).toEqual(FORM);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("list initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/forms", respond: () => jsonResponse({ data: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredFormsList } = await import("./forms-harness");
    const { result } = renderHook(() => useWiredFormsList(), { wrapper });
    await waitFor(() => expect(result.current.forms).not.toBeNull());
    await expectRequests(calls, [`GET ${WORKSPACE}/forms`]);
    logRow("forms", "list initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("editor: open existing form (detail panel)", async () => {
    const FORM: AdminFormDefinition = { id: "f1", workspaceId: "w1", name: "Contact", slug: "contact", status: "active", fields: [], notify: { enabled: false, recipients: [] }, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z" };
    const { fn, calls } = createRecorder([{ match: "/forms/f1", respond: () => jsonResponse({ data: FORM }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredFormEditor } = await import("./forms-harness");
    const { result } = renderHook(() => useWiredFormEditor({ formId: "f1", tab: "fields" }), { wrapper });
    await waitFor(() => expect(result.current.form).not.toBeNull());
    // The editor discovers provider choices as well as loading the saved form.
    await expectRequests(calls, [`GET ${WORKSPACE}/forms/_providers`, `GET ${WORKSPACE}/forms/f1`]);
    logRow("forms", "editor open (detail panel)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("editor: save an existing form — checks for the same KEYS.form-vs-KEYS.list shape collections had", async () => {
    const FORM: AdminFormDefinition = { id: "f1", workspaceId: "w1", name: "Contact", slug: "contact", status: "active", fields: [], notify: { enabled: false, recipients: [] }, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z" };
    const { fn, calls } = createRecorder([
      { match: "/forms/f1", method: "PUT", respond: () => jsonResponse({ data: { ...FORM, name: "Contact Us", updatedAt: "2026-08-02T00:00:00.000Z" } }) },
      { match: "/forms/f1", respond: () => jsonResponse({ data: FORM }) },
      { match: "/forms", method: "GET", respond: () => jsonResponse({ data: [FORM] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredFormEditor } = await import("./forms-harness");
    const { useWiredFormsList } = await import("./forms-harness");
    const { result } = renderHook(() => ({
      ...useWiredFormEditor({ formId: "f1", tab: "fields" }),
      list: useWiredFormsList(),
    }), { wrapper });
    await waitFor(() => {
      expect(result.current.form).not.toBeNull();
      expect(result.current.list.forms).not.toBeNull();
    });
    calls.length = 0;

    act(() => result.current.setName("Contact Us"));
    await act(async () => {
      await result.current.handleSave();
    });
    await waitFor(() => expect(result.current.saving).toBe(false));
    expect(result.current.form).toEqual({ ...FORM, name: "Contact Us", updatedAt: "2026-08-02T00:00:00.000Z" });
    await expectRequests(calls, [`PUT ${WORKSPACE}/forms/f1`, `GET ${WORKSPACE}/forms`]);
    logRow("forms", "editor save (list mounted alongside)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// media (full screen — list + detail panel share one mount, matching production)
// ---------------------------------------------------------------------------
describe("media", () => {
  const ITEM = {
    id: "m1", workspaceId: "w1", title: "Old title", alt: "old alt", caption: "", credit: "",
    sha256: "sha1", status: "active", createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z", version: 1, width: null, height: null, cssClass: null,
  };

  // Since P10-M4.T the screen reads one grid page (not the whole list), and since P10-C2.T it reads
  // the host's provider catalog once per mount for the External Providers count. Both answer in
  // their real wire shapes so the screen settles the way it does against the server.
  const GRID_PAGE = { media: [ITEM], nextCursor: null, counts: { all: 1, images: 0, videos: 0, trash: 0 }, hasUntypedActive: true };
  const GRID = `GET ${WORKSPACE}/media/grid?tab=all&orderBy=created&limit=50`;
  const CATALOG = { match: "/media/providers/catalog", respond: () => jsonResponse({ providers: [] }) };

  it("initial load", async () => {
    const { fn, calls } = createRecorder([CATALOG, { match: "/media/grid", respond: () => jsonResponse(GRID_PAGE) }]);
    vi.stubGlobal("fetch", fn);
    render(
      <FetchQueryProvider>
        <Media {...MEDIA_PROPS} hooks={requiredMediaHooks} />
      </FetchQueryProvider>
    );
    await screen.findByText("Old title");
    await expectRequests(calls, [GRID, `GET ${WORKSPACE}/media/providers/catalog`]);
    logRow("media", "initial load (full screen)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("edit metadata save, list mounted alongside (production shape)", async () => {
    const { fn, calls } = createRecorder([
      { match: `/media/${ITEM.id}`, method: "PATCH", respond: () => jsonResponse({ media: { ...ITEM, title: "New title" } }) },
      CATALOG,
      { match: "/media/grid", respond: () => jsonResponse(GRID_PAGE) },
    ]);
    vi.stubGlobal("fetch", fn);
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <FetchQueryProvider>
        <Media {...MEDIA_PROPS} hooks={requiredMediaHooks} />
      </FetchQueryProvider>
    );
    await screen.findByText("Old title");
    calls.length = 0;

    await user.click(screen.getByRole("button", { name: /actions for "old title"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    const titleInput = await screen.findByLabelText("Title");
    await user.clear(titleInput);
    await user.type(titleInput, "New title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    await waitFor(() => expect(screen.queryByLabelText("Title")).not.toBeInTheDocument());

    await expectRequests(calls, [`PATCH ${WORKSPACE}/media/m1`, GRID]);
    logRow("media", "edit metadata save (list mounted alongside, production shape)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// integrations
// ---------------------------------------------------------------------------
describe("integrations", () => {
  it("initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/subscriptions", respond: () => jsonResponse({ subscriptions: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredIntegrations } = await import("../features/integrations/hooks/integrations-dependencies.hooks");
    const { result } = renderHook(() => useWiredIntegrations(), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).not.toBeNull());
    await expectRequests(calls, [`GET ${WORKSPACE}/integrations/subscriptions`]);
    logRow("integrations", "initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("create subscription (save)", async () => {
    const { fn, calls } = createRecorder([
      { match: "/subscriptions", method: "POST", respond: () => jsonResponse({ subscription: { id: "s1" } }) },
      { match: "/subscriptions", respond: () => jsonResponse({ subscriptions: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredIntegrations } = await import("../features/integrations/hooks/integrations-dependencies.hooks");
    const { result } = renderHook(() => useWiredIntegrations(), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).not.toBeNull());
    calls.length = 0;

    act(() => {
      result.current.setLabel("My hook");
      result.current.setTargetUrl("https://example.com/hook");
    });
    await act(async () => {
      await result.current.onCreate({ preventDefault: () => {} } as unknown as React.FormEvent);
    });
    await expectRequests(calls, [`POST ${WORKSPACE}/integrations/subscriptions`, `GET ${WORKSPACE}/integrations/subscriptions`]);
    logRow("integrations", "create subscription (save)", calls);
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// database
// ---------------------------------------------------------------------------
describe("database", () => {
  it("timeline: initial load", async () => {
    const { fn, calls } = createRecorder([{ match: "/database/timeline", respond: () => jsonResponse({ items: [], nextCursor: null }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredTimelineSection } = await import("../features/database/hooks/timeline-section-dependencies.hooks");
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    await expectRequests(calls, [`GET ${ADMIN}/database/timeline`]);
    logRow("database", "timeline initial load", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("timeline: filter change", async () => {
    const { fn, calls } = createRecorder([{ match: "/database/timeline", respond: () => jsonResponse({ items: [], nextCursor: null }) }]);
    vi.stubGlobal("fetch", fn);
    const { useWiredTimelineSection } = await import("../features/database/hooks/timeline-section-dependencies.hooks");
    const { result } = renderHook(() => useWiredTimelineSection(), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    calls.length = 0;

    act(() => result.current.setKind("core.migration"));
    act(() => {
      result.current.applyFilters({ preventDefault: () => {} } as unknown as React.FormEvent);
    });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await expectRequests(calls, [`GET ${ADMIN}/database/timeline?kind=core.migration`]);
    logRow("database", "timeline filter change", calls);
    expect(calls.length).toBeGreaterThan(0);
  });

  // useWiredRestorePointsSection (features/database/hooks/use-restore-points-section.hooks.ts) and its measurement were deleted 2026-10-03: unused; see development/DELETED-CODE.md.
});

// ---------------------------------------------------------------------------
// remount / re-navigation — staleTime:0's actual cost, per Coordinator's ask.
// `<FetchQueryProvider>` stays mounted (same component instance, same memoized QueryClient) across
// every `rerender()` below — only the SCREEN inside it mounts/unmounts, matching `main.tsx` (one
// provider for the app's lifetime) + the router (screens mount/unmount on navigation). Elapsed time
// inside these tests is milliseconds, far under Jini's default idle retention (5 min), so a refetch
// observed here is a `staleTime` decision, not an idle eviction — noted per test.
// ---------------------------------------------------------------------------
describe("remount / re-navigation — same QueryClient shared across visits", () => {
  it("redirects: navigate away (unmount the whole screen) and back (remount) — does visit 2 refetch?", async () => {
    const { fn, calls } = createRecorder([{ match: "/redirects", respond: () => jsonResponse({ data: [] }) }]);
    vi.stubGlobal("fetch", fn);
    const { Redirects } = await import("./redirects-harness");

    const { rerender } = render(
      <FetchQueryProvider>
        <Redirects />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.queryByText(/loading redirects/i)).not.toBeInTheDocument());
    const visit1 = calls.length;
    calls.length = 0;

    // "Navigate away": unmount the screen but keep the provider (and its QueryClient) alive.
    rerender(<FetchQueryProvider>{null}</FetchQueryProvider>);
    // "Navigate back": remount the SAME screen under the SAME provider/client.
    rerender(
      <FetchQueryProvider>
        <Redirects />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.queryByText(/loading redirects/i)).not.toBeInTheDocument());
    const visit2 = calls.length;

    logRow("redirects", `remount visit 1=${visit1} requests`, []);
    logRow("redirects", `remount visit 2 (same client, cache entry ${visit2 > 0 ? "NOT " : ""}reused)`, calls);
    // eslint-disable-next-line no-console
    console.log(`MEASURE\tredirects\tremount cost: visit2Requests=${visit2} (gcTime not a factor — elapsed time is ms)`);
    expect(visit1).toBeGreaterThan(0);
    // Owner decision (TM-TOVU-2026-08-12-A, Jini's retained `staleTime: 0 -> 10_000`
    // default change): under the OLD `staleTime: 0` default this was 1 — a remount refetched at
    // full cost, identical to a first visit (see this same file's git history for the pre-change
    // number). Now 0: the cache entry survives the remount and is still fresh, so nothing refetches.
    // This assertion IS the regression guard for that change — if it goes back to 1, `staleTime`
    // regressed to `0` (or something is forcing a refetch some other way) and that is worth knowing.
    expect(visit2).toBe(0);
  });

  it("collections entry editor: open a detail panel, close it, reopen the SAME record — does the reopen refetch?", async () => {
    const CONTENT_TYPE = { workspaceId: "w1", key: "recipe", label: "Recipe", fields: [], status: "active", version: 1 };
    const ENTRY = {
      id: "e1", workspaceId: "w1", type: "recipe", slug: "r", status: "draft", title: "T",
      bodyJson: null, fieldsJson: {}, publishedAt: null, createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z", version: 1,
    };
    const { fn, calls } = createRecorder([
      { match: "/content-types", respond: () => jsonResponse({ items: [CONTENT_TYPE] }) },
      { match: "/entries", respond: () => jsonResponse({ items: [ENTRY] }) },
      { match: "/taxonomy", respond: () => jsonResponse({ items: [] }) },
    ]);
    vi.stubGlobal("fetch", fn);
    const { useWiredCollectionEntryEditor } = await import("../features/collections/hooks/use-collection-entry-editor.hooks");

    function Panel() {
      const editor = useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" });
      return <div data-testid="loaded">{editor.loaded ? "yes" : "no"}</div>;
    }

    const { rerender } = render(
      <FetchQueryProvider>
        <Panel />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.getByTestId("loaded").textContent).toBe("yes"));
    const visit1 = calls.length;
    calls.length = 0;

    // Close the panel (unmount its query), then reopen the SAME record under the SAME provider.
    rerender(<FetchQueryProvider>{null}</FetchQueryProvider>);
    expect(screen.queryByTestId("loaded")).not.toBeInTheDocument();
    rerender(
      <FetchQueryProvider>
        <Panel />
      </FetchQueryProvider>
    );
    await waitFor(() => expect(screen.getByTestId("loaded").textContent).toBe("yes"));
    const visit2 = calls.length;

    logRow("collections", `entry editor reopen visit 1=${visit1} requests`, []);
    logRow("collections", "entry editor reopen visit 2 (same record, same client)", calls);
    // eslint-disable-next-line no-console
    console.log(`MEASURE\tcollections\tdetail-panel reopen cost: visit2Requests=${visit2}`);
    expect(visit1).toBeGreaterThan(0);
    // Owner decision (TM-TOVU-2026-08-12-A, Jini's retained `staleTime: 0 -> 10_000`
    // default change): under the OLD `staleTime: 0` default this was 3 — reopening the SAME record
    // refetched all 3 of the combined load's requests again, identical to a first open (see this
    // same file's git history for the pre-change number). Now 0: the cache entry survives the
    // close/reopen and is still fresh. Same regression-guard reasoning as the redirects remount test
    // above — if this goes back to 3, `staleTime` regressed or something else is forcing a refetch.
    expect(visit2).toBe(0);
  });

  it("media: close the edit-metadata panel and reopen the SAME item — control case, no query of its own", async () => {
    const ITEM = {
      id: "m1", workspaceId: "w1", title: "T", alt: "", caption: "", credit: "", sha256: "s",
      status: "active", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
      version: 1, width: null, height: null, cssClass: null,
    };
    const { fn, calls } = createRecorder([{ match: "/media", respond: () => jsonResponse({ media: [ITEM] }) }]);
    vi.stubGlobal("fetch", fn);
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <FetchQueryProvider>
        <Media {...MEDIA_PROPS} hooks={requiredMediaHooks} />
      </FetchQueryProvider>
    );
    await screen.findByText("T");
    calls.length = 0;

    await user.click(screen.getByRole("button", { name: /actions for "t"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await screen.findByLabelText("Title");
    await user.click(screen.getByRole("button", { name: /cancel/i }));
    await user.click(screen.getByRole("button", { name: /actions for "t"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await screen.findByLabelText("Title");

    logRow("media", "edit panel close+reopen SAME item — no independent query, expect 0", calls);
    console.log(`MEASURE\tmedia\tdetail-panel reopen cost: ${calls.length} (EditMediaPanel has no useFetchQuery of its own — item arrives as a prop already resolved from the cached list)`);
    expect(calls.length).toBe(0);
  });
});
