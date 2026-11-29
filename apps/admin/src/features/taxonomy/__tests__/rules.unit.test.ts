import { describe, expect, it } from "vitest";

import type { AdminTaxonomy, AdminTaxonomyWithTerms, AdminTerm } from "@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types";
import { ApiError } from "@/lib/admin-http/request";
import { termDepth, otherMergeTargets, findSelectedTerm, describeDeleteBlocked, describeTrashError, splitTermNames, findTermByName, visibleTaxonomyError, termListView, TERM_PICKER_COLLAPSED_COUNT, TERM_PICKER_MAX_SHOWN } from "@jini-ai/admin/screens/taxonomy/rules";
import { taxonomyHostKit } from "../taxonomy-host-ports";

/**
 * @file Pure logic for `features/taxonomy/rules.ts`.
 *
 * `termDepth` carries the only defensive branch in this module (the 32-deep cycle bound) — it is
 * asserted directly with an artificial parent cycle, not just at realistic depths, since a
 * server-side guarantee this comment explicitly says it "never trusts blindly" is exactly the kind
 * of assumption a real bug would violate.
 */

function term(overrides: Partial<AdminTerm> = {}): AdminTerm {
  return {
    id: "t1",
    taxonomyId: "tax1",
    parentId: null,
    name: "Term",
    status: "active",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

describe("termDepth", () => {
  it("is 0 for a term with no parent", () => {
    const t = term({ id: "a", parentId: null });
    expect(termDepth({ term: t, byId: new Map([["a", t]]) })).toBe(0);
  });

  it("is 1 for a term one level under a top-level parent", () => {
    const parent = term({ id: "a", parentId: null });
    const child = term({ id: "b", parentId: "a" });
    const byId = new Map([["a", parent], ["b", child]]);
    expect(termDepth({ term: child, byId })).toBe(1);
  });

  it("walks a multi-level chain to the correct depth", () => {
    const a = term({ id: "a", parentId: null });
    const b = term({ id: "b", parentId: "a" });
    const c = term({ id: "c", parentId: "b" });
    const d = term({ id: "d", parentId: "c" });
    const byId = new Map([["a", a], ["b", b], ["c", c], ["d", d]]);
    expect(termDepth({ term: d, byId })).toBe(3);
  });

  it("stops at a dangling parentId not present in byId, without throwing", () => {
    const orphan = term({ id: "x", parentId: "missing-parent" });
    expect(termDepth({ term: orphan, byId: new Map([["x", orphan]]) })).toBe(1);
  });

  it("terminates instead of looping forever on a parentId cycle", () => {
    const a = term({ id: "a", parentId: "b" });
    const b = term({ id: "b", parentId: "a" });
    const byId = new Map([["a", a], ["b", b]]);
    // A 2-node cycle would spin forever without the visited-set guard; it must return a finite
    // number, and the guard trips on revisiting "a" or "b" long before the 32-deep bound would.
    expect(termDepth({ term: a, byId })).toBeLessThan(32);
    expect(Number.isFinite(termDepth({ term: a, byId }))).toBe(true);
    expect(termDepth({ term: a, byId })).toBe(2);
  });

  it("stops a 40-link acyclic chain when the defensive bound of 32 is exceeded", () => {
    const terms = Array.from({ length: 41 }, (_, i) => term({ id: `t${i}`, parentId: i === 0 ? null : `t${i - 1}` }));
    const byId = new Map(terms.map((t) => [t.id, t]));
    // Characterize today's depth > 32 guard: one final link is counted before stopping.
    expect(termDepth({ term: terms[40], byId })).toBe(33);
  });
});

function taxonomyMeta(overrides: Partial<AdminTaxonomy> = {}): AdminTaxonomy {
  return {
    id: "tax1",
    name: "Category",
    hierarchical: false,
    status: "active",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

describe("otherMergeTargets", () => {
  const t1 = term({ id: "t1", name: "One" });
  const t2 = term({ id: "t2", name: "Two" });
  const t3 = term({ id: "t3", name: "Three" });
  const taxonomy: AdminTaxonomyWithTerms = {
    taxonomy: taxonomyMeta(),
    terms: [t1, t2, t3],
  };

  it("excludes exactly the given term id, keeping the rest in order", () => {
    expect(otherMergeTargets({ taxonomy, excludeTermId: "t2" })).toEqual([t1, t3]);
  });

  it("returns every term unchanged when the excluded id matches none", () => {
    expect(otherMergeTargets({ taxonomy, excludeTermId: "does-not-exist" })).toEqual([t1, t2, t3]);
  });

  it("returns an empty array for a taxonomy with a single term once that term is excluded", () => {
    const single: AdminTaxonomyWithTerms = { ...taxonomy, terms: [t1] };
    expect(otherMergeTargets({ taxonomy: single, excludeTermId: "t1" })).toEqual([]);
  });

  it("returns an empty array for a taxonomy with no terms at all", () => {
    const empty: AdminTaxonomyWithTerms = { ...taxonomy, terms: [] };
    expect(otherMergeTargets({ taxonomy: empty, excludeTermId: "anything" })).toEqual([]);
  });
});

describe("findSelectedTerm", () => {
  const t1 = term({ id: "t1", name: "One" });
  const t2 = term({ id: "t2", name: "Two" });
  const group1: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "g1", name: "Category" }), terms: [t1] };
  const group2: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "g2", name: "Tag" }), terms: [t2] };

  it("returns null when taxonomies is null", () => {
    expect(findSelectedTerm({ taxonomies: null, selectedTermId: "t1" })).toBeNull();
  });

  it("returns null when selectedTermId is null", () => {
    expect(findSelectedTerm({ taxonomies: [group1, group2], selectedTermId: null })).toBeNull();
  });

  it("finds a term in the first group", () => {
    expect(findSelectedTerm({ taxonomies: [group1, group2], selectedTermId: "t1" })).toEqual({ taxonomy: group1, term: t1 });
  });

  it("finds a term in a later group after scanning past the first", () => {
    expect(findSelectedTerm({ taxonomies: [group1, group2], selectedTermId: "t2" })).toEqual({ taxonomy: group2, term: t2 });
  });

  it("returns null when no group contains a matching term", () => {
    expect(findSelectedTerm({ taxonomies: [group1, group2], selectedTermId: "does-not-exist" })).toBeNull();
  });

  it("returns null for an empty taxonomies array", () => {
    expect(findSelectedTerm({ taxonomies: [], selectedTermId: "t1" })).toBeNull();
  });
});

