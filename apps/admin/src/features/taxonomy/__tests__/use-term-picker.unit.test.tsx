import { act, renderHook, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { createFakeTermPickerPort } from "@jini-ai/admin/screens/taxonomy/hooks/term-picker-dependencies.hooks";
import { useTermPicker } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-picker.hooks";
import { useWiredTermPicker } from "../taxonomy-wired.hooks";
import type { TermPickerPort } from "@jini-ai/admin/screens/taxonomy/hooks/term-picker-port.hooks";
import type { AdminTaxonomyWithTerms } from "@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types";
import { taxonomyHostKit } from "../taxonomy-host-ports";
import { ApiError } from "@/lib/admin-http/request";

/**
 * @file `useTermPicker` — `TermPicker`'s taxonomy list, its ticked set loaded from the content's own
 * terms (a post, page or collection entry — only the content ref differs), and its save
 * (assign the added ids, unassign the removed ones). Driven through `createFakeTermPickerPort`; one
 * wired case at the bottom proves the real client's three routes.
 *
 * `wrapper`: the read and the save go through `@jini-ai/ui/fetch-query`, which needs its provider.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A manually-resolved promise, for race tests — never a timer (WRITER-RULES). */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function mountWith(port: TermPickerPort, target = { contentType: "recipe", contentId: "e1" }) {
  const hook = renderHook(() => useTermPicker({ target, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe("loading the entry's terms", () => {
  it("starts loading, then shows the entry's own terms ticked and nothing to save", async () => {
    const port = createFakeTermPickerPort({ assigned: ["t1", "t2"] });
    const hook = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    expect(hook.result.current.loading).toBe(true);
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.selected).toEqual(new Set(["t1", "t2"]));
    expect(hook.result.current.dirty).toBe(false);
    expect(hook.result.current.error).toBeNull();
  });

  it("stays loading while the content's own terms are still being read, even once the list has landed", async () => {
    const pending = deferred<{ termIds: string[] }>();
    const port: TermPickerPort = { ...createFakeTermPickerPort({ taxonomies: [] }), assignedTerms: () => pending.promise };
    const { result } = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(result.current.hidden).toBe(true));
    expect(result.current.loading).toBe(true);
    act(() => pending.resolve({ termIds: [] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it("a failed read is reported with the load fallback (plain Error redacted)", async () => {
    const port = createFakeTermPickerPort({ loadError: new Error("read exploded") });
    const { result } = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(result.current.error).toBe("Failed to load categories & tags"));
  });
});

const GENRE: AdminTaxonomyWithTerms = {
  taxonomy: { id: "tax1", name: "Genre", hierarchical: false, status: "active", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 },
  terms: [{ id: "t1", taxonomyId: "tax1", parentId: null, name: "Fiction", status: "active", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 }],
};

describe("the taxonomy list and the tagged content", () => {
  it("lists every taxonomy with its terms and shows the box", async () => {
    const { result } = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE] }));
    expect(result.current.taxonomies).toEqual([GENRE]);
    expect(result.current.hidden).toBe(false);
  });

  it("hides the box once the list is known to be empty, not while it loads", async () => {
    const port = createFakeTermPickerPort();
    const hook = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    expect(hook.result.current.hidden).toBe(false);
    await waitFor(() => expect(hook.result.current.hidden).toBe(true));
  });

  it("a failed taxonomy list read is reported with the load fallback (plain Error redacted)", async () => {
    const port = createFakeTermPickerPort({ taxonomiesError: new Error("list exploded") });
    const { result } = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(result.current.error).toBe("Failed to load categories & tags"));
    expect(result.current.hidden).toBe(false);
  });

  it("when both reads fail, the content's own terms read is the one reported", async () => {
    // Distinct server messages (ApiError) keep the priority observable; plain Errors all redact.
    const port = createFakeTermPickerPort({ loadError: new ApiError({ message: "read exploded", status: 500 }), taxonomiesError: new ApiError({ message: "list exploded", status: 500 }) });
    const { result } = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("read exploded");
  });

  it("a failed save is reported in place of an earlier failed list read", async () => {
    const port = createFakeTermPickerPort({ taxonomiesError: new ApiError({ message: "list exploded", status: 500 }), saveError: new ApiError({ message: "server exploded", status: 500 }) });
    const { result } = renderHook(() => useTermPicker({ target: { contentType: "recipe", contentId: "e1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(result.current.error).toBe("list exploded"));
    act(() => result.current.toggle("t1"));
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.error).toBe("server exploded");
  });

  it("tags a post by its own content ref and names it a post", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const hook = renderHook(() => useTermPicker({ target: { contentType: "post", contentId: "p1" }, port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.subject).toBe("post");
    act(() => hook.result.current.toggle("t1"));
    await act(async () => {
      await hook.result.current.save();
    });
    expect(port.calls).toEqual([{ kind: "assign", contentType: "post", contentId: "p1", termIds: ["t1"] }]);
  });

  it("names a page a page and a collection entry an entry", async () => {
    const page = await mountWith(createFakeTermPickerPort(), { contentType: "page", contentId: "g1" });
    expect(page.result.current.subject).toBe("page");
    const entry = await mountWith(createFakeTermPickerPort());
    expect(entry.result.current.subject).toBe("entry");
  });

  it("speaks the admin locale", async () => {
    const port = createFakeTermPickerPort();
    const hook = renderHook(() => useTermPicker({ target: { contentType: "post", contentId: "p1" }, port, locale: "es", kit: taxonomyHostKit }), { wrapper });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.t("Save categories & tags")).toBe("Guardar categorías y etiquetas");
    act(() => hook.result.current.toggle("t1"));
    await act(async () => {
      await hook.result.current.save();
    });
    expect(hook.result.current.message).toBe("Categorías y etiquetas guardadas.");
  });
});

describe("toggle", () => {
  it("unticking a held term and ticking a new one both make it dirty; undoing both makes it clean", async () => {
    const { result } = await mountWith(createFakeTermPickerPort({ assigned: ["t1"] }));
    act(() => result.current.toggle("t1"));
    expect(result.current.selected).toEqual(new Set());
    expect(result.current.dirty).toBe(true);
    act(() => result.current.toggle("t2"));
    expect(result.current.selected).toEqual(new Set(["t2"]));
    act(() => result.current.toggle("t1"));
    act(() => result.current.toggle("t2"));
    expect(result.current.dirty).toBe(false);
  });
});

describe("save", () => {
  it("is a no-op with nothing changed", async () => {
    const port = createFakeTermPickerPort({ assigned: ["t1"] });
    const { result } = await mountWith(port);
    await act(async () => {
      await result.current.save();
    });
    expect(port.calls).toEqual([]);
  });

  it("assigns the added ids and unassigns the removed ones, then reads back clean", async () => {
    const port = createFakeTermPickerPort({ assigned: ["t1", "t2"] });
    const { result } = await mountWith(port);
    act(() => result.current.toggle("t1"));
    act(() => result.current.toggle("t3"));

    await act(async () => {
      await result.current.save();
    });

    expect(port.calls).toEqual([
      { kind: "assign", contentType: "recipe", contentId: "e1", termIds: ["t3"] },
      { kind: "unassign", contentType: "recipe", contentId: "e1", termIds: ["t1"] },
    ]);
    expect(result.current.message).toBe("Categories & tags saved.");
    await waitFor(() => expect(result.current.dirty).toBe(false));
    expect(result.current.selected).toEqual(new Set(["t2", "t3"]));
  });

  it("removing every term only unassigns", async () => {
    const port = createFakeTermPickerPort({ assigned: ["t1"] });
    const { result } = await mountWith(port);
    act(() => result.current.toggle("t1"));
    await act(async () => {
      await result.current.save();
    });
    expect(port.calls).toEqual([{ kind: "unassign", contentType: "recipe", contentId: "e1", termIds: ["t1"] }]);
  });

  it("on failure, reports the error and keeps the ticked set", async () => {
    const port = createFakeTermPickerPort({ saveError: new Error("server exploded") });
    const { result } = await mountWith(port);
    act(() => result.current.toggle("t1"));
    await act(async () => {
      await result.current.save();
    });
    // `describeApiError` returns a plain `Error`'s own `.message` verbatim.
    expect(result.current.error).toBe("Failed to save categories & tags");
    expect(result.current.message).toBeNull();
    expect(result.current.selected.has("t1")).toBe(true);
    expect(result.current.dirty).toBe(true);
  });

  it("a term ticked while Save is in flight stays ticked, as an unsaved change (M1)", async () => {
    const writes: string[][] = [];
    const inFlight = deferred<void>();
    let held: string[] = [];
    const port: TermPickerPort = {
      ...createFakeTermPickerPort(),
      listTaxonomies: async () => ({ items: [] }),
      assignedTerms: async () => ({ termIds: held }),
      assignTerms: async (input) => {
        writes.push(input.termIds);
        await inFlight.promise;
        held = [...held, ...input.termIds];
      },
      unassignTerms: async () => {},
    };
    const { result } = await mountWith(port);

    act(() => result.current.toggle("a"));
    act(() => {
      void result.current.save();
    });
    await waitFor(() => expect(result.current.saving).toBe(true));
    act(() => result.current.toggle("b"));
    inFlight.resolve();
    await waitFor(() => expect(result.current.saving).toBe(false));

    expect(writes).toEqual([["a"]]);
    await waitFor(() => expect(result.current.selected).toEqual(new Set(["a", "b"])));
    expect(result.current.dirty).toBe(true);
  });

  it("ticking after a save clears its message", async () => {
    const { result } = await mountWith(createFakeTermPickerPort());
    act(() => result.current.toggle("t1"));
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.message).not.toBeNull();
    act(() => result.current.toggle("t2"));
    expect(result.current.message).toBeNull();
  });
});

const TOPIC: AdminTaxonomyWithTerms = {
  taxonomy: { id: "tax2", name: "Topic", hierarchical: true, status: "active", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 },
  terms: [{ id: "c1", taxonomyId: "tax2", parentId: null, name: "News", status: "active", updatedAt: "2026-08-01T00:00:00.000Z", version: 1 }],
};
const EMPTY_TOPIC: AdminTaxonomyWithTerms = { taxonomy: { ...TOPIC.taxonomy, id: "tax3", name: "Section" }, terms: [] };

function key(value: string) {
  return { key: value, preventDefault: vi.fn() };
}

describe("adding a term by name", () => {
  it("a new name is created in that taxonomy through the create-term port, ticked, and saved with Save", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "  Mystery "));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(port.created).toEqual([{ taxonomyId: "tax1", name: "Mystery", parentId: undefined }]);
    expect(result.current.selected).toEqual(new Set(["fake-1"]));
    expect(result.current.dirty).toBe(true);
    expect(result.current.newTermName("tax1")).toBe("");
    // Created, but not yet on the content: that waits for Save, like every other tick.
    expect(port.calls).toEqual([]);
    await act(async () => {
      await result.current.save();
    });
    expect(port.calls).toEqual([{ kind: "assign", contentType: "recipe", contentId: "e1", termIds: ["fake-1"] }]);
  });

  it("a name that already exists (any case) ticks that term instead of creating a duplicate", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", " FICTION "));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(port.created).toEqual([]);
    expect(result.current.selected).toEqual(new Set(["t1"]));
    expect(result.current.newTermName("tax1")).toBe("");
  });

  it("re-adding an already-ticked term keeps it ticked (never unticks it)", async () => {
    const { result } = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE], assigned: ["t1"] }));
    act(() => result.current.setNewTermName("tax1", "fiction"));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(result.current.selected).toEqual(new Set(["t1"]));
    expect(result.current.dirty).toBe(false);
  });

  it("a tag box takes several comma-separated names at once, reusing the existing one", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery, fiction, ,mystery, Noir"));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(port.created.map((call) => call.name)).toEqual(["Mystery", "Noir"]);
    expect(result.current.selected).toEqual(new Set(["fake-1", "t1", "fake-2"]));
  });

  it("keeps the first created term ticked when the second name fails", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const create = vi.spyOn(port, "createTerm");
    create.mockImplementationOnce(async () => ({ term: { ...GENRE.terms[0], id: "new-first", name: "Mystery" } }));
    create.mockRejectedValueOnce(new Error("second create failed"));
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery, Noir"));
    await act(async () => { await result.current.addTerm("tax1"); });
    expect(create.mock.calls.map(([target]) => target)).toEqual([
      { taxonomyId: "tax1", name: "Mystery" }, { taxonomyId: "tax1", name: "Noir" },
    ]);
    expect(result.current.selected).toEqual(new Set(["new-first"]));
    expect(result.current.dirty).toBe(true);
    expect(result.current.newTermName("tax1")).toBe("Mystery, Noir");
    expect(result.current.createError("tax1")).toBe("Failed to create term");
  });

  it("re-reads the new content's assignments and resets its draft when the target changes", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const assigned = vi.spyOn(port, "assignedTerms").mockImplementation(async ({ contentId }) => ({ termIds: contentId === "p1" ? ["t1"] : ["t2"] }));
    const { result, rerender } = renderHook(({ contentId }) => useTermPicker({ target: { contentType: "post", contentId }, port, locale: "en", kit: taxonomyHostKit }), { initialProps: { contentId: "p1" }, wrapper });
    await waitFor(() => expect(result.current.selected).toEqual(new Set(["t1"])));
    act(() => result.current.toggle("unsaved"));
    rerender({ contentId: "p2" });
    await waitFor(() => expect(assigned).toHaveBeenCalledWith({ contentType: "post", contentId: "p2" }));
    await waitFor(() => expect(result.current.selected).toEqual(new Set(["t2"])));
    expect(result.current.dirty).toBe(false);
  });

  it("a blank name does nothing", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "   "));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(port.created).toEqual([]);
    expect(result.current.dirty).toBe(false);
  });

  it("Enter adds; a comma adds in a tag box but types normally in a category box", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE, TOPIC] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery"));
    const comma = key(",");
    await act(async () => {
      result.current.onNewTermKeyDown("tax1", comma);
    });
    await waitFor(() => expect(port.created.map((call) => call.name)).toEqual(["Mystery"]));
    expect(comma.preventDefault).toHaveBeenCalled();

    act(() => result.current.setAddOpen("tax2", true));
    act(() => result.current.setNewTermName("tax2", "Sports"));
    const categoryComma = key(",");
    act(() => result.current.onNewTermKeyDown("tax2", categoryComma));
    expect(categoryComma.preventDefault).not.toHaveBeenCalled();
    const enter = key("Enter");
    await act(async () => {
      result.current.onNewTermKeyDown("tax2", enter);
    });
    await waitFor(() => expect(port.created.map((call) => call.name)).toEqual(["Mystery", "Sports"]));
    expect(enter.preventDefault).toHaveBeenCalled();

    const other = key("a");
    act(() => result.current.onNewTermKeyDown("tax1", other));
    expect(other.preventDefault).not.toHaveBeenCalled();
  });

  it("a tag box and an empty taxonomy always show the input; a category box with terms shows it behind '+ Add term', which closes after an add", async () => {
    const { result } = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE, TOPIC, EMPTY_TOPIC] }));
    await waitFor(() => expect(result.current.canCreate).toBe(true));
    expect(result.current.showAddInput("tax1")).toBe(true);
    expect(result.current.showAddTrigger("tax1")).toBe(false);
    expect(result.current.showAddInput("tax3")).toBe(true);
    expect(result.current.showAddTrigger("tax3")).toBe(false);
    expect(result.current.showAddInput("tax2")).toBe(false);
    expect(result.current.showAddTrigger("tax2")).toBe(true);

    act(() => result.current.setAddOpen("tax2", true));
    expect(result.current.showAddInput("tax2")).toBe(true);
    expect(result.current.showAddTrigger("tax2")).toBe(false);
    act(() => result.current.setNewTermName("tax2", "Sports"));
    await act(async () => {
      await result.current.addTerm("tax2");
    });
    expect(result.current.showAddInput("tax2")).toBe(false);
    expect(result.current.showAddTrigger("tax2")).toBe(true);

    act(() => result.current.setAddOpen("tax2", true));
    act(() => result.current.onNewTermKeyDown("tax2", key("Escape")));
    expect(result.current.showAddInput("tax2")).toBe(false);
    act(() => result.current.onNewTermKeyDown("tax1", key("Escape")));
    expect(result.current.showAddInput("tax1")).toBe(true);
  });

  it("without the term-create permission, no add input or trigger shows anywhere", async () => {
    const { result } = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE, TOPIC, EMPTY_TOPIC], permissions: ["comments.read"] }));
    await waitFor(() => expect(result.current.taxonomies).toHaveLength(3));
    expect(result.current.canCreate).toBe(false);
    for (const id of ["tax1", "tax2", "tax3"]) {
      expect(result.current.showAddInput(id)).toBe(false);
      expect(result.current.showAddTrigger(id)).toBe(false);
    }
  });

  it("the create permission itself, or the owner wildcard, shows the inputs", async () => {
    const own = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE], permissions: ["admin.taxonomy.manage"] }));
    await waitFor(() => expect(own.result.current.canCreate).toBe(true));
    const owner = await mountWith(createFakeTermPickerPort({ taxonomies: [GENRE], permissions: ["*"] }));
    await waitFor(() => expect(owner.result.current.canCreate).toBe(true));
  });

  it("a failed create is reported on that taxonomy only, keeps the typed name, and ticks nothing", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE, TOPIC], createError: "create exploded" });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery"));
    await act(async () => {
      await result.current.addTerm("tax1");
    });
    expect(result.current.createError("tax1")).toBe("Failed to create term");
    expect(result.current.createError("tax2")).toBeNull();
    expect(result.current.newTermName("tax1")).toBe("Mystery");
    expect(result.current.dirty).toBe(false);
    act(() => result.current.setNewTermName("tax1", "Myst"));
    expect(result.current.createError("tax1")).toBeNull();
  });

  it("suggests that taxonomy's terms not ticked yet", async () => {
    const two: AdminTaxonomyWithTerms = { ...GENRE, terms: [...GENRE.terms, { ...GENRE.terms[0]!, id: "t2", name: "Poetry" }] };
    const { result } = await mountWith(createFakeTermPickerPort({ taxonomies: [two], assigned: ["t1"] }));
    await waitFor(() => expect(result.current.suggestions("tax1")).toEqual(["Poetry"]));
  });

  it("picking a suggestion ticks that existing term at once, clears the box, and creates nothing", async () => {
    const two: AdminTaxonomyWithTerms = { ...GENRE, terms: [...GENRE.terms, { ...GENRE.terms[0]!, id: "t2", name: "Poetry" }] };
    const port = createFakeTermPickerPort({ taxonomies: [two], assigned: ["t1"] });
    const { result } = await mountWith(port);
    await waitFor(() => expect(result.current.suggestions("tax1")).toEqual(["Poetry"]));
    act(() => result.current.setNewTermName("tax1", "Poe"));
    act(() => result.current.pickSuggestion("tax1", "Poetry"));
    expect(result.current.selected.has("t2")).toBe(true);
    expect(result.current.newTermName("tax1")).toBe("");
    expect(result.current.dirty).toBe(true);
    expect(result.current.suggestions("tax1")).toEqual([]);
  });
});

