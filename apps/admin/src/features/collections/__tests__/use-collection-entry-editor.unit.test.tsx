import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminContentType, AdminEntry } from "@jini-ai/admin/screens/collections/api/collections-api.types";
import { ApiError } from "@/lib/admin-http/request";
import { COMMON_I18N } from "@/lib/i18n-common";
import { VERSION_CONFLICT_MESSAGE } from "@jini-ai/admin/shell/lib/version-conflict";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useInvalidate } from "@jini-ai/ui/fetch-query";
import { KEYS } from "@jini-ai/admin/screens/collections/rules";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { createFakeCollectionEntryEditorPort } from "@jini-ai/admin/screens/collections/hooks/collection-entry-editor-dependencies.hooks";
import {
  useCollectionEntryEditor as useJiniCollectionEntryEditor,
  type CollectionEntryEditorDependencies,
  type CollectionEntryEditorProps,
} from "@jini-ai/admin/screens/collections/hooks/use-collection-entry-editor.hooks";
import { collectionEntryEditorHostDeps, useWiredCollectionEntryEditor } from "../hooks/use-collection-entry-editor.hooks";

/**
 * @file `useCollectionEntryEditor` — the collection entry editor's load + save + lifecycle-toggle
 * state, so `CollectionEntryEditor.tsx` is only markup. Follows the fetch-mocking harness
 * `use-migrate-forward-section.unit.test.ts`/`Comments.unit.test.tsx` established for this
 * package. `editor` is a real Tiptap instance (`useEditor` with the shared content-body
 * extensions) — the same setup `CollectionEntryEditor.unit.test.tsx` already mounts
 * successfully in jsdom, so `editor.getJSON()` is exercised for real rather than stubbed.
 *
 * `wrapper` (2026-08-12, `@jini-ai/ui/fetch-query` migration): the combined load and the save/lifecycle
 * writes now go through `useFetchQuery`/`useFetchMutation`, which throw without a
 * `FetchQueryProvider` ancestor.
 */

/** The `(props, deps)` shape these cases were written against, bound to this host's collaborators. */
function useCollectionEntryEditor(
  props: CollectionEntryEditorProps,
  deps: Pick<CollectionEntryEditorDependencies, "port" | "navigate" | "locale" | "t">,
) {
  return useJiniCollectionEntryEditor({ props, ...collectionEntryEditorHostDeps({ locale: deps.locale }), ...deps });
}

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