describe("describeDeleteBlocked", () => {
  it("returns null for a plain Error (network failure, etc.) — not an ApiError at all", () => {
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e: new Error("network down") })).toBeNull();
  });

  it("returns null for a non-Error thrown value", () => {
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e: "boom" })).toBeNull();
  });

  it("returns null for an ApiError whose code isn't TERM_HAS_CHILDREN", () => {
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e: new ApiError({ message: "not found", status: 404 }, { code: "TERM_NOT_FOUND", body: {} }) })).toBeNull();
  });

  it("returns null for an ApiError with no code at all", () => {
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e: new ApiError({ message: "server exploded", status: 500 }) })).toBeNull();
  });

  // Owner ruling (T8b, 2026-09-21): content/term assignments no longer block a delete at all — a
  // term or taxonomy can be trashed while still assigned, hidden until restored. Only a term with
  // sub-terms still refuses, and a plain assignment code (now nothing sends it, but a defensive
  // check regardless) must fall through to null, not a stale blocked state.
  it("returns null for the retired TERM_HAS_ASSIGNMENTS code — assignments no longer block a delete", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_ASSIGNMENTS", body: { assignedCount: 3 } });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })).toBeNull();
  });

  it("returns null for the retired TAXONOMY_HAS_ASSIGNMENTS code — taxonomies have no blocked case at all", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TAXONOMY_HAS_ASSIGNMENTS", body: { assignedCount: 2 } });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })).toBeNull();
  });

  it("TERM_HAS_CHILDREN: reads count and names the reparent-first remedy", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_CHILDREN", body: { count: 4 } });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })).toEqual({
      code: "TERM_HAS_CHILDREN",
      count: 4,
      message: "This term has 4 sub-terms. Move them under another parent or delete them first.",
    });
  });

  it("TERM_HAS_CHILDREN: singular count reads 'sub-term', not 'sub-terms'", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_CHILDREN", body: { count: 1 } });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })?.message).toBe(
      "This term has 1 sub-term. Move them under another parent or delete them first."
    );
  });

  it("defaults count to 0 (not a crash) when the 409 body omits its count field", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_CHILDREN", body: {} });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })?.count).toBe(0);
  });

  it("defaults count to 0 when the body is entirely absent", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_CHILDREN" });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })?.count).toBe(0);
  });

  it("ignores a non-number count value rather than interpolating it raw", () => {
    const e = new ApiError({ message: "blocked", status: 409 }, { code: "TERM_HAS_CHILDREN", body: { count: "many" } });
    expect(describeDeleteBlocked({ errors: taxonomyHostKit, e })?.count).toBe(0);
  });
});