describe("term input edge cases", () => {
  it("keeps an unmatched suggestion as editable text without selecting or creating a term", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.pickSuggestion("tax1", "Not in the suggestions"));
    expect(result.current.newTermName("tax1")).toBe("Not in the suggestions");
    expect(result.current.selected).toEqual(new Set());
    expect(result.current.dirty).toBe(false);
    expect(port.created).toEqual([]);
  });

  it("treats a removed taxonomy as having no input, trigger, suggestions or creatable term", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    await waitFor(() => expect(result.current.canCreate).toBe(true));
    expect(result.current.showAddInput("removed")).toBe(false);
    expect(result.current.showAddTrigger("removed")).toBe(false);
    expect(result.current.suggestions("removed")).toEqual([]);
    act(() => result.current.pickSuggestion("removed", "Orphaned suggestion"));
    await act(async () => { await result.current.addTerm("removed"); await result.current.addTerm("tax1"); });
    expect(result.current.newTermName("removed")).toBe("Orphaned suggestion");
    expect(result.current.selected).toEqual(new Set());
    expect(port.created).toEqual([]);
    const comma = key(",");
    act(() => result.current.onNewTermKeyDown("removed", comma));
    expect(comma.preventDefault).not.toHaveBeenCalled();
  });

  it.each(["Enter", ","])("leaves an IME %s to the input method, then adds after composition ends", async (pressed) => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE] });
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery"));
    const composing = { ...key(pressed), nativeEvent: { isComposing: true } };
    act(() => result.current.onNewTermKeyDown("tax1", composing));
    expect(composing.preventDefault).not.toHaveBeenCalled();
    expect(result.current.newTermName("tax1")).toBe("Mystery");
    expect(port.created).toEqual([]);
    expect(result.current.selected).toEqual(new Set());
    const finished = { ...key(pressed), nativeEvent: { isComposing: false } };
    await act(async () => { result.current.onNewTermKeyDown("tax1", finished); });
    await waitFor(() => expect(result.current.selected).toEqual(new Set(["fake-1"])));
    expect(finished.preventDefault).toHaveBeenCalledTimes(1);
    expect(port.created).toEqual([{ taxonomyId: "tax1", name: "Mystery", parentId: undefined }]);
  });

  it("marks only the taxonomy with a pending create as busy and clears it after creation", async () => {
    const port = createFakeTermPickerPort({ taxonomies: [GENRE, TOPIC] });
    const create = port.createTerm;
    const pending = deferred<void>();
    port.createTerm = async (input, options) => { await pending.promise; return create(input, options); };
    const { result } = await mountWith(port);
    act(() => result.current.setNewTermName("tax1", "Mystery"));
    let adding!: Promise<void>;
    act(() => { adding = result.current.addTerm("tax1"); });
    await waitFor(() => expect(result.current.creating("tax1")).toBe(true));
    expect(result.current.creating("tax2")).toBe(false);
    expect(result.current.createError("tax1")).toBeNull();
    await act(async () => { pending.resolve(); await adding; });
    expect(result.current.creating("tax1")).toBe(false);
    expect(result.current.selected).toEqual(new Set(["fake-1"]));
    expect(result.current.newTermName("tax1")).toBe("");
  });
});

