import { render, screen, within } from "@/__tests__/render-with-jini-kits";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminTaxonomyWithTerms, AdminTerm } from "@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useTaxonomyRowMenu } from "@jini-ai/admin/screens/taxonomy/TaxonomyRowMenu.hooks";
import { useWiredMergeTermSection, useWiredNewTaxonomyForm, useWiredNewTermForm, useWiredTermDetailPanel } from "../taxonomy-wired.hooks";
import { Taxonomy } from "../TaxonomyScreen";
import type { TaxonomyController } from "@jini-ai/admin/screens/taxonomy/hooks/use-taxonomy.hooks";

/**
 * @file `Taxonomy` — markup-only assertions driven through the injectable `useTaxonomyHook` seam
 * (same convention `Roles.tsx`/`Posts.tsx` use). `NewTaxonomyForm`, `NewTermForm`,
 * `MergeTermSection`, and `TermDetailPanel` are unexported locals of `Taxonomy.tsx` — they cannot
 * be imported and tested in isolation — but none of their own hooks fetch on mount (only state
 * resets in a `useEffect`), so rendering them through `<Taxonomy>` with a stubbed top-level
 * controller exercises their real markup/state without needing to mock `fetch` for anything that
 * does not actually submit a form.
 *
 * `FetchQueryProvider` wraps every render below (2026-08-12, `@jini-ai/ui/fetch-query` migration): only the
 * top-level `useTaxonomy` is stubbed via `useTaxonomyHook` — `NewTaxonomyForm`/`NewTermForm`/
 * `MergeTermSection`/`TermDetailPanel` still compose their OWN real `useWiredX` hooks (no injected
 * seam of their own in these tests), each now backed by `useFetchQuery`/`useFetchMutation`, which
 * throw without a `FetchQueryProvider` ancestor. `main.tsx` provides this in production; here it is
 * one `FetchQueryProvider` per render, matching `redirects`'s own hook tests.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function taxonomyMeta(overrides: Partial<AdminTaxonomyWithTerms["taxonomy"]> = {}) {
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

function baseController(overrides: Partial<TaxonomyController> = {}): TaxonomyController {
  return {
    copyHtmlEmbed: vi.fn(),
    copyFeedback: null,
    taxonomies: [],
    error: null,
    selectedTermId: null,
    setSelectedTermId: vi.fn(),
    selected: null,
    load: vi.fn(),
    formOpen: false,
    setFormOpen: vi.fn(),
    // Explicit `null`/`false` defaults matter here, not just `undefined` — both `ConfirmDialog`s
    // gate `open` on `pending… !== null` (see `Taxonomy.tsx`), and `undefined !== null` is `true`,
    // so an omitted field here would render BOTH delete-confirm dialogs open by default in every
    // test using this helper (caught live: it turned a single `getByRole("button", {name:
    // /cancel/i})` query into a "found 3 elements" failure across the whole suite, not just the
    // one test that asserts on it).
    pendingDeleteTerm: null,
    requestDeleteTerm: vi.fn(),
    deleteTermBusy: false,
    deleteTermBlocked: null,
    confirmDeleteTerm: vi.fn(),
    pendingDeleteTaxonomy: null,
    requestDeleteTaxonomy: vi.fn(),
    deleteTaxonomyBusy: false,
    deleteTaxonomyBlocked: null,
    confirmDeleteTaxonomy: vi.fn(),
    // Identity `t` — matches what this screen got from a real, unmocked `useAdminLocale()` call
    // before this hook's own `useWiredX` i18n pass (defaults to "en", and TAXONOMY_DICT has no
    // "en" entries, so every lookup already fell through to `?? key`), so every existing
    // literal-English-string assertion below stays valid unchanged.
    t: (key: string) => key,
    ...overrides,
  };
}

function renderTaxonomy(overrides: Partial<TaxonomyController> = {}) {
  const controller = baseController(overrides);
  render(
    <FetchQueryProvider>
      <Taxonomy useTaxonomyHook={() => controller} />
    </FetchQueryProvider>
  );
  return controller;
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `Taxonomy` now also reads `core.language.locale` (via `useAdminLocale`) to translate its own
  // chrome — a real `fetch` call this file's tests never queued for. Routed here, ahead of
  // `fetchMock`, so it never consumes a slot from the `mockResolvedValueOnce` sequence the
  // "real hook, mocked fetch" tests below still queue on `fetchMock` itself unchanged. An empty
  // settings response resolves `loadLanguage()` to `DEFAULT_LOCALE` ("en"), matching every
  // assertion below.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/settings/effective")) {
      return Promise.resolve(jsonResponse({ data: [] }));
    }
    return fetchMock(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("passes the injected hooks to forms, selected term, merge and row menus", async () => {
  const selected = term();
  const group = { taxonomy: taxonomyMeta(), terms: [selected, term({ id: "t2", name: "Other" })] };
  const controller = baseController({ taxonomies: [group], formOpen: true, selected: { taxonomy: group, term: selected } });
  const hooks = {
    useNewTermFormHook: vi.fn(useWiredNewTermForm),
    useNewTaxonomyFormHook: vi.fn(useWiredNewTaxonomyForm),
    useMergeTermSectionHook: vi.fn(useWiredMergeTermSection),
    useTermDetailPanelHook: vi.fn(useWiredTermDetailPanel),
    useTaxonomyRowMenuHook: vi.fn(useTaxonomyRowMenu),
  };
  render(<FetchQueryProvider><Taxonomy useTaxonomyHook={() => controller} {...hooks} /></FetchQueryProvider>);
  await userEvent.setup().click(screen.getByRole("button", { name: /\+ add term/i }));
  for (const hook of Object.values(hooks)) expect(hook).toHaveBeenCalled();
});

describe("loading and error states", () => {
  it("shows a loading notice while taxonomies is null", () => {
    renderTaxonomy({ taxonomies: null });
    expect(screen.getByText(/loading taxonomies/i)).toBeInTheDocument();
  });

  it("shows only the error notice, not the screen, when error is set and taxonomies never loaded", () => {
    renderTaxonomy({ taxonomies: null, error: "failed to load taxonomies" });
    expect(screen.getByText("failed to load taxonomies")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /categories & tags/i })).not.toBeInTheDocument();
  });

  it("shows an error banner above an already-loaded screen, not a full blank", () => {
    const t = term();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    renderTaxonomy({ taxonomies: [group], error: "failed to create term" });
    expect(screen.getByText("failed to create term")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /categories & tags/i })).toBeInTheDocument();
  });
});

describe("term list rendering", () => {
  it("renders 'No terms yet' for an empty group instead of an empty list", () => {
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    expect(screen.getByText("No terms yet.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("indents a hierarchical child term further than its parent via termDepth", () => {
    const parent = term({ id: "p", name: "Parent", parentId: null });
    const child = term({ id: "c", name: "Child", parentId: "p" });
    const grandchild = term({ id: "g", name: "Grandchild", parentId: "c" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [parent, child, grandchild] };
    renderTaxonomy({ taxonomies: [group] });

    const list = within(screen.getByRole("list"));
    const parentRow = list.getByText("Parent").closest("li");
    const childRow = list.getByText("Child").closest("li");
    expect(parentRow).not.toHaveStyle({ marginLeft: "1.1rem" });
    expect(childRow).toHaveStyle({ marginLeft: "1.1rem" });
    expect(list.getByText("Grandchild").closest("li")).toHaveStyle({ marginLeft: "2.2rem" });
  });

  it("gives a hierarchical child term an accessible 'subcategory of X' label", () => {
    const parent = term({ id: "p", name: "Parent", parentId: null });
    const child = term({ id: "c", name: "Child", parentId: "p" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [parent, child] };
    renderTaxonomy({ taxonomies: [group] });

    expect(screen.getByLabelText("Child, subcategory of Parent")).toBeInTheDocument();
  });

  it("does not add depth or a subcategory label for a flat (non-hierarchical) taxonomy", () => {
    // Same parentId shape, but hierarchical: false — depth must stay 0 for every row.
    const parent = term({ id: "p", name: "Parent", parentId: null });
    const child = term({ id: "c", name: "Child", parentId: "p" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [parent, child] };
    renderTaxonomy({ taxonomies: [group] });

    const childRow = within(screen.getByRole("list")).getByText("Child").closest("li");
    expect(childRow).not.toHaveStyle({ marginLeft: "1.1rem" });
    expect(screen.queryByLabelText(/subcategory of/i)).not.toBeInTheDocument();
  });
});

describe("term selection", () => {
  // Regression (accessibility audit): this row used to be `role="listitem"` with `aria-selected`
  // set on it — but `aria-selected` is only defined for `option`/`row`/`gridcell`/`tab`/`treeitem`
  // -family roles, so it was silently dropped for both a real screen reader and any
  // accessibility-tree-driven agent (`getAllByRole("listitem", { selected: true })` throws
  // `"aria-selected" is not supported on role "listitem"` — proven live before this fix). The old
  // assertion here only ever checked the raw attribute string was present in the markup, which
  // passed regardless. Asserted now via `getByRole`'s own `current` filter — what a consumer
  // actually queries — against the row's real role (`button`, matching its actual Tab/Enter/Space
  // keyboard contract) and state (`aria-current`, the correct global "current item" attribute).
  it("marks the selected row as the current item, exposed through a real accessible role and state", () => {
    const t = term({ id: "t1", name: "Selected Term" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    renderTaxonomy({ taxonomies: [group], selectedTermId: "t1" });

    const row = screen.getByRole("button", { name: "Selected Term", current: true });
    expect(row).toHaveClass("is-selected");
    expect(screen.queryByRole("button", { name: "Selected Term", current: false })).not.toBeInTheDocument();
  });

  it("clicking a row calls setSelectedTermId with that term's id", async () => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Click Me" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByText("Click Me"));
    expect(controller.setSelectedTermId).toHaveBeenCalledWith("t1");
  });

  it.each([["Enter", "{Enter}"], ["Space", " "]])("Tab reaches a row and %s selects it without the default browser action", async (_name, key) => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Keyboard Row" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    const row = screen.getByText("Keyboard Row").closest("li") as HTMLElement;
    for (let tabs = 0; tabs < 12 && document.activeElement !== row; tabs += 1) {
      await user.tab();
    }
    expect(row).toHaveFocus();
    const defaultPrevented: boolean[] = [];
    const observeKey = (event: KeyboardEvent) => defaultPrevented.push(event.defaultPrevented);
    document.addEventListener("keydown", observeKey);
    try {
      await user.keyboard(key);
    } finally {
      document.removeEventListener("keydown", observeKey);
    }
    expect(controller.setSelectedTermId).toHaveBeenCalledWith("t1");
    expect(controller.setSelectedTermId).toHaveBeenCalledTimes(1);
    expect(defaultPrevented).toEqual([true]);
  });
});

describe("term detail panel", () => {
  it("is absent when nothing is selected", () => {
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [term()] };
    renderTaxonomy({ taxonomies: [group] });
    expect(screen.queryByRole("heading", { level: 2, name: "Term" })).not.toBeInTheDocument();
  });

  it("renders status/parent/version once a term is selected", () => {
    const parent = term({ id: "p", name: "Parent Cat", parentId: null });
    const child = term({ id: "c", name: "Child Cat", parentId: "p", status: "active", version: 4 });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [parent, child] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: child } });

    const heading = screen.getByRole("heading", { level: 2, name: "Child Cat" });
    const grid = within(heading.closest(".jini-settings-detail-panel")!.querySelector(".jini-settings-layer-grid") as HTMLElement);
    expect(heading).toBeInTheDocument();
    expect(grid.getByText("Parent Cat")).toBeInTheDocument();
    expect(grid.getByText("4")).toBeInTheDocument();
  });

  it("shows a plain dash for a top-level (parentless) selected term", () => {
    const t = term({ id: "t1", name: "Top Level", parentId: null });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: t } });

    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("merge section visibility (otherMergeTargets)", () => {
  it("does not render the merge section when the selected term's taxonomy has no other terms", () => {
    const only = term({ id: "only", name: "Only Term" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [only] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: only } });

    expect(screen.queryByText(/merge into another term/i)).not.toBeInTheDocument();
  });

  it("renders the merge section, offering every OTHER term, when at least one other term exists", () => {
    const a = term({ id: "a", name: "Term A" });
    const b = term({ id: "b", name: "Term B" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [a, b] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: a } });

    expect(screen.getByText(/merge into another term/i)).toBeInTheDocument();
    const select = screen.getByLabelText(/merge into/i) as HTMLSelectElement;
    const optionLabels = Array.from(select.options).map((o) => o.textContent);
    expect(optionLabels).toContain("Term B");
    expect(optionLabels).not.toContain("Term A");
  });
});

describe("merge wizard steps (real useMergeTermSection, mocked fetch) — MergeIdleStep/MergePlannedStep/MergeConfirmedStep", () => {
  it("walks idle -> planned -> confirmed, rendering each step's own markup, not just the idle one", async () => {
    const user = userEvent.setup();
    const a = term({ id: "a", name: "Term A" });
    const b = term({ id: "b", name: "Term B" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [a, b] };
    const controller = renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: a } });

    // Idle step (MergeIdleStep): choose a target, Plan merge.
    await user.selectOptions(screen.getByLabelText(/merge into/i), "b");
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ planId: "plan1", planHash: "hash1", details: { overlappingContentCount: 3 } })
    );
    await user.click(screen.getByRole("button", { name: /plan merge/i }));

    // Planned step (MergePlannedStep): the plan's own copy, not the idle select, is now on screen.
    expect(await screen.findByText(/3 overlapping content assignment/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/merge into/i)).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(jsonResponse({ confirmationToken: "tok1" }));
    await user.click(screen.getByRole("button", { name: /confirm merge/i }));

    // Confirmed step (MergeConfirmedStep): its own irreversible-warning copy and Execute button.
    expect(await screen.findByText(/executing merges the terms now/i)).toBeInTheDocument();
    const executeButton = screen.getByRole("button", { name: /execute merge/i });
    expect(executeButton).toHaveClass("jini-btn-danger");

    fetchMock.mockResolvedValueOnce(jsonResponse({ mergedCount: 3 }));
    await user.click(executeButton);

    // onMerged fires -> Taxonomy clears selectedTermId and reloads (stubbed setSelectedTermId/load).
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(controller.setSelectedTermId).toHaveBeenCalledWith(null);
      expect(controller.load).toHaveBeenCalledTimes(1);
    });
  });
});

describe("new-term form's collapsed resting state (web-design pass, 2026-08-05)", () => {
  it("starts collapsed behind an 'Add term' trigger, not the form itself", () => {
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    expect(screen.getByRole("button", { name: /\+ add term/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/new term in/i)).not.toBeInTheDocument();
  });

  it("opens the real form on click — real useNewTermForm state, not the stubbed top-level controller", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /\+ add term/i }));

    expect(screen.getByLabelText(/new term in/i)).toBeInTheDocument();
  });
});

describe("new-term form's hierarchical parent select", () => {
  it("omits the parent select for a flat taxonomy", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));
    expect(screen.queryByLabelText(/parent term/i)).not.toBeInTheDocument();
  });

  it("shows a parent select for a hierarchical taxonomy", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [term()] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));
    expect(screen.getByLabelText(/parent term/i)).toBeInTheDocument();
  });
});

describe("new-taxonomy form's collapsed resting state (web-design pass, 2026-08-05)", () => {
  it("D-32: an empty taxonomy list has the shared empty card", () => {
    renderTaxonomy({ taxonomies: [] });
    expect(screen.getByRole("status")).toHaveTextContent("No taxonomies yet");
    expect(screen.getByText("No taxonomies yet").closest(".jini-card")).not.toBeNull();
  });
  it("starts collapsed behind a 'New taxonomy' page-actions button, not the form itself", () => {
    renderTaxonomy({ taxonomies: [] });
    expect(screen.getByRole("button", { name: /^new taxonomy$/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^new taxonomy$/i)).not.toBeInTheDocument();
  });

  it("clicking the header button calls the stubbed controller's setFormOpen (real toggle covered by use-taxonomy.unit.test.ts)", async () => {
    const user = userEvent.setup();
    const controller = renderTaxonomy({ taxonomies: [] });
    await user.click(screen.getByRole("button", { name: /^new taxonomy$/i }));
    expect(controller.setFormOpen).toHaveBeenCalledTimes(1);
    const update = vi.mocked(controller.setFormOpen).mock.calls[0]![0];
    const next = (previous: boolean) => typeof update === "function" ? update(previous) : update;
    expect(next(false)).toBe(true);
    expect(next(true)).toBe(false);
  });

  it("renders the form and a 'Cancel' header button once formOpen is true", () => {
    renderTaxonomy({ taxonomies: [], formOpen: true });
    expect(screen.getByLabelText(/^new taxonomy$/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^cancel$/i })).toBeInTheDocument();
  });
});

describe("delete UI — RowMenu + ConfirmDialog (web-design pass, 2026-08-05)", () => {
  it("a term row's RowMenu offers exactly 'Delete term', which calls requestDeleteTerm with that term", async () => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /actions for term "breakfast"/i }));
    expect(screen.getByRole("menuitem", { name: "Delete term" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Delete term" }));

    expect(controller.requestDeleteTerm).toHaveBeenCalledWith(t);
  });

  it("opening a term's RowMenu and picking its action does NOT also select the row (stopPropagation)", async () => {
    // Regression test for the exact bug this screen is the first in the app to risk: a `RowMenu`
    // nested inside a click-to-select `<li>`. Without the wrapping `stopPropagation`, opening the
    // menu — or picking an item from it — would ALSO fire the row's own `onClick` and select it.
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /actions for term "breakfast"/i }));
    await user.click(screen.getByRole("menuitem", { name: "Delete term" }));

    expect(controller.setSelectedTermId).not.toHaveBeenCalled();
  });

  it.each([["Enter", "{Enter}"], ["Space", " "]])("keyboard %s opens a term's RowMenu and chooses its action without selecting the row", async (_name, key) => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });
    const trigger = screen.getByRole("button", { name: /actions for term "breakfast"/i });
    for (let tabs = 0; tabs < 12 && document.activeElement !== trigger; tabs += 1) {
      await user.tab();
    }
    expect(trigger).toHaveFocus();
    await user.keyboard(key);
    expect(controller.setSelectedTermId).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "Delete term" })).toHaveFocus();
    await user.keyboard(key);
    expect(controller.requestDeleteTerm).toHaveBeenCalledWith(t);
    expect(controller.setSelectedTermId).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("a taxonomy group's RowMenu offers exactly 'Delete taxonomy', which calls requestDeleteTaxonomy with that taxonomy", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ name: "Category" }), terms: [] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /actions for taxonomy "category"/i }));
    expect(screen.getByRole("menuitem", { name: "Delete taxonomy" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Delete taxonomy" }));

    expect(controller.requestDeleteTaxonomy).toHaveBeenCalledWith(group.taxonomy);
  });

  it("the term ConfirmDialog is closed by default and opens (naming the term) once pendingDeleteTerm is set", () => {
    const t = term({ name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const { rerender } = render(
      <FetchQueryProvider>
        <Taxonomy useTaxonomyHook={() => baseController({ taxonomies: [group] })} />
      </FetchQueryProvider>
    );
    // Both dialogs share the "Move to trash?" title and stay mounted regardless of `open` (see
    // `ConfirmDialog`'s own doc comment) — and the term dialog's body renders `null` while nothing
    // is pending, so neither title nor body text can locate it here. Its `agentHandle=
    // "taxonomy-delete-term"` (`Taxonomy.tsx`) is unconditional instead — `data-agent-element` is
    // published on its actions regardless of `open`, per `ConfirmDialog`'s own doc comment.
    const closedDialog = document.querySelector('[data-agent-element="taxonomy-delete-term-confirm"]')!.closest("dialog")!;
    expect(closedDialog.hasAttribute("open")).toBe(false);

    rerender(
      <FetchQueryProvider>
        <Taxonomy useTaxonomyHook={() => baseController({ taxonomies: [group], pendingDeleteTerm: t })} />
      </FetchQueryProvider>
    );
    const openDialog = document.querySelector('[data-agent-element="taxonomy-delete-term-confirm"]')!.closest("dialog")!;
    expect(openDialog.hasAttribute("open")).toBe(true);
    expect(within(openDialog).getByRole("heading", { name: "Move to trash?" })).toBeInTheDocument();
    expect(within(openDialog).getByText('Move "Breakfast" to trash?')).toBeInTheDocument();
  });

  it("confirming the term dialog calls confirmDeleteTerm; canceling calls requestDeleteTerm(null)", async () => {
    const user = userEvent.setup();
    const t = term({ name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group], pendingDeleteTerm: t });

    const dialog = screen.getByText('Move "Breakfast" to trash?').closest("dialog")!;
    await user.click(within(dialog).getByRole("button", { name: /^move to trash$/i }));
    expect(controller.confirmDeleteTerm).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
    expect(controller.requestDeleteTerm).toHaveBeenCalledWith(null);
  });

  it("the taxonomy ConfirmDialog is closed by default and opens (naming the taxonomy) once pendingDeleteTaxonomy is set", () => {
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ name: "Category" }), terms: [] };
    const { rerender } = render(
      <FetchQueryProvider>
        <Taxonomy useTaxonomyHook={() => baseController({ taxonomies: [group] })} />
      </FetchQueryProvider>
    );
    const closedDialog = document.querySelector('[data-agent-element="taxonomy-delete-taxonomy-confirm"]')!.closest("dialog")!;
    expect(closedDialog.hasAttribute("open")).toBe(false);

    rerender(
      <FetchQueryProvider>
        <Taxonomy useTaxonomyHook={() => baseController({ taxonomies: [group], pendingDeleteTaxonomy: group.taxonomy })} />
      </FetchQueryProvider>
    );
    const openDialog = document.querySelector('[data-agent-element="taxonomy-delete-taxonomy-confirm"]')!.closest("dialog")!;
    expect(openDialog.hasAttribute("open")).toBe(true);
    expect(within(openDialog).getByRole("heading", { name: "Move to trash?" })).toBeInTheDocument();
    expect(within(openDialog).getByText('Move "Category" and its terms to trash?')).toBeInTheDocument();
  });

  it("confirming the taxonomy dialog calls confirmDeleteTaxonomy; canceling calls requestDeleteTaxonomy(null)", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ name: "Category" }), terms: [] };
    const controller = renderTaxonomy({ taxonomies: [group], pendingDeleteTaxonomy: group.taxonomy });

    const dialog = screen.getByText('Move "Category" and its terms to trash?').closest("dialog")!;
    await user.click(within(dialog).getByRole("button", { name: /^move to trash$/i }));
    expect(controller.confirmDeleteTaxonomy).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
    expect(controller.requestDeleteTaxonomy).toHaveBeenCalledWith(null);
  });

  it.each(["term", "taxonomy"] as const)("the %s delete confirm button disables only for its own busy flag and prevents another submission", async (busy) => {
    const user = userEvent.setup();
    const t = term({ name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({
      taxonomies: [group],
      pendingDeleteTerm: t,
      pendingDeleteTaxonomy: group.taxonomy,
      deleteTermBusy: busy === "term",
      deleteTaxonomyBusy: busy === "taxonomy",
    });

    const termDialog = screen.getByText('Move "Breakfast" to trash?').closest("dialog")!;
    const taxonomyDialog = screen.getByText('Move "Category" and its terms to trash?').closest("dialog")!;
    const termConfirm = within(termDialog).getByRole("button", { name: /^move to trash$/i });
    const taxonomyConfirm = within(taxonomyDialog).getByRole("button", { name: /^move to trash$/i });
    const busyConfirm = busy === "term" ? termConfirm : taxonomyConfirm;
    const idleConfirm = busy === "term" ? taxonomyConfirm : termConfirm;
    expect(busyConfirm).toBeDisabled();
    expect(idleConfirm).toBeEnabled();
    await user.click(busyConfirm);
    await user.click(busyConfirm);
    expect(controller.confirmDeleteTerm).not.toHaveBeenCalled();
    expect(controller.confirmDeleteTaxonomy).not.toHaveBeenCalled();
  });

  it("shows the blocked-delete reason for the specific term that was refused, naming the remedy — not a silent disabled control", () => {
    const t = term({ id: "t1", name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    renderTaxonomy({
      taxonomies: [group],
      deleteTermBlocked: {
        termId: "t1",
        state: { code: "TERM_HAS_CHILDREN", count: 2, message: "This term has 2 sub-terms. Move them under another parent or delete them first." },
      },
    });

    expect(
      screen.getByText(/can't delete "breakfast": this term has 2 sub-terms\./i)
    ).toBeInTheDocument();
  });

  it("does not show a blocked-delete notice for a group whose term was NOT the one refused", () => {
    const t1 = term({ id: "t1", name: "Breakfast" });
    const t2 = term({ id: "t2", name: "Lunch" });
    const groupA: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax1", name: "Category" }), terms: [t1] };
    const groupB: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax2", name: "Tag" }), terms: [t2] };
    renderTaxonomy({
      taxonomies: [groupA, groupB],
      deleteTermBlocked: { termId: "t2", state: { code: "TERM_HAS_CHILDREN", count: 1, message: "blocked" } },
    });

    expect(screen.queryByText(/can't delete "breakfast"/i)).not.toBeInTheDocument();
    expect(screen.getByText(/can't delete "lunch"/i)).toBeInTheDocument();
  });

  // Taxonomies have no blocked-delete case at all (`registry.ts` registers a `blocker` for `term`
  // only) — `deleteTaxonomyBlocked`'s `state.code` is typed to the same `DeleteBlockedState` as the
  // term case (`"TERM_HAS_CHILDREN"` only), so there is no longer a valid state to seed here. The
  // old "shows the blocked-delete reason for a refused taxonomy delete" test is deleted rather than
  // adapted — see the T8b handoff.
});

describe("creating a taxonomy end to end (real hook, mocked fetch)", () => {
  it("submits name+hierarchical and reloads the list via the injected load()", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ taxonomy: taxonomyMeta({ id: "new", name: "New Taxonomy" }) })
    );
    const load = vi.fn();
    // `formOpen: true` — the stubbed top-level controller isn't stateful, so the header toggle
    // button's own click (see the "collapsed resting state" tests above) can't reveal the form
    // here; starting it open is how every other test in this file exercises a form whose
    // visibility is driven by the (stubbed) top-level controller rather than a real hook.
    renderTaxonomy({ taxonomies: [], load, formOpen: true });

    await user.type(screen.getByLabelText(/^new taxonomy$/i), "New Taxonomy");
    await user.click(screen.getByRole("button", { name: /^create taxonomy$/i }));

    await screen.findByRole("button", { name: /^create taxonomy$/i });
    expect(load).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toEqual({ name: "New Taxonomy", hierarchical: false });
  });
});

// Delete term/taxonomy (web-design pass, 2026-08-05) — markup-only assertions: `confirmDeleteTerm`/
// `confirmDeleteTaxonomy`'s own branches (success/blocked/failure) are covered against the real
// hook in `use-taxonomy.unit.test.ts`; what's asserted here is that the row/group menu items reach
// the right `request…` call, that opening a row's menu does not ALSO select the row (the
// `stopPropagation` this file's header comment calls out), and that a blocked reason renders
// scoped to the right group.
describe("delete term via RowMenu + ConfirmDialog", () => {
  it("picking 'Delete term' from a row's menu calls requestDeleteTerm with that term, not setSelectedTermId", async () => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Doomed Term" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /actions for term "doomed term"/i }));
    await user.click(screen.getByRole("menuitem", { name: /^delete term$/i }));

    expect(controller.requestDeleteTerm).toHaveBeenCalledWith(t);
    // The regression this file's header comment names: without `stopPropagation` on the trigger's
    // wrapper, opening/using the row menu also bubbles to the `<li>`'s own click-to-select handler.
    expect(controller.setSelectedTermId).not.toHaveBeenCalled();
  });

  it("renders the confirm dialog open, wired to confirmDeleteTerm/requestDeleteTerm(null), once pendingDeleteTerm is set", async () => {
    const user = userEvent.setup();
    const t = term({ id: "t1", name: "Doomed Term" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [t] };
    const controller = renderTaxonomy({ taxonomies: [group], pendingDeleteTerm: t });

    // Both dialogs share the "Move to trash?" heading and stay mounted regardless of `open` (see
    // `ConfirmDialog`'s own doc comment) — scope to the term dialog via its own body text.
    const dialog = screen.getByText('Move "Doomed Term" to trash?').closest("dialog")!;
    expect(within(dialog).getByRole("heading", { name: "Move to trash?" })).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: /^move to trash$/i }));
    expect(controller.confirmDeleteTerm).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
    expect(controller.requestDeleteTerm).toHaveBeenCalledWith(null);
  });

  it("shows the blocked-delete reason scoped to the group whose term was refused, naming the remedy and count", () => {
    const t = term({ id: "t1", name: "Blocked Term" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax1", name: "Category" }), terms: [t] };
    const other: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax2", name: "Topic" }), terms: [] };
    renderTaxonomy({
      taxonomies: [group, other],
      deleteTermBlocked: {
        termId: "t1",
        state: { code: "TERM_HAS_CHILDREN", count: 2, message: "This term has 2 sub-terms. Move them under another parent or delete them first." },
      },
    });

    const notice = screen.getByText(/this term has 2 sub-terms/i);
    expect(notice.closest(".jini-settings-namespace-group")).toHaveTextContent("Category");
    // Never a silent disabled control — the message names the count and the remedy.
    expect(notice).toHaveTextContent("2");
    expect(notice).toHaveTextContent(/move them under another parent/i);
  });
});

describe("delete taxonomy via RowMenu + ConfirmDialog", () => {
  it("picking 'Delete taxonomy' from the group's menu calls requestDeleteTaxonomy with that taxonomy", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax1", name: "Category" }), terms: [] };
    const controller = renderTaxonomy({ taxonomies: [group] });

    await user.click(screen.getByRole("button", { name: /actions for taxonomy "category"/i }));
    await user.click(screen.getByRole("menuitem", { name: /^delete taxonomy$/i }));

    expect(controller.requestDeleteTaxonomy).toHaveBeenCalledWith(group.taxonomy);
  });

  // Taxonomies have no blocked-delete case at all (`registry.ts` registers a `blocker` for `term`
  // only) — `deleteTaxonomyBlocked`'s `state.code` is typed to the same `DeleteBlockedState` as the
  // term case (`"TERM_HAS_CHILDREN"` only), so there is no longer a valid state to seed here. The
  // old "shows the blocked-delete reason scoped to the refused taxonomy's own group..." test is
  // deleted rather than adapted — see the T8b handoff.
});

/** A fetch reply the test settles itself, so a request can be held in flight and then released. */
function deferredResponse() {
  let settle!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

// Code-health pass (2026-10-20): the inner forms' own field handlers and status lines, driven through
// their real hooks with a mocked fetch (same convention as the merge-wizard tests above).
describe("new-term form fields and status (real useNewTermForm, mocked fetch)", () => {
  it("keeps what is typed in the name input", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));

    await user.type(screen.getByLabelText(/new term in/i), "Breakfast");

    expect(screen.getByLabelText(/new term in/i)).toHaveValue("Breakfast");
  });

  it("keeps the parent chosen in a hierarchical taxonomy's parent select", async () => {
    const user = userEvent.setup();
    const parent = term({ id: "p1", name: "Meals" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [parent] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));

    await user.selectOptions(screen.getByLabelText(/parent term/i), "p1");

    expect(screen.getByLabelText(/parent term/i)).toHaveValue("p1");
  });

  it("Cancel collapses the form back to its '+ Add term' trigger", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));

    await user.click(screen.getByRole("button", { name: /^cancel$/i }));

    expect(screen.queryByLabelText(/new term in/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\+ add term/i })).toBeInTheDocument();
  });

  it("submitting an empty name shows the required-name alert without calling the API", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));

    await user.click(screen.getByRole("button", { name: /^add term$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent("Name is required.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("labels and disables the submit button 'Saving…' while the create is in flight", async () => {
    const user = userEvent.setup();
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: false }), terms: [] };
    const reply = deferredResponse();
    fetchMock.mockReturnValueOnce(reply.promise);
    renderTaxonomy({ taxonomies: [group] });
    await user.click(screen.getByRole("button", { name: /\+ add term/i }));
    await user.type(screen.getByLabelText(/new term in/i), "Breakfast");

    await user.click(screen.getByRole("button", { name: /^add term$/i }));

    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    reply.settle(jsonResponse({ term: term({ id: "new", name: "Breakfast" }) }));
    expect(await screen.findByRole("button", { name: /\+ add term/i })).toBeInTheDocument();
  });
});