describe("describeTrashError", () => {
  it("returns no message and alreadyGone: false for no error at all", () => {
    expect(describeTrashError({ errors: taxonomyHostKit, e: null, fallback: "failed to delete" })).toEqual({ alreadyGone: false, message: null });
  });

  it("404: alreadyGone true, no message — a quiet refetch, not a banner", () => {
    const e = new ApiError({ message: "not found", status: 404 }, { code: "NOT_FOUND", body: {} });
    expect(describeTrashError({ errors: taxonomyHostKit, e, fallback: "failed to delete" })).toEqual({ alreadyGone: true, message: null });
  });

  it("409 TRASH_VERSION_CHANGED: names the reload-and-retry remedy, not the generic fallback", () => {
    const e = new ApiError({ message: "changed", status: 409 }, { code: "TRASH_VERSION_CHANGED", body: {} });
    expect(describeTrashError({ errors: taxonomyHostKit, e, fallback: "failed to delete" })).toEqual({
      alreadyGone: false,
      message: "This item changed since you loaded it. Reload and try again.",
    });
  });

  it("falls back to describeApiError's generic message for anything else", () => {
    const e = new ApiError({ message: "server exploded", status: 500 }, { code: undefined, body: {} });
    expect(describeTrashError({ errors: taxonomyHostKit, e, fallback: "failed to delete" })).toEqual({ alreadyGone: false, message: "server exploded" });
  });

  // Pre-existing defect fixed in passing (T8b2, 2026-09-21): the old version of this test asserted
  // `describeTrashError({ errors: taxonomyHostKit, ew Error(""), fallback)` returns the fallback text, but `describeApiError`
  // (lib/api.ts) only substitutes the fallback for an `ApiError` with an empty `message` (`e.message
  // || fallback`) — a plain `Error` always surfaces its own `.message` unconditionally (`e
  // instanceof Error ? e.message : fallback`), even when that message is `""`. The assertion was
  // simply wrong for the code it was testing; split into the two real behaviors below rather than
  // patched to expect `""`, since a passing-but-misleading test name is worse than two accurate ones.
  // Inverted 2026-11-29 (owner decision 1, f4b1a253): a plain Error's message is internal detail,
  // so describeApiError substitutes the fallback rather than showing it.
  it("shows the fallback, not a plain Error's own message — describeApiError redacts non-ApiErrors", () => {
    expect(describeTrashError({ errors: taxonomyHostKit, e: new Error("Failed to fetch"), fallback: "failed to delete" })).toEqual({
      alreadyGone: false,
      message: "failed to delete",
    });
  });

  it("falls back to the given fallback text when the ApiError itself carries no message", () => {
    const e = new ApiError({ message: "", status: 500 }, { code: undefined, body: {} });
    expect(describeTrashError({ errors: taxonomyHostKit, e, fallback: "failed to delete" })).toEqual({
      alreadyGone: false,
      message: "failed to delete",
    });
  });
});

describe("visibleTaxonomyError", () => {
  const base = {
    deleteTermBlocked: false,
    deleteTermError: null,
    deleteTermFallback: "Could not delete term.",
    deleteTaxonomyBlocked: false,
    deleteTaxonomyError: null,
    deleteTaxonomyFallback: "Could not delete taxonomy.",
    listError: null,
    listFallback: "Could not load taxonomies.",
  };

  it("skips a term delete that has no message (no error, or already gone) and shows the taxonomy delete failure", () => {
    // Server refusals (ApiError) keep their own words; a plain Error would be redacted (f4b1a253).
    expect(visibleTaxonomyError({ errors: taxonomyHostKit, ...base, deleteTaxonomyError: new ApiError({ message: "taxonomy locked", status: 409 }) })).toBe("taxonomy locked");
    expect(visibleTaxonomyError({ errors: taxonomyHostKit,
      ...base,
      deleteTermError: new ApiError({ message: "gone", status: 404 }, { code: "NOT_FOUND" }),
      deleteTaxonomyError: new ApiError({ message: "taxonomy locked", status: 409 }),
    })).toBe("taxonomy locked");
  });

  it("prefers a term delete failure over the taxonomy one and the list read", () => {
    expect(visibleTaxonomyError({ errors: taxonomyHostKit,
      ...base,
      // Distinct server messages keep the priority observable (plain Errors would all redact).
      deleteTermError: new ApiError({ message: "term in use", status: 409 }),
      deleteTaxonomyError: new ApiError({ message: "taxonomy locked", status: 409 }),
      listError: new ApiError({ message: "list down", status: 503 }),
    })).toBe("term in use");
  });

  it("ignores blocked deletes (shown in their own slot) and falls through to the list error, else nothing", () => {
    expect(visibleTaxonomyError({ errors: taxonomyHostKit,
      ...base,
      deleteTermBlocked: true,
      deleteTermError: new Error("term in use"),
      deleteTaxonomyBlocked: true,
      deleteTaxonomyError: new Error("taxonomy locked"),
      listError: new Error("list down"),
    })).toBe("Could not load taxonomies.");
    expect(visibleTaxonomyError({ errors: taxonomyHostKit, ...base })).toBeNull();
  });
});