describe("useWiredTermPicker (real client)", () => {
  let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

  beforeEach(() => {
    fetchMock = vi.fn();
    // `useAdminLocale()`'s own settings read is answered outside `fetchMock`'s queue.
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
        return Promise.resolve(jsonResponse({ data: [] }));
      }
      return fetchMock(url, init);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the taxonomy list and assigned-terms, then saves through assign-terms and unassign-terms", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/admin/v1/auth/me") return jsonResponse({ effectivePermissions: ["admin.taxonomy.manage"] });
      if (String(url).includes("/assigned-terms")) return jsonResponse({ termIds: ["t1"] });
      if (init?.method === "POST") return new Response(null, { status: 204 });
      return jsonResponse({ items: [GENRE] });
    });
    const { result } = renderHook(() => useWiredTermPicker({ contentType: "post", contentId: "p1" }), { wrapper });
    await waitFor(() => expect(result.current.selected).toEqual(new Set(["t1"])));
    await waitFor(() => expect(result.current.taxonomies).toEqual([GENRE]));
    await waitFor(() => expect(result.current.canCreate).toBe(true));
    const reads = fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/api\/admin\/v1/, ""));
    expect(reads).toEqual(expect.arrayContaining(["/auth/me", "/taxonomy", "/taxonomy/assigned-terms?contentType=post&contentId=p1"]));

    act(() => result.current.toggle("t1"));
    act(() => result.current.toggle("t2"));
    await act(async () => {
      await result.current.save();
    });

    const writes = fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
      .map(([url, init]) => [String(url).replace(/^.*\/taxonomy\//, ""), JSON.parse(String((init as RequestInit).body))]);
    expect(writes).toEqual([
      ["assign-terms", { contentType: "post", contentId: "p1", termIds: ["t2"] }],
      ["unassign-terms", { contentType: "post", contentId: "p1", termIds: ["t1"] }],
    ]);
  });
  it("creates a trimmed term through the real taxonomy client after checking permissions", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/v1/auth/me") return jsonResponse({ effectivePermissions: ["admin.taxonomy.manage"] });
      if (url.includes("/assigned-terms")) return jsonResponse({ termIds: [] });
      if (url === "/api/admin/v1/taxonomy/tax1/terms" && init?.method === "POST") return jsonResponse({ term: { ...GENRE.terms[0], id: "new-term", name: "Mystery" } });
      if (url === "/api/admin/v1/taxonomy") return jsonResponse({ items: [GENRE] });
      throw new Error(`Unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useWiredTermPicker({ contentType: "post", contentId: "p1" }), { wrapper });
    await waitFor(() => expect(result.current.canCreate).toBe(true));
    await waitFor(() => expect(result.current.taxonomies).toEqual([GENRE]));
    act(() => result.current.setNewTermName("tax1", "  Mystery  "));
    await act(async () => { await result.current.addTerm("tax1"); });
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/api/admin/v1/taxonomy/tax1/terms");
    expect(JSON.parse(String(writes[0][1].body))).toEqual({ name: "Mystery" });
    expect(result.current.selected).toEqual(new Set(["new-term"]));
  });

});