vi.mock("@jini-ai/admin/shell/lib/router", async (importOriginal) => ({
  ...await importOriginal<typeof import("@jini-ai/admin/shell/lib/router")>(),
  navigate: vi.fn(),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const RECIPE_TYPE: AdminContentType = {
  workspaceId: "w1",
  key: "recipe",
  label: "Recipe",
  fields: [],
  status: "active",
  version: 1,
};

const ENTRY: AdminEntry = {
  id: "e1",
  workspaceId: "w1",
  type: "recipe",
  slug: "my-recipe",
  status: "draft",
  title: "My Recipe",
  bodyJson: null,
  fieldsJson: { ext: { site: { notes: "hello" } } },
  publishedAt: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 2,
};

const ENTRY_WITH_BODY: AdminEntry = {
  ...ENTRY,
  bodyJson: {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2, textAlign: null }, content: [{ type: "text", text: "Ingredients" }] },
      { type: "paragraph", attrs: { textAlign: null }, content: [
        { type: "text", text: "Keep ", marks: [{ type: "bold" }] },
        { type: "text", text: "this recipe's body." },
      ] },
    ],
  },
};

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useCollectionEntryEditor` now also calls `useAdminLocale()` (real `fetch`, not this hook's
  // own concern), which would otherwise consume one of this file's strictly-ordered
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
  vi.mocked(navigate).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Queues the load's Promise.all responses in the order the hook awaits them:
 *  listContentTypes, then listEntries (only when entryId is set). */
function queueLoad(opts: {
  types?: AdminContentType[];
  entries?: AdminEntry[];
  entryId: string | null;
  typesStatus?: number;
}) {
  fetchMock.mockResolvedValueOnce(jsonResponse({ items: opts.types ?? [RECIPE_TYPE] }, opts.typesStatus ?? 200));
  if (opts.entryId) {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: opts.entries ?? [] }));
  }
}

async function mountLoaded(opts: Parameters<typeof queueLoad>[0]) {
  queueLoad(opts);
  const view = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: opts.entryId }), { wrapper });
  await waitFor(() => expect(view.result.current.loaded).toBe(true));
  await waitFor(() => expect(view.result.current.editor).not.toBeNull());
  await waitFor(() => expect(view.result.current.entry).toEqual(
    opts.entries?.find((entry) => entry.id === opts.entryId || entry.slug === opts.entryId) ?? null,
  ));
  return view;
}

describe("body placeholder", () => {
  it("shows the post editor's hint in an empty body, and drops it once there is text", async () => {
    const { result } = await mountLoaded({ entryId: null });
    const body = result.current.editor!.view.dom;
    expect(body.querySelector("p.is-empty")?.getAttribute("data-placeholder")).toBe("Start writing…");

    act(() => { result.current.editor!.commands.setContent("<p>Hello</p>"); });
    expect(body.querySelector("[data-placeholder]")).toBeNull();
    expect(JSON.stringify(result.current.editor!.getJSON())).not.toContain("Start writing");
  });
});

describe("initial load — new entry (entryId null)", () => {
  it("resolves contentType from the matching key and does NOT call listEntries", async () => {
    const { result } = await mountLoaded({ entryId: null });
    expect(result.current.contentType).toEqual(RECIPE_TYPE);
    expect(result.current.entry).toBeNull();
    // Only 1 fetch call: listContentTypes — no listEntries call for a new entry (and no taxonomy
    // list: the Categories & Tags box loads its own).
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("starts contentType as undefined (the not-yet-resolved sentinel) before the load settles", () => {
    queueLoad({ entryId: null });
    const { result } = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: null }), { wrapper });
    expect(result.current.contentType).toBeUndefined();
    expect(result.current.loaded).toBe(false);
  });

  it("resolves contentType to null when no content type matches the key", async () => {
    const { result } = await mountLoaded({ entryId: null, types: [{ ...RECIPE_TYPE, key: "other" }] });
    expect(result.current.contentType).toBeNull();
  });

  it("resets title/slug/extFields to blank for a new entry", async () => {
    const { result } = await mountLoaded({ entryId: null });
    expect(result.current.title).toBe("");
    expect(result.current.slug).toBe("");
    expect(result.current.extFields).toEqual({});
  });
});

describe("initial load — editing (entryId set)", () => {
  it("finds the matching entry, seeds title/slug/extFields from it", async () => {
    const { result } = await mountLoaded({ entryId: "e1", entries: [ENTRY_WITH_BODY] });
    expect(result.current.entry).toEqual(ENTRY_WITH_BODY);
    expect(result.current.title).toBe("My Recipe");
    expect(result.current.slug).toBe("my-recipe");
    expect(result.current.extFields).toEqual({ notes: "hello" });
    expect(result.current.editor?.getJSON()).toEqual(ENTRY_WITH_BODY.bodyJson);
  });

  it("seeds an empty extFields object when the entry's fieldsJson has no ext.site", async () => {
    const { result } = await mountLoaded({ entryId: "e1", entries: [{ ...ENTRY, fieldsJson: {} }] });
    expect(result.current.extFields).toEqual({});
  });

  it("sets entry to null when entryId matches nothing in the loaded list", async () => {
    const { result } = await mountLoaded({ entryId: "e404", entries: [ENTRY] });
    expect(result.current.entry).toBeNull();
  });
});

describe("initial load — failure", () => {
  it("sets the fallback loadError when listContentTypes fails, and still sets loaded=true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));
    const { result } = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: null }), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.loadError).toBe("failed to load entry");
  });
});

describe("save — new entry", () => {
  it("is a no-op (no fetch call) when contentType hasn't resolved yet", async () => {
    fetchMock.mockResolvedValueOnce(new Promise(() => {})); // listContentTypes never resolves
    const { result } = renderHook(() => useWiredCollectionEntryEditor({ contentTypeKey: "recipe", entryId: null }), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.save();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("is a no-op when contentType resolved to null (unknown type)", async () => {
    const { result } = await mountLoaded({ entryId: null, types: [{ ...RECIPE_TYPE, key: "other" }] });
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.save();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("POSTs { type, slug (trimmed), title } + { fieldsJson: { ext: { site: extFields } }, bodyJson }, sets entry + message, and navigates to the new entry", async () => {
    const view = await mountLoaded({ entryId: null });
    act(() => view.result.current.setTitle("New Recipe"));
    act(() => view.result.current.setSlug("  new-recipe  "));

    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, id: "e9", version: 1 } }));
    await act(async () => {
      await view.result.current.save();
    });

    const call = fetchMock.mock.calls.at(-1)!;
    expect(String(call[0])).toContain("/entries");
    expect((call[1] as RequestInit).method).toBe("POST");
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.type).toBe("recipe");
    expect(body.slug).toBe("new-recipe");
    expect(body.title).toBe("New Recipe");
    expect(body.fieldsJson).toEqual({ ext: { site: {} } });
    expect(body.bodyJson).toBeDefined();

    expect(view.result.current.entry).toEqual({ ...ENTRY, id: "e9", version: 1 });
    expect(view.result.current.message).toBe("Created · version 1");
    // readable-slugs S6b: address bar after "Create" reads the slug, not the raw id.
    expect(navigate).toHaveBeenCalledWith({ routePath: "/collections/recipe/my-recipe" });
  });

  it("sets saving=true during the request, false after", async () => {
    const view = await mountLoaded({ entryId: null });
    let resolveCreate: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (resolveCreate = resolve)));

    let promise!: Promise<void>;
    act(() => {
      promise = view.result.current.save();
    });
    expect(view.result.current.saving).toBe(true);

    // `useFetchMutation` flips `saving` to `true` synchronously on `mutate()`, same as the
    // pre-migration `setSaving(true)` did — but defers actually INVOKING `run` (and
    // therefore this `fetch`), so `resolveCreate` is not assigned yet at this exact point. How
    // many microtasks that takes is the adapter's business (TanStack's mutation awaits several
    // hooks first), so wait for the call to land rather than counting ticks — resolving too early
    // leaves this `act` pending forever.
    await waitFor(() => expect(resolveCreate).toBeTypeOf("function"));
    await act(async () => {
      resolveCreate!(jsonResponse({ entry: ENTRY }));
      await promise;
    });
    expect(view.result.current.saving).toBe(false);
  });

  it("on failure, sets the fallback error and does not navigate", async () => {
    const view = await mountLoaded({ entryId: null });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.error).toBe("save failed");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("clears a prior message/error when re-invoked", async () => {
    const view = await mountLoaded({ entryId: null });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.error).not.toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: ENTRY }));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.error).toBeNull();
  });
});

describe("save — existing entry", () => {
  it("PUTs { expectedVersion, title, fieldsJson, bodyJson } to /entries/{id}, sets entry + message, and does NOT navigate", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY_WITH_BODY] });
    act(() => view.result.current.setTitle("Updated Title"));

    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY_WITH_BODY, title: "Updated Title", version: 3 } }));
    await act(async () => {
      await view.result.current.save();
    });

    const call = fetchMock.mock.calls.at(-1)!;
    expect(String(call[0])).toContain("/entries/e1");
    expect((call[1] as RequestInit).method).toBe("PUT");
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.expectedVersion).toBe(2);
    expect(body.title).toBe("Updated Title");
    expect(body.bodyJson).toBeDefined();
    expect(body.bodyJson).toEqual(ENTRY_WITH_BODY.bodyJson);

    expect(view.result.current.entry?.version).toBe(3);
    expect(view.result.current.message).toBe("Saved · version 3");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends the CURRENT extFields (not the entry's original fieldsJson) as fieldsJson.ext.site", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY] });
    act(() => view.result.current.setExtFields({ notes: "edited" }));

    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: ENTRY }));
    await act(async () => {
      await view.result.current.save();
    });

    const call = fetchMock.mock.calls.at(-1)!;
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.fieldsJson).toEqual({ ext: { site: { notes: "edited" } } });
  });

  it("on failure, sets the fallback error", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 409));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.error).toBe("save failed");
  });
});

describe("save — edited rich text", () => {
  it.each([null, "e1"])("sends the current editor document for entryId %s", async (entryId) => {
    const view = await mountLoaded({ entryId, entries: [ENTRY_WITH_BODY] });
    const editedBody = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { textAlign: null }, content: [
        { type: "text", text: "Fresh recipe instructions", marks: [{ type: "bold" }] },
      ] }],
    };
    expect(view.result.current.editor).not.toBeNull();
    act(() => { view.result.current.editor!.commands.setContent(editedBody); });
    expect(view.result.current.editor!.getJSON()).toEqual(editedBody);
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, bodyJson: editedBody, version: 3 } }));
    await act(async () => { await view.result.current.save(); });
    const call = fetchMock.mock.calls.at(-1)!;
    expect((call[1] as RequestInit).method).toBe(entryId ? "PUT" : "POST");
    expect(JSON.parse(String((call[1] as RequestInit).body)).bodyJson).toEqual(editedBody);
    expect(view.result.current.entry?.bodyJson).toEqual(editedBody);
  });
});

describe("body editor vocabulary", () => {
  it("keeps tables, task lists, media and text styles that the post editor can write", async () => {
    const view = await mountLoaded({ entryId: null });
    const text = { type: "text", text: "x" };
    const paragraph = { type: "paragraph", content: [text] };
    const body = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ ...text, marks: [{ type: "highlight" }, { type: "textStyle", attrs: { color: "red" } }] }] },
        { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [paragraph] }] }] },
        { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph] }] },
        { type: "media", attrs: { assetId: "asset-1", transformName: "public" } },
        paragraph,
      ],
    };
    act(() => { view.result.current.editor!.commands.setContent(body, { errorOnInvalidContent: true }); });
    const saved = JSON.stringify(view.result.current.editor!.getJSON());
    for (const type of ["highlight", "textStyle", "table", "taskList", "taskItem", "media"]) {
      expect(saved).toContain(`"type":"${type}"`);
    }
  });
});

describe("toggleLifecycle", () => {
  it("is a no-op (no fetch call) when there is no entry yet", async () => {
    const view = await mountLoaded({ entryId: null });
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "publish" });
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("publish PUTs the current edits to /entries/{id} first, then POSTs { op, expectedVersion } to /entries/{id}/lifecycle with the SAVE's new version", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY_WITH_BODY] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY_WITH_BODY, version: 3 } })); // the save (PUT)
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY_WITH_BODY, status: "published", version: 4 } })); // the lifecycle call

    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "publish" });
    });

    const calls = fetchMock.mock.calls;
    const saveCall = calls.at(-2)!;
    expect(String(saveCall[0])).toContain("/entries/e1");
    expect(String(saveCall[0])).not.toContain("/lifecycle");
    expect((saveCall[1] as RequestInit).method).toBe("PUT");
    expect(JSON.parse(String((saveCall[1] as RequestInit).body)).expectedVersion).toBe(2);
    expect(JSON.parse(String((saveCall[1] as RequestInit).body)).bodyJson).toEqual(ENTRY_WITH_BODY.bodyJson);

    const lifecycleCall = calls.at(-1)!;
    expect(String(lifecycleCall[0])).toContain("/entries/e1/lifecycle");
    expect(JSON.parse(String((lifecycleCall[1] as RequestInit).body))).toEqual({ op: "publish", expectedVersion: 3 });
    expect(view.result.current.entry?.status).toBe("published");
    expect(view.result.current.message).toBe("Entry published · version 4");
  });

  it("uses the 'unpublish' verb in its message for the unpublish op", async () => {
    const published = { ...ENTRY, status: "published" as const };
    const view = await mountLoaded({ entryId: "e1", entries: [published] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...published, status: "unpublished", version: 3 } }));

    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "unpublish" });
    });

    expect(view.result.current.message).toBe("Entry unpublished · version 3");
  });

  it("on failure, sets an op-specific fallback error (after the save succeeds)", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, version: 3 } })); // the save (PUT) succeeds
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500)); // the lifecycle call fails

    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "publish" });
    });

    expect(view.result.current.error).toBe("Failed to publish entry");
  });

  it("clears a prior message/error when re-invoked", async () => {
    const view = await mountLoaded({ entryId: "e1", entries: [ENTRY] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, version: 3 } })); // the save (PUT) succeeds
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500)); // the lifecycle call fails
    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "publish" });
    });
    expect(view.result.current.error).not.toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, version: 4 } })); // the retry's save (PUT) succeeds
    fetchMock.mockResolvedValueOnce(jsonResponse({ entry: { ...ENTRY, status: "published", version: 5 } }));
    await act(async () => {
      await view.result.current.toggleLifecycle({ op: "publish" });
    });
    expect(view.result.current.error).toBeNull();
  });
});

describe("injected port (useWiredX conversion coverage)", () => {
  it("loads contentType/entry through the injected port, without touching fetch", async () => {
    const localFetchMock = vi.fn();
    vi.stubGlobal("fetch", localFetchMock);
    try {
      const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
      const { result } = renderHook(() =>
        useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
      , { wrapper });
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
      await waitFor(() => expect(result.current.editor).not.toBeNull());

      expect(result.current.contentType).toEqual(RECIPE_TYPE);
      expect(result.current.entry).toEqual(ENTRY);
      expect(result.current.title).toBe("My Recipe");
      expect(localFetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hints in an empty body in the locale the hook was given, without looking the locale up again", async () => {
    const localFetchMock = vi.fn();
    vi.stubGlobal("fetch", localFetchMock);
    try {
      const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [] });
      const { result } = renderHook(() =>
        useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: null }, { port, navigate: vi.fn(), locale: "es", t: ({ key: k }, _optional = {}) => k })
      , { wrapper });
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await waitFor(() => expect(result.current.editor).not.toBeNull());

      expect(result.current.editor!.view.dom.querySelector("p.is-empty")?.getAttribute("data-placeholder")).toBe("Empieza a escribir…");
      expect(localFetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("save (existing entry) writes through the injected port and sets entry + message", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const navigateSpy = vi.fn();
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: navigateSpy, locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setTitle("Updated Title"));
    await act(async () => {
      await result.current.save();
    });

    expect(port.entries[0]!.title).toBe("Updated Title");
    expect(result.current.entry?.title).toBe("Updated Title");
    expect(result.current.message).toBe(`Saved · version ${ENTRY.version + 1}`);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("save (new entry) creates through the injected port and navigates via the injected navigate", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [] });
    const navigateSpy = vi.fn();
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: null }, { port, navigate: navigateSpy, locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setTitle("Brand New"));
    act(() => result.current.setSlug("brand-new"));
    await act(async () => {
      await result.current.save();
    });

    expect(port.entries).toHaveLength(1);
    expect(port.entries[0]!.title).toBe("Brand New");
    // readable-slugs S6b: address bar after "Create" reads the slug, not the raw id.
    expect(navigateSpy).toHaveBeenCalledWith(`/collections/recipe/${port.entries[0]!.slug}`);
  });

  // readable-slugs S6b (2026-09-23): an old id-based bookmark quietly catches up to the slug URL,
  // same `slugRedirectPath` (`lib/slug-redirect-path.ts`) rule posts/pages/widgets/menus already
  // apply, plus the id-or-slug lookup that makes the slug URL resolve in the first place.
  it("resolves an entry by its slug too, and does not navigate when entryId already IS the slug", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const navigateSpy = vi.fn();
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: ENTRY.slug }, { port, navigate: navigateSpy, locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    expect(result.current.entry).toEqual(ENTRY);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("replace-navigates to the slug URL when entryId is the entry's raw (UUID-shaped) id", async () => {
    const ENTRY_UUID = "b7e6c8a0-1f2d-4e3a-9c5b-6a7d8e9f0a1b";
    const port = createFakeCollectionEntryEditorPort({
      types: [RECIPE_TYPE],
      entries: [{ ...ENTRY, id: ENTRY_UUID, slug: "hello-recipe" }],
    });
    const navigateSpy = vi.fn();
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: ENTRY_UUID }, { port, navigate: navigateSpy, locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual({ ...ENTRY, id: ENTRY_UUID, slug: "hello-recipe" }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    expect(navigateSpy).toHaveBeenCalledWith("/collections/recipe/hello-recipe", { replace: true });
  });

  it("sets the fallback error when the injected port's save call rejects", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY], saveError: new Error("save exploded") });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe("save failed");
  });

  it("shows the translated conflict copy, not the raw server message, when a save loses the compare-and-set", async () => {
    const saveError = new ApiError({ message: "expected version 2 for entry 'e1', found 3", status: 409 }, { code: "VERSION_CONFLICT" });
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY], saveError });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "es", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe(COMMON_I18N.es![VERSION_CONFLICT_MESSAGE]);
  });

  it("toggleLifecycle publishes through the injected port and sets entry + message", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));

    await act(async () => {
      await result.current.toggleLifecycle({ op: "publish" });
    });

    // Publish now saves first (H2), so the fake port's `updateEntry` bumps the version once, then
    // `entryLifecycle` bumps it again — version + 2, not + 1.
    expect(port.entries[0]!.status).toBe("published");
    expect(result.current.entry?.status).toBe("published");
    expect(result.current.message).toBe(`Entry published · version ${ENTRY.version + 2}`);
  });

  it("Publish saves the edited title/body before publishing", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setTitle("Edited title"));
    const editedBody = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { textAlign: null }, content: [{ type: "text", text: "Edited recipe ready to publish" }] }],
    };
    expect(result.current.editor).not.toBeNull();
    act(() => { result.current.editor!.commands.setContent(editedBody); });
    expect(result.current.editor!.getJSON()).toEqual(editedBody);
    await act(async () => {
      await result.current.toggleLifecycle({ op: "publish" });
    });

    expect(port.entries[0]!.title).toBe("Edited title");
    expect(port.entries[0]!.bodyJson).toEqual(editedBody);
    expect(result.current.entry?.bodyJson).toEqual(editedBody);
    expect(result.current.entry?.status).toBe("published");
    expect(result.current.message).toBe(`Entry published · version ${ENTRY.version + 2}`);
  });

  it("a failed save during Publish does not publish", async () => {
    const port = createFakeCollectionEntryEditorPort({
      types: [RECIPE_TYPE],
      entries: [ENTRY],
      saveError: new Error("save exploded"),
    });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));

    await act(async () => {
      await result.current.toggleLifecycle({ op: "publish" });
    });

    expect(port.entries[0]!.status).toBe("draft");
    expect(result.current.error).toBe("save failed");
  });
});

describe("M2 — an invalid json field refuses to save instead of saving the old value", () => {
  it("keeps duplicate validity reports idempotent and blocks saving until every invalid field is fixed", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const { result } = renderHook(() => useCollectionEntryEditor(
      { contentTypeKey: "recipe", entryId: ENTRY.id }, { port, navigate: () => {}, locale: "en", t:({ key: k }, _optional = {}) => k }), { wrapper });
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    act(() => {
      result.current.setTitle("Corrected recipe");
      result.current.setFieldValidity("untouched", true);
      result.current.setFieldValidity("meta", false);
      result.current.setFieldValidity("meta", false);
      result.current.setFieldValidity("extra", false);
      result.current.setFieldValidity("meta", true);
      result.current.setFieldValidity("meta", true);
    });
    await act(async () => result.current.save());
    expect(result.current.error).toBe("Fix the invalid JSON before saving.");
    expect(port.entries[0]).toEqual(ENTRY);
    act(() => result.current.setFieldValidity("extra", true));
    await act(async () => result.current.save());
    expect(result.current.error).toBeNull();
    expect(port.entries[0]).toMatchObject({ title: "Corrected recipe", version: ENTRY.version + 1 });
  });

  it("refuses to save while a json field is invalid, then saves once it's fixed", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setFieldValidity("meta", false));
    act(() => result.current.setTitle("X"));
    await act(async () => {
      await result.current.save();
    });

    // No write happened — the fake port's title is untouched — and Save's own "Saved" message
    // never got set.
    expect(port.entries[0]!.title).toBe("My Recipe");
    expect(result.current.error).toBe("Fix the invalid JSON before saving.");
    expect(result.current.message).toBeNull();

    act(() => result.current.setFieldValidity("meta", true));
    await act(async () => {
      await result.current.save();
    });

    expect(port.entries[0]!.title).toBe("X");
    expect(result.current.error).toBeNull();
    expect(result.current.message).toBe(`Saved · version ${ENTRY.version + 1}`);
  });

  it("refuses to Publish (its save leg) while a json field is invalid", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    const { result } = renderHook(() =>
      useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: "e1" }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k })
    , { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setFieldValidity("meta", false));
    await act(async () => {
      await result.current.toggleLifecycle({ op: "publish" });
    });

    expect(port.entries[0]!.status).toBe("draft");
    expect(result.current.error).toBe("Fix the invalid JSON before saving.");
  });
});

describe("entry field fallbacks", () => {
  it("keeps unsaved edits when the same entry is refreshed in the shared cache", async () => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY] });
    let refreshed = false;
    const listContentTypes = port.listContentTypes;
    port.listContentTypes = async () => {
      const result = await listContentTypes();
      return refreshed ? { items: result.items.map(type => ({ ...type, label: "Refreshed Recipe" })) } : result;
    };
    const { result } = renderHook(() => ({
      editor: useCollectionEntryEditor({ contentTypeKey: "recipe", entryId: ENTRY.id },
        { port, navigate: () => {}, locale: "en", t:({ key: k }, _optional = {}) => k }),
      invalidate: useInvalidate(),
    }), { wrapper });
    await waitFor(() => expect(result.current.editor.entry).toEqual(ENTRY));
    act(() => {
      result.current.editor.setTitle("Unsaved title");
      result.current.editor.setSlug("unsaved-slug");
      result.current.editor.setExtFields({ notes: "Unsaved notes" });
      result.current.editor.editor!.commands.setContent('<p>Unsaved body</p>');
    });
    refreshed = true;
    act(() => result.current.invalidate({ key: KEYS.list }));
    await waitFor(() => expect(result.current.editor.contentType?.label).toBe("Refreshed Recipe"));
    expect(result.current.editor.title).toBe("Unsaved title");
    expect(result.current.editor.slug).toBe("unsaved-slug");
    expect(result.current.editor.extFields).toEqual({ notes: "Unsaved notes" });
    expect(result.current.editor.editor!.getText()).toBe("Unsaved body");
    expect(port.entries[0]).toEqual(ENTRY);
  });

  it.each([null, {}, { ext: {} }])("loads an entry without extension fields (%j) as an empty editable field set", async fieldsJson => {
    const entry = { ...ENTRY, fieldsJson };
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [entry] });
    const { result } = renderHook(() => useCollectionEntryEditor(
      { contentTypeKey: "recipe", entryId: entry.id }, { port, navigate: () => {}, locale: "en", t:({ key: k }, _optional = {}) => k }), { wrapper });
    await waitFor(() => expect(result.current.entry).toEqual(entry));
    expect(result.current.extFields).toEqual({});
    expect(result.current.title).toBe(ENTRY.title);
    expect(result.current.editor!.getText()).toBe("");
  });
});

describe("stale-response race (2026-08-12 regression test)", () => {
  /**
   * Pinned per an external audit's finding (relayed by the coordinator): the pre-migration hook
   * loaded via a bare `Promise.all(...).then(setX...)` with no cancellation guard, so switching
   * `entryId` while a request was still in flight could let the OLDER response resolve LAST and
   * overwrite the newer entry's already-rendered fields with the previous entry's data — a real
   * "typed content snaps back to an earlier entry" bug, not cosmetic.
   *
   * `useFetchQuery` fixes this by construction: `KEYS.entry({ contentTypeKey, entryId })` is part of the
   * cache key, so a response for the OLD key is written into the OLD key's own cache slot — it can
   * never become `list.data` for a NEW key's observer, no matter which promise settles last. This
   * test proves that end-to-end (through `entry`/`title`, the fields the seeding effect writes to
   * local state) rather than assuming the library's own guarantee transfers to this hook's usage of
   * it — `entry`/`title`/`slug`/`extFields` are copied into local `useState` by the seeding effect,
   * which is exactly the kind of extra hop that COULD reintroduce a race if it read the wrong query's
   * data (see this file's own `seededIdentityRef`).
   */
  it("switching entryId mid-flight: a slow, stale response for the OLD entry does not overwrite the already-loaded NEW entry", async () => {
    const ENTRY_1: AdminEntry = { ...ENTRY, id: "e1", title: "Entry One" };
    const ENTRY_2: AdminEntry = { ...ENTRY, id: "e2", title: "Entry Two" };

    // Each call to `listEntries` gets its OWN controllable resolver, keyed by call order, so the
    // test can resolve them out of order — the entire point of this race.
    const pendingListEntries: Array<{ entryId: string | null; resolve: (items: AdminEntry[]) => void }> = [];
    const port = {
      async listContentTypes() {
        return { items: [RECIPE_TYPE] };
      },
      async listEntries() {
        return new Promise<{ items: AdminEntry[] }>((resolve) => {
          pendingListEntries.push({
            entryId: null, // filled in by the caller's own closure below
            resolve: (items) => resolve({ items }),
          });
        });
      },
      async updateEntry() {
        throw new Error("not used in this test");
      },
      async createEntry() {
        throw new Error("not used in this test");
      },
      async entryLifecycle() {
        throw new Error("not used in this test");
      },
    };

    const { result, rerender } = renderHook(
      ({ entryId }) => useCollectionEntryEditor({ contentTypeKey: "recipe", entryId }, { port, navigate: vi.fn(), locale: "en", t: ({ key: k }, _optional = {}) => k }),
      { initialProps: { entryId: "e1" as string | null }, wrapper }
    );

    await waitFor(() => expect(pendingListEntries).toHaveLength(1)); // e1's listEntries is now in flight

    // Switch to e2 WHILE e1's request is still unresolved — the exact race window the pre-migration
    // bug hit.
    rerender({ entryId: "e2" });
    await waitFor(() => expect(pendingListEntries).toHaveLength(2)); // e2's listEntries now ALSO in flight

    // Resolve e2 (the NEW, current entry) FIRST...
    await act(async () => {
      pendingListEntries[1]!.resolve([ENTRY_2]);
    });
    await waitFor(() => expect(result.current.entry?.id).toBe("e2"));
    expect(result.current.title).toBe("Entry Two");

    // ...THEN resolve e1 (the OLD, stale entry) LAST — the late-arriving response the bug let win.
    await act(async () => {
      pendingListEntries[0]!.resolve([ENTRY_1]);
    });
    // Give any (incorrect) pending state update a chance to land before asserting it didn't.
    // Macrotask turns, not microtasks: the TanStack adapter notifies observers on a
    // `setTimeout(0)` batch, so a microtask-only wait would make this check vacuous.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The stale e1 response must NOT have clobbered the already-loaded e2 state.
    expect(result.current.entry?.id).toBe("e2");
    expect(result.current.title).toBe("Entry Two");
  });
});

describe("collection editor fake port contract", () => {
  it("starts empty without seed options and lists every type when no filter is supplied", async () => {
    const empty = createFakeCollectionEntryEditorPort();
    expect(await empty.listContentTypes()).toEqual({ items: [] });
    expect(await empty.listEntries({})).toEqual({ items: [] });
    const other = { ...ENTRY, id: "other", type: "note" };
    const seed = [ENTRY, other];
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: seed });
    expect(await port.listEntries({})).toEqual({ items: [ENTRY, other] });
    expect(await port.listEntries({ type: "note" })).toEqual({ items: [other] });
    expect(await port.listEntries({ type: "missing" })).toEqual({ items: [] });
    await port.createEntry({ input: { type: "recipe", slug: "new", title: "New" }, options: {} });
    expect(seed).toEqual([ENTRY, other]);
  });

  it("creates deterministic defaults and preserves supplied body and fields", async () => {
    const port = createFakeCollectionEntryEditorPort();
    const input = { type: "recipe", slug: "new", title: "New" };
    const first = await port.createEntry({ input: input, options: {} });
    expect(first.entry).toEqual({
      id: "fake-entry-1", workspaceId: "fake-ws", ...input, status: "draft",
      bodyJson: null, fieldsJson: { ext: { site: {} } }, publishedAt: null,
      createdAt: "1970-01-01T00:00:00.000Z", updatedAt: "1970-01-01T00:00:00.000Z", version: 1,
    });
    const second = await port.createEntry({ input: { ...input, title: "Second" }, options: {
      bodyJson: ENTRY_WITH_BODY.bodyJson, fieldsJson: ENTRY.fieldsJson,
    } });
    expect(second.entry.id).toBe("fake-entry-2");
    expect(second.entry.bodyJson).toEqual(ENTRY_WITH_BODY.bodyJson);
    expect(second.entry.fieldsJson).toEqual(ENTRY.fieldsJson);
    expect((await port.listEntries({})).items).toEqual([first.entry, second.entry]);
  });

  it("rejects load and create failures with their messages and no partial entry", async () => {
    const port = createFakeCollectionEntryEditorPort({
      listContentTypesError: new Error("types unavailable"), saveError: new Error("write refused"),
    });
    await expect(port.listContentTypes()).rejects.toThrow("types unavailable");
    await expect(port.createEntry({ input: { type: "recipe", slug: "new", title: "New" }, options: {} })).rejects.toThrow("write refused");
    expect((await port.listEntries({})).items).toEqual([]);
  });

  it("refuses updates and lifecycle changes for an unknown ID without changing existing entries", async () => {
    const port = createFakeCollectionEntryEditorPort({ entries: [ENTRY] });
    await expect(port.updateEntry({ target: { id: "missing", expectedVersion: 2 }, patch: { title: "Lost" } })).rejects.toThrow("fake entry not found: missing");
    await expect(port.entryLifecycle({ id: "missing", op: "publish", expectedVersion: 2 })).rejects.toThrow("fake entry not found: missing");
    expect((await port.listEntries({})).items).toEqual([ENTRY]);
  });

  it("leaves the store unchanged when lifecycle persistence rejects", async () => {
    const port = createFakeCollectionEntryEditorPort({ entries: [ENTRY], lifecycleError: new Error("lifecycle refused") });
    await expect(port.entryLifecycle({ id: ENTRY.id, op: "publish", expectedVersion: 2 })).rejects.toThrow("lifecycle refused");
    expect((await port.listEntries({})).items).toEqual([ENTRY]);
  });

  it("publishes and unpublishes only the requested entry and advances its version", async () => {
    const sibling = { ...ENTRY, id: "sibling" };
    const port = createFakeCollectionEntryEditorPort({ entries: [sibling, ENTRY] });
    await port.entryLifecycle({ id: ENTRY.id, op: "publish", expectedVersion: 2 });
    expect((await port.listEntries({})).items).toEqual([sibling, { ...ENTRY, status: "published", version: 3 }]);
    await port.entryLifecycle({ id: ENTRY.id, op: "unpublish", expectedVersion: 3 });
    expect((await port.listEntries({})).items).toEqual([sibling, { ...ENTRY, status: "unpublished", version: 4 }]);
  });
});

describe("L289 working-copy hydration characterization", () => {
  it.each([null, {}, { ext: null }, { ext: {} }, { ext: { site: null } }, { ext: { site: {} } }])(
    "hydrates absent or empty site fields without changing the loaded entry (%j)", async (fieldsJson) => {
      const entry: AdminEntry = { ...ENTRY, fieldsJson, bodyJson: null };
      const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [entry] });
      const { result } = renderHook(() => useCollectionEntryEditor(
        { contentTypeKey: "recipe", entryId: entry.id },
        { port, navigate: vi.fn(), locale: "en", t:({ key }, _optional = {}) => key },
      ), { wrapper });
      await waitFor(() => expect(result.current.entry).toEqual(entry));
      expect(result.current.title).toBe(entry.title);
      expect(result.current.slug).toBe(entry.slug);
      expect(result.current.extFields).toEqual({});
      expect(result.current.editor!.getText()).toBe("");
      expect(port.entries[0]).toEqual(entry);
    },
  );

  it("shallow-copies populated site fields into the editable working copy", async () => {
    const site = { notes: "Original", nested: { enabled: true } };
    const entry: AdminEntry = { ...ENTRY_WITH_BODY, fieldsJson: { ext: { site } } };
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [entry] });
    const { result } = renderHook(() => useCollectionEntryEditor(
      { contentTypeKey: "recipe", entryId: entry.id },
      { port, navigate: vi.fn(), locale: "en", t:({ key }, _optional = {}) => key },
    ), { wrapper });
    await waitFor(() => expect(result.current.entry).toEqual(entry));
    expect(result.current.extFields).toEqual(site);
    expect(result.current.extFields).not.toBe(site);
    expect(result.current.extFields.nested).toBe(site.nested);
    expect(result.current.editor!.getJSON()).toEqual(entry.bodyJson);
  });

  it.each([null, "missing-entry"])("clears a populated working copy when switching to %s", async entryId => {
    const port = createFakeCollectionEntryEditorPort({ types: [RECIPE_TYPE], entries: [ENTRY_WITH_BODY] });
    const navigateSpy = vi.fn();
    const { result, rerender } = renderHook(
      ({ entryId }: { entryId: string | null }) => useCollectionEntryEditor(
        { contentTypeKey: "recipe", entryId },
        { port, navigate: navigateSpy, locale: "en", t:({ key }, _optional = {}) => key },
      ),
      { initialProps: { entryId: ENTRY.id as string | null }, wrapper },
    );
    await waitFor(() => expect(result.current.entry).toEqual(ENTRY_WITH_BODY));
    expect(result.current.editor!.getJSON()).toEqual(ENTRY_WITH_BODY.bodyJson);
    rerender({ entryId });
    await waitFor(() => expect(result.current.entry).toBeNull());
    expect(result.current.title).toBe("");
    expect(result.current.slug).toBe("");
    expect(result.current.extFields).toEqual({});
    expect(result.current.editor!.getText()).toBe("");
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