describe("splitTermNames", () => {
  it("a tag box splits on commas, trims, drops blanks and case-insensitive repeats", () => {
    expect(splitTermNames({ text: " Noir, , noir,Crime ,", hierarchical: false })).toEqual(["Noir", "Crime"]);
  });

  it("a category box takes the whole text as one name", () => {
    expect(splitTermNames({ text: " Arts, Crafts ", hierarchical: true })).toEqual(["Arts, Crafts"]);
    expect(splitTermNames({ text: "   ", hierarchical: true })).toEqual([]);
  });
});

describe("findTermByName", () => {
  const terms = [{ id: "t1", taxonomyId: "tax1", parentId: null, name: "Fiction ", status: "active", updatedAt: "", version: 1 }] as AdminTerm[];

  it("matches ignoring case and surrounding spaces", () => {
    expect(findTermByName({ terms, name: " fICTION" })?.id).toBe("t1");
  });

  it("is undefined for a name no term has", () => {
    expect(findTermByName({ terms, name: "Fict" })).toBeUndefined();
  });
});

describe("termListView", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => term({ id: `t${i}`, name: `Tag ${i}` }));
  const none = new Set<string>();
  const ids = (terms: AdminTerm[]) => terms.map((t) => t.id);

  it("shows every term, with no toggle and no search, when the row fits", () => {
    const view = termListView({ terms: many(TERM_PICKER_COLLAPSED_COUNT), pinned: none, selected: none, expanded: false, query: "" });
    expect(view.shown).toHaveLength(TERM_PICKER_COLLAPSED_COUNT);
    expect(view.canToggle).toBe(false);
    expect(view.searchable).toBe(false);
  });

  it("folds a long row to the first few, offering the toggle", () => {
    const view = termListView({ terms: many(50), pinned: none, selected: none, expanded: false, query: "" });
    expect(ids(view.shown)).toEqual(ids(many(TERM_PICKER_COLLAPSED_COUNT)));
    expect(view.canToggle).toBe(true);
  });

  it("expanded, reveals up to the cap and offers search past it", () => {
    const view = termListView({ terms: many(250), pinned: none, selected: none, expanded: true, query: "" });
    expect(view.shown).toHaveLength(TERM_PICKER_MAX_SHOWN);
    expect(view.canToggle).toBe(true);
    expect(view.searchable).toBe(true);
  });

  it("leads with the pinned (ticked) terms, keeping the total at the limit", () => {
    const terms = many(50);
    const pinned = new Set(["t40", "t45"]);
    const view = termListView({ terms, pinned, selected: pinned, expanded: false, query: "" });
    expect(ids(view.shown).slice(0, 3)).toEqual(["t40", "t45", "t0"]);
    expect(view.shown).toHaveLength(TERM_PICKER_COLLAPSED_COUNT);
  });

  it("never hides a ticked term — pinned ones past the cap, and live ticks past the limit", () => {
    const terms = many(250);
    const pinned = new Set(ids(terms).slice(0, 120));
    const selected = new Set([...pinned, "t200"]);
    const view = termListView({ terms, pinned, selected, expanded: true, query: "" });
    expect(view.shown).toHaveLength(121);
    expect(ids(view.shown).at(-1)).toBe("t200");
  });

  it("filters the unticked terms by name, ignoring case, but keeps ticked ones", () => {
    const terms = [term({ id: "a", name: "Apple" }), term({ id: "b", name: "Banana" }), term({ id: "c", name: "Cherry" })];
    const view = termListView({ terms, pinned: new Set(["c"]), selected: new Set(["b", "c"]), expanded: false, query: " APP " });
    expect(ids(view.shown)).toEqual(["c", "a", "b"]);
  });

  it("offers no toggle when the pinned terms alone fill the folded row and nothing else matches", () => {
    const terms = many(30);
    const pinned = new Set(ids(terms).slice(0, 25));
    const view = termListView({ terms, pinned, selected: pinned, expanded: false, query: "zzz" });
    expect(view.shown).toHaveLength(25);
    expect(view.canToggle).toBe(false);
  });
});