describe("new-taxonomy form status (real useNewTaxonomyForm)", () => {
  it("submitting an empty name shows the required-name alert without calling the API", async () => {
    const user = userEvent.setup();
    renderTaxonomy({ taxonomies: [], formOpen: true });

    await user.click(screen.getByRole("button", { name: /^create taxonomy$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent("Name is required.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("merge section error (real useMergeTermSection, mocked fetch)", () => {
  it("shows the API's refusal message when planning the merge fails", async () => {
    const user = userEvent.setup();
    const a = term({ id: "a", name: "Term A" });
    const b = term({ id: "b", name: "Term B" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [a, b] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: a } });
    await user.selectOptions(screen.getByLabelText(/merge into/i), "b");
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "cycle detected" }, 409));

    await user.click(screen.getByRole("button", { name: /plan merge/i }));

    expect(await screen.findByText("cycle detected")).toHaveClass("jini-save-error");
  });
});

describe("term detail panel rename (real useTermDetailPanel, mocked fetch)", () => {
  function renderSelected() {
    const selectedTerm = term({ id: "t1", name: "Breakfast" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [selectedTerm] };
    const controller = renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: selectedTerm } });
    return controller;
  }

  it("shows the raw parent id when the parent is not among the taxonomy's terms", () => {
    const orphan = term({ id: "c1", name: "Orphan", parentId: "missing-parent" });
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ hierarchical: true }), terms: [orphan] };
    renderTaxonomy({ taxonomies: [group], selected: { taxonomy: group, term: orphan } });

    const panel = screen.getByRole("heading", { level: 2, name: "Orphan" }).closest(".jini-settings-detail-panel") as HTMLElement;
    expect(within(panel).getByText("missing-parent")).toBeInTheDocument();
  });

  it("keeps what is typed in the rename input", async () => {
    const user = userEvent.setup();
    renderSelected();

    await user.clear(screen.getByLabelText(/^rename$/i));
    await user.type(screen.getByLabelText(/^rename$/i), "Brunch");

    expect(screen.getByLabelText(/^rename$/i)).toHaveValue("Brunch");
  });

  it("labels and disables Save 'Saving…' while the rename is in flight", async () => {
    const user = userEvent.setup();
    const reply = deferredResponse();
    fetchMock.mockReturnValueOnce(reply.promise);
    renderSelected();
    await user.clear(screen.getByLabelText(/^rename$/i));
    await user.type(screen.getByLabelText(/^rename$/i), "Brunch");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    reply.settle(jsonResponse({ term: term({ id: "t1", name: "Brunch", version: 2 }) }));
    expect(await screen.findByText("Renamed.")).toBeInTheDocument();
  });

  it("shows 'Renamed.' and reloads the list once the rename lands", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ term: term({ id: "t1", name: "Brunch", version: 2 }) }));
    const controller = renderSelected();
    await user.clear(screen.getByLabelText(/^rename$/i));
    await user.type(screen.getByLabelText(/^rename$/i), "Brunch");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByText("Renamed.")).toHaveClass("jini-save-ok");
    expect(controller.load).toHaveBeenCalledTimes(1);
  });

  it("shows the API's refusal message when the rename fails", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "name already taken" }, 409));
    renderSelected();
    await user.clear(screen.getByLabelText(/^rename$/i));
    await user.type(screen.getByLabelText(/^rename$/i), "Brunch");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByText("name already taken")).toHaveClass("jini-save-error");
  });
});

