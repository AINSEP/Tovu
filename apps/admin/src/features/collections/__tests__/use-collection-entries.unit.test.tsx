import { renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { describe, expect, it, vi } from "vitest";

import type { AdminContentType, AdminEntry } from "@jini-ai/admin/screens/collections/api/collections-api.types";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { createFakeCollectionEntriesPort } from "@jini-ai/admin/screens/collections/hooks/collection-entries-dependencies.hooks";
import { useCollectionEntries } from "@jini-ai/admin/screens/collections/hooks/use-collection-entries.hooks";
import { collectionsHostKit } from "../collections-host-ports";

/**
 * @file `useCollectionEntries` — new coverage added alongside the `useWiredX` conversion
 * (`collection-entries-port.hooks.ts` / `collection-entries-dependencies.hooks.ts`). There was no
 * hook-level test file for this before — `CollectionEntries.unit.test.tsx` already exercises it
 * end-to-end through real `fetch` (mounted via the `CollectionEntries` component); this file proves
 * the pure hook is independently testable against an injected port, no `fetch` stub required.
 *
 * `wrapper` (2026-08-12, `@jini-ai/ui/fetch-query` migration): the combined read now goes through
 * `useFetchQuery`, which throws without a `FetchQueryProvider` ancestor.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const RECIPE_TYPE: AdminContentType = {
  workspaceId: "w1",
  key: "recipe",
  label: "Recipe",
  fields: [],
  status: "active",
  version: 1,
};

const RECIPE_ENTRY: AdminEntry = {
  id: "e1",
  workspaceId: "w1",
  type: "recipe",
  slug: "my-recipe",
  status: "draft",
  title: "My Recipe",
  bodyJson: null,
  fieldsJson: {},
  publishedAt: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
};

const ARTICLE_ENTRY: AdminEntry = { ...RECIPE_ENTRY, id: "e2", type: "article", title: "An Article" };

describe("useCollectionEntries", () => {
  it("lists all seeded entries when no content type filter is requested", async () => {
    const port = createFakeCollectionEntriesPort({ entries: [RECIPE_ENTRY, ARTICLE_ENTRY] });

    expect(await port.listEntries({})).toEqual({ items: [RECIPE_ENTRY, ARTICLE_ENTRY] });
  });

  it("rejects an entry read with the configured error even when matching entries exist", async () => {
    const error = new Error("entries unavailable");
    const port = createFakeCollectionEntriesPort({ types: [RECIPE_TYPE], entries: [RECIPE_ENTRY], listEntriesError: error });

    await expect(port.listEntries({ type: "recipe" })).rejects.toBe(error);
    const { result } = renderHook(() => useCollectionEntries({ contentTypeKey: "recipe", kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }), { wrapper });

    await waitFor(() => expect(result.current.error).toBe("failed to load entries"));
    expect(result.current.entries).toBeNull();
    expect(result.current.contentType).toBeUndefined();
  });

  it("provides empty catalogues when the fake is created without seed options", async () => {
    const port = createFakeCollectionEntriesPort();

    expect(await port.listContentTypes()).toEqual({ items: [] });
    expect(await port.listEntries({})).toEqual({ items: [] });
  });

  it("resolves contentType and entries (filtered by type) through the injected port, without touching fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const port = createFakeCollectionEntriesPort({ types: [RECIPE_TYPE], entries: [RECIPE_ENTRY, ARTICLE_ENTRY] });
      const { result } = renderHook(() => useCollectionEntries({ contentTypeKey: "recipe", kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }), { wrapper });

      await waitFor(() => expect(result.current.entries).not.toBeNull());
      expect(result.current.contentType).toEqual(RECIPE_TYPE);
      expect(result.current.entries).toEqual([RECIPE_ENTRY]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("resolves contentType to null when no content type matches the key", async () => {
    const port = createFakeCollectionEntriesPort({ types: [{ ...RECIPE_TYPE, key: "other" }], entries: [] });
    const { result } = renderHook(() => useCollectionEntries({ contentTypeKey: "recipe", kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }), { wrapper });

    await waitFor(() => expect(result.current.entries).not.toBeNull());
    expect(result.current.contentType).toBeNull();
  });

  it("starts contentType as undefined (the not-yet-resolved sentinel) before the load settles", () => {
    const port = createFakeCollectionEntriesPort({ types: [RECIPE_TYPE], entries: [] });
    const { result } = renderHook(() => useCollectionEntries({ contentTypeKey: "recipe", kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }), { wrapper });

    expect(result.current.contentType).toBeUndefined();
    expect(result.current.entries).toBeNull();
  });

  it("re-loads when contentTypeKey changes", async () => {
    const port = createFakeCollectionEntriesPort({
      types: [RECIPE_TYPE, { ...RECIPE_TYPE, key: "article", label: "Article" }],
      entries: [RECIPE_ENTRY, ARTICLE_ENTRY],
    });
    const { result, rerender } = renderHook(
      ({ contentTypeKey }) => useCollectionEntries({ contentTypeKey, kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }),
      { initialProps: { contentTypeKey: "recipe" }, wrapper }
    );
    await waitFor(() => expect(result.current.entries).toEqual([RECIPE_ENTRY]));

    rerender({ contentTypeKey: "article" });
    await waitFor(() => expect(result.current.entries).toEqual([ARTICLE_ENTRY]));
    expect(result.current.contentType?.key).toBe("article");
  });

  it("sets the fallback error when the injected port rejects", async () => {
    const port = createFakeCollectionEntriesPort({ listContentTypesError: new Error("boom") });
    const { result } = renderHook(() => useCollectionEntries({ contentTypeKey: "recipe", kit: collectionsHostKit, port, locale: "en", t: ({ key: k }, _optional = {}) => k }), { wrapper });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toBe("failed to load entries");
  });
});