describe("blocked taxonomy delete notice", () => {
  // `useTaxonomy` still sets `deleteTaxonomyBlocked` when the delete route answers with a typed
  // refusal (`use-taxonomy.hooks.ts`'s `requestDelete` path), so the group-scoped notice stays
  // reachable from the controller even though no server blocker exists for taxonomies today.
  it("shows the refusal reason inside the refused taxonomy's own group only", () => {
    const groupA: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax1", name: "Category" }), terms: [] };
    const groupB: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta({ id: "tax2", name: "Tag" }), terms: [] };
    renderTaxonomy({
      taxonomies: [groupA, groupB],
      deleteTaxonomyBlocked: { taxonomyId: "tax2", state: { code: "TERM_HAS_CHILDREN", count: 1, message: "Move its terms first." } },
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(`Can't delete "Tag": Move its terms first.`);
    expect(alert.closest("section")).toHaveTextContent("Tag");
    expect(alert.closest("section")).not.toHaveTextContent("Category");
  });
});

describe("copy-embed feedback", () => {
  it("announces the copy result as a status line above the list", () => {
    const group: AdminTaxonomyWithTerms = { taxonomy: taxonomyMeta(), terms: [] };
    renderTaxonomy({ taxonomies: [group], copyFeedback: "HTML embed copied." });

    expect(screen.getByText("HTML embed copied.")).toHaveAttribute("role", "status");
  });

  it("shows no status line when there is no copy result", () => {
    renderTaxonomy({ taxonomies: [{ taxonomy: taxonomyMeta(), terms: [] }] });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
