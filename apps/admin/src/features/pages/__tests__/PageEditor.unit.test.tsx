import { useTabBarKeyboard } from "@jini-ai/ui/tab-strip";
import { useThemePreviewFrame } from "@/features/themes/hooks/use-theme-preview-refresh.hooks";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { publishThemePreviewRefresh } from "../../themes/theme-preview-refresh";
import { PageEditor } from "../PageEditor";
import type { PageEditorController } from "@jini-ai/admin/pages/hooks/use-page-editor.hooks";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { ApiError } from "@/lib/admin-http/request";
import { PAGE_PREVIEW_IFRAME_SANDBOX } from "@jini-ai/admin/pages/page-editor-rules";

const requiredPageEditorHooks = {
  useTabBarKeyboardHook: useTabBarKeyboard,
  useThemePreviewFrameHook: useThemePreviewFrame,
  usePreviewEmbedIds: () => [],
};

// The shared Categories & Tags box reads its own taxonomy list and terms; stubbed to echo its
// content ref so this file's fetch queue and assertions stay about the editor itself (its own
// branches: `features/taxonomy/__tests__/TermPicker.unit.test.tsx`).
vi.mock("@jini-ai/admin/screens/taxonomy/TermPicker", () => ({
  TermPicker: (props: { contentType: string; contentId: string }) => (
    <div data-testid="term-picker">{`${props.contentType}/${props.contentId}`}</div>
  ),
}));

// The external GrapesJS runtime needs a browser; keep its mount boundary observable here.
vi.mock("@jini-ai/canvas/adapters/grapesjs", async (importOriginal) => ({
  ...await importOriginal<typeof import("@jini-ai/canvas/adapters/grapesjs")>(),
  InteractiveHtmlEditor: () => <div data-testid="interactive-editor" />,
}));

/**
 * @file `PageEditor` had no test of any kind before this pass (see the note this corrects in
 * `features/pages/README.md`, which claims "There is no PageEditor" — it is live-wired in
 * `panels.tsx:120` for `/admin/pages/{id}`). These are characterisation tests, written ahead of the
 * complexity-ceiling refactor, documenting what the component currently does — including the parts
 * that look like they could be bugs (e.g. the "view live" link is built from the *working-copy* slug,
 * not the last-saved one) rather than what it should do. Drives the component directly through its
 * `usePageEditorHook` DI seam (the same convention `PostEditor.tsx`'s `usePostEditorHook` and
 * `Pages.tsx`'s `usePagesHook` use) rather than mocking `fetch`, since the seam already exists and
 * this suite is about `PageEditor`'s own rendering/wiring, not `usePageEditor`'s internals.
 *
 * The back-link tests observe `event.defaultPrevented` via a same-tick `document` listener (added
 * after React's own) rather than letting an un-prevented `<a href>` click's default action run to
 * completion — jsdom has no real navigation to perform in this standalone render and logs "Not
 * implemented: navigation to another Document" otherwise, exactly the console noise
 * `apps/admin/INFO.md`'s test guidance says to avoid. Same idiom as `MenuEditor.unit.test.tsx`'s
 * `watchDefaultPrevented`.
 */

/** See file header. */
function watchDefaultPrevented(): { result: () => boolean | null } {
  let observed: boolean | null = null;
  document.addEventListener(
    "click",
    (e) => {
      observed = e.defaultPrevented;
      e.preventDefault();
    },
    { once: true }
  );
  return { result: () => observed };
}

const BASE_PAGE: AdminPost = {
  id: "pg1",
  workspaceId: "w1",
  kind: "page",
  title: "About",
  slug: "about",
  bodyJson: {},
  bodyFormat: "html",
  bodyHtml: "<p>Hello</p>",
  status: "draft",
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
};

function controller(overrides: Partial<PageEditorController> = {}): PageEditorController {
  // `draftHtml` defaults to whatever `html` resolves to (own override or the base default) rather
  // than a fixed literal — same passthrough the real hook's initial `prettifyHtml(html)` gives, so a
  // test that overrides `html` alone (without also overriding `draftHtml`) still sees the HTML tab
  // show that same value, matching pre-refactor behavior.
  const html = overrides.html ?? "<p>Hello</p>";
  const page = overrides.page ?? BASE_PAGE;
  const templateChoice = overrides.templateChoice ?? null;
  return {
    page,
    error: null,
    message: null,
    title: "About",
    setTitle: vi.fn(),
    slug: "about",
    setSlug: vi.fn(),
    status: "draft",
    setStatus: vi.fn(),
    templateChoice,
    setTemplateChoice: vi.fn(),
    availableTemplates: [],
    // "View Template" parity with `PostEditor.tsx` (2026-09-24) — `null`/`false` defaults so every
    // pre-existing test in this file (written before these fields existed) keeps seeing a disabled
    // button and a closed modal; the dedicated describe block below overrides them.
    activeThemeId: null,
    activeThemeTier: null,
    activeThemeApiVersion: undefined,
    showTemplateModal: false,
    onViewTemplateClick: vi.fn(),
    onCloseTemplateModal: vi.fn(),
    html,
    setHtml: vi.fn(),
    draftHtml: html,
    setDraftHtml: vi.fn(),
    // Per-tab scroll memory (2026-09-16) — callback refs/handlers, same "a `vi.fn()` stand-in is
    // fine, nothing here asserts on calls into it" reasoning `frameRef` above already documents.
    htmlTextareaRef: vi.fn(),
    onHtmlScroll: vi.fn(),
    onPreviewFrameLoad: vi.fn(),
    view: "preview",
    setView: vi.fn(),
    device: "desktop",
    setDevice: vi.fn(),
    previewExpanded: false,
    togglePreviewExpanded: vi.fn(),
    // Callback ref — `usePageEditor`'s real `frameRef` is `setFrameNode`, not a `RefObject` (see
    // `use-page-editor.hooks.ts`'s measuring-effect comment). A `vi.fn()` is a fine stand-in here:
    // `PagePreview`'s `<div ref={frameRef}>` just needs something callable to attach, and none of
    // these characterisation tests assert on calls into it.
    frameRef: vi.fn(),
    paneWidth: 880,
    saving: false,
    t: (key) => key,
    dirty: false,
    contentDirty: false,
    // Defaults to the SAME shape `defaultPageEditorPort.templatePreviewUrl` produces (the real
    // `api.templatePreviewUrl`), so the pre-existing characterization tests below — written when
    // `PagePreviewFrame` called `api.templatePreviewUrl` itself — still see realistic URLs without
    // restating that logic. A test proving the seam itself overrides this with a value the real `api`
    // could never produce (see "the preview iframe's src comes from the injected controller" below).
    templatePreviewUrl: page ? postsApi.templatePreviewUrl({ id: page.id, templateChoice }) : "",
    previewFormRef: vi.fn(),
    previewFormTarget: page ? `page-preview-pending-${page.id}` : "",
    // Settled-with-no-styling by default: the Interactive tab then mounts a real GrapesJS editor
    // exactly as it did before canvas styling existed, so no test here has to wait on a theme fetch.
    canvasStyling: { status: "ready", styling: {} },
    save: vi.fn(),
    saveConflict: null,
    saveOverwritingConflict: vi.fn(),
    dismissSaveConflict: vi.fn(),
    remove: vi.fn(),
    confirmingDelete: false,
    setConfirmingDelete: vi.fn(),
    onSave: vi.fn(),
    confirmingUnchangedSave: false,
    onUnchangedSaveConfirm: vi.fn(),
    onUnchangedSaveCancel: vi.fn(),
    deleting: false,
    // Hook behavior is covered in use-page-editor.unit.test.ts; these spies also prove
    // that the component delegates the click to its controller.
    confirmLeave: vi.fn(() => true),
    onBackLinkClick: vi.fn(async () => {}),
    recoverableDraft: null,
    restoreRecoveredDraft: vi.fn(),
    discardRecoveredDraft: vi.fn(),
    // Stale basis (2026-09-06). `null` is "autosave is healthy", so the notice never renders in the
    // pre-existing tests here — its own suite below overrides it.
    autosaveStaleBasis: null,
    // Content refresh (2026-09-16). `null` is required, not merely defaulted to it: an override
    // object missing this key entirely reads as `undefined !== null`, which would render the
    // external-change notice in EVERY pre-existing test above — see this feature's plan doc for why
    // this line is called out explicitly.
    pendingExternalVersion: null,
    loadExternalChange: vi.fn(),
    dismissExternalChange: vi.fn(),
    contentRevision: 0,
    // Bug A / interactive-bugs plan Slice A3 — no pre-existing test drives the Interactive surface's
    // placeholder card, so an inert stub is enough; a test that needs a real descriptor overrides it.
    embedPlaceholderDescriber: () => undefined,
    onRequestEditHtml: async () => {},
    onInteractiveSourceError: () => {},
    // Interactive flush (2026-09-23 plan) — `usePageEditor`'s ref onto `<InteractiveHtmlEditor>`. No
    // pre-existing test here drives it; `PageEditor.interactive-flush.unit.test.tsx` overrides it to
    // prove `PageEditorPane` wires it onto the real component.
    interactiveEditorRef: { current: null },
    setHtmlFromCanvas: vi.fn(),
    ...overrides,
  };
}

function renderEditor(overrides: Partial<PageEditorController> = {}) {
  const ctrl = controller(overrides);
  const usePageEditorHook = () => ctrl;
  const utils = render(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={usePageEditorHook} />);
  return { ctrl, ...utils };
}

/**
 * "View Template" eye button (2026-09-24) — Pages' own instance of the affordance `PostEditor.tsx`
 * has carried since 2026-08-10 (`PostEditor.unit.test.tsx`'s "the View Template button is disabled
 * once 'No template chosen' is selected"/"clicking View Template opens the read-only modal" tests,
 * which this mirrors), now that both editors share `ViewTemplateButton`/`TemplateSourceModal`
 * (`components/TemplateSource/`). `BASE_PAGE.bodyFormat` is already `"html"`, the one format the
 * template picker (and this button) render for at all.
 */
describe("View Template button and modal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Jini 0.7.48 shows the button only when the page uses a named template (a theme default that
  // resolves to a real file counts), so there is nothing to disable for these two choices.
  it("shows no View Template button when no template is chosen and the theme ships no page shell", () => {
    renderEditor({ availableTemplates: ["pages-sidebar.html"], templateChoice: null });
    expect(templateSelect()).toHaveDisplayValue("Theme default");
    expect(screen.queryByRole("button", { name: /view template/i })).not.toBeInTheDocument();
  });

  it("shows no View Template button for the explicit bare 'No template' choice", () => {
    renderEditor({ availableTemplates: ["pages-sidebar.html"], templateChoice: "" });
    expect(templateSelect()).toHaveDisplayValue("No template — HTML only");
    expect(screen.queryByRole("button", { name: /view template/i })).not.toBeInTheDocument();
  });

  it("shows an enabled View Template button when the theme default resolves to the theme's page shell", () => {
    renderEditor({ availableTemplates: ["pages-default.html", "blog-post.html"], templateChoice: null });
    expect(templateSelect()).toHaveValue("pages-default.html");
    expect(screen.getByRole("button", { name: /view template/i })).toBeEnabled();
  });

  it("enables the button once a template is chosen, and clicking it calls onViewTemplateClick", async () => {
    const user = userEvent.setup();
    const onViewTemplateClick = vi.fn();
    renderEditor({
      availableTemplates: ["pages-sidebar.html"],
      templateChoice: "pages-sidebar.html",
      onViewTemplateClick,
    });

    const button = screen.getByRole("button", { name: /view template/i });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onViewTemplateClick).toHaveBeenCalledTimes(1);
  });

  it("opens the read-only modal wired to the selected template once showTemplateModal is true", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/theme-assets/basic/render/pages/pages-sidebar.html") {
          return Promise.resolve(new Response("<p>sidebar template</p>", { status: 200 }));
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      }),
    );

    renderEditor({
      availableTemplates: ["pages-sidebar.html"],
      templateChoice: "pages-sidebar.html",
      activeThemeId: "basic",
      activeThemeTier: "static",
      activeThemeApiVersion: 2,
      showTemplateModal: true,
    });

    // "pages-sidebar.html" also appears as the picker's own <option> text — scope to the modal's
    // own title node, same disambiguation `PostEditor.unit.test.tsx`'s identical test uses.
    await waitFor(() => expect(document.querySelector("[data-preview-modal-title]")).toHaveTextContent("pages-sidebar.html"));
    expect(await screen.findByText("<p>sidebar template</p>")).toBeInTheDocument();
  });
});

describe("theme styles that did not load", () => {
  const failed = { status: "ready" as const, styling: {}, failed: true };

  it("says so above the Interactive editor", () => {
    renderEditor({ view: "interactive", canvasStyling: failed });
    expect(screen.getByText(/theme's styles could not be loaded/)).toBeInTheDocument();
  });

  it("says nothing on the Preview tab, which does not use them", () => {
    renderEditor({ view: "preview", canvasStyling: failed });
    expect(screen.queryByText(/theme's styles could not be loaded/)).not.toBeInTheDocument();
  });
});

describe("loading and error states", () => {
  it("shows a loading notice while page is null and there is no error", () => {
    renderEditor({ page: null });
    expect(screen.getByText(/loading editor/i)).toBeInTheDocument();
  });

  it("shows an error notice instead of loading when the initial load fails", () => {
    renderEditor({ page: null, error: "failed to load page" });
    expect(screen.getByText("failed to load page")).toBeInTheDocument();
    expect(screen.queryByText(/loading editor/i)).not.toBeInTheDocument();
  });
});

describe("header", () => {
  it("renders the fixed 'Edit page' heading regardless of the page's title", () => {
    renderEditor();
    expect(screen.getByRole("heading", { name: /edit page/i })).toBeInTheDocument();
  });

  it("back link points at the Pages list", () => {
    renderEditor();
    expect(screen.getByRole("link", { name: /pages/i })).toHaveAttribute("href", "/admin/pages");
  });

  it("back link delegates to a controller that allows navigation without confirming", () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const { ctrl } = renderEditor({ dirty: false });
    const watcher = watchDefaultPrevented();

    fireEvent.click(screen.getByRole("link", { name: /pages/i }));

    expect(confirmSpy).not.toHaveBeenCalled();
    // The screen's own onClick did not call preventDefault — only the test's own listener did.
    expect(watcher.result()).toBe(false);
    expect(ctrl.onBackLinkClick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ preventDefault: expect.any(Function) }));
    vi.restoreAllMocks();
  });

  it("back link delegates to a controller that prompts and cancels navigation", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    // A prescribed controller decision: this fixture does not derive it from dirty state
    // or implement the hook's flush/confirm logic.
    const onBackLinkClick = vi.fn(async (event: { preventDefault: () => void }) => {
      window.confirm("You have unsaved changes. Leave without saving?");
      event.preventDefault();
    });
    const { ctrl } = renderEditor({ dirty: true, onBackLinkClick });
    const watcher = watchDefaultPrevented();

    fireEvent.click(screen.getByRole("link", { name: /pages/i }));

    expect(window.confirm).toHaveBeenCalledWith("You have unsaved changes. Leave without saving?");
    expect(watcher.result()).toBe(true);
    expect(ctrl.onBackLinkClick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ preventDefault: expect.any(Function) }));
    vi.restoreAllMocks();
  });
});

/** Standing-draft autosave (2026-09-06) — the recovery banner. `usePageEditor`'s own scheduling/
 *  ordering behavior is proven at the hook level; this is purely "does the component render/wire
 *  what the controller hands it". */
describe("standing-draft autosave recovery banner", () => {
  const RECOVERABLE = {
    bodyFormat: "html" as const,
    bodyHtml: "<p>recovered</p>",
    title: "Recovered title",
    slug: "recovered-slug",
    baseVersion: 1,
    savedAt: "2026-09-06T00:05:00.000Z",
    savedByPrincipalId: "user-local",
  };

  it("renders nothing when there is no recoverable draft", () => {
    renderEditor({ recoverableDraft: null });
    expect(screen.queryByText(/unsaved changes from/i)).not.toBeInTheDocument();
  });

  it("shows the banner with Restore/Discard actions when a draft was recovered", () => {
    renderEditor({ recoverableDraft: RECOVERABLE, page: { ...BASE_PAGE, version: 1 } });
    expect(screen.getByText(/unsaved changes from/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /restore/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /discard/i })).toBeInTheDocument();
  });

  it("compares the recovered capture time with the loaded server timestamp", () => {
    renderEditor({ recoverableDraft: RECOVERABLE, page: { ...BASE_PAGE, version: 2, updatedAt: "2026-09-06T00:10:00.000Z" } });
    expect(screen.getByText("Restore unsaved changes from 2026-09-06 00:05 · Server content is newer.")).toBeInTheDocument();
  });

  it("clicking Restore calls the controller's restoreRecoveredDraft", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ recoverableDraft: RECOVERABLE });
    await user.click(screen.getByRole("button", { name: /restore/i }));
    expect(ctrl.restoreRecoveredDraft).toHaveBeenCalledTimes(1);
  });

  it("clicking Discard calls the controller's discardRecoveredDraft", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ recoverableDraft: RECOVERABLE });
    await user.click(screen.getByRole("button", { name: /discard/i }));
    expect(ctrl.discardRecoveredDraft).toHaveBeenCalledTimes(1);
  });
});

/**
 * Standing-draft autosave — the STALE-BASIS notice (2026-09-06). Distinct from the recovery banner
 * above: that one offers work found parked from a PREVIOUS session, this one reports that the
 * server is refusing writes for the session happening right now. `usePageEditor` decides when
 * (`autosaveStaleBasis`) and `rules.ts` decides what it says; this proves the component renders it
 * at all, which is precisely the gap that existed — the hook recorded the refusal and no editor
 * consumed it, so the operator was told nothing until they reloaded.
 */
describe("standing-draft autosave stale-basis notice", () => {
  const STALE = {
    baseVersion: 1,
    draft: {
      bodyFormat: "html" as const,
      bodyHtml: "<p>still being typed</p>",
      title: "About",
      slug: "about",
      baseVersion: 1,
    },
  };

  it("renders nothing while autosave is healthy", () => {
    renderEditor({ autosaveStaleBasis: null });
    expect(screen.queryByText(/someone else saved this/i)).not.toBeInTheDocument();
  });

  it("tells the operator autosaving has paused, their work is unsaved, and it is still in the editor", () => {
    renderEditor({ autosaveStaleBasis: STALE });
    const notice = screen.getByText(/someone else saved this while you were editing/i);
    expect(notice).toHaveTextContent(/version 1/);
    expect(notice).toHaveTextContent(/autosaving has paused/i);
    expect(notice).toHaveTextContent(/were NOT saved/);
    expect(notice).toHaveTextContent(/still here in the editor/i);
  });

  /** Deliberately no Dismiss, and deliberately no Reload button — see `PageAutosaveStaleBanner`'s
   *  own doc. This asserts the absence, because "add a Dismiss" is the obvious next change and it
   *  would put the operator back in the silent state this whole fix exists to end. */
  it("offers no button that could silence it or discard the operator's text", () => {
    const { container } = renderEditor({ autosaveStaleBasis: STALE });
    const region = container.querySelector('[data-agent-element="page-autosave-stale"]');
    expect(region).not.toBeNull();
    expect(region!.querySelectorAll("button")).toHaveLength(0);
  });

  /** Same single-banner rule as the Posts editor: the outside-change notice reports the moved version with its choices. */
  it("yields to the outside-change notice, which reports the same moved version with its choices", () => {
    const { container } = renderEditor({ autosaveStaleBasis: STALE, pendingExternalVersion: 4 });
    expect(container.querySelector('[data-agent-element="page-autosave-stale"]')).toBeNull();
    expect(screen.getByText(/changed outside the editor/i)).toBeInTheDocument();
  });
});

/**
 * The version-conflict banner (2026-09-07, audit claim #1). The refusal itself is proven in
 * `use-page-editor.unit.test.ts`; this covers the SINK — that the controller's `saveConflict`
 * actually reaches a rendered banner and that its two buttons are wired to the two controller
 * actions, rather than to nothing.
 */
describe("version-conflict banner", () => {
  const CONFLICT = { expectedVersion: 1, currentVersion: 2, attemptedStatus: undefined } as const;

  it("states that work was not saved and remains in the editor", () => {
    renderEditor({ saveConflict: { ...CONFLICT } });
    const notice = screen.getByText(/someone else saved this while you were editing/i);
    expect(notice).toHaveTextContent(/version 1/);
    expect(notice).toHaveTextContent(/version 2/);
    expect(notice).toHaveTextContent(/were NOT saved/);
    expect(notice).toHaveTextContent(/still here in the editor/i);
    expect(notice, "normal Save does not promise to replace another version").not.toHaveTextContent(/saving again/i);
  });

  it("stale Save offers Load latest and Replace their version", async () => {
    const { ctrl, container } = renderEditor({ saveConflict: { ...CONFLICT }, pendingExternalVersion: 2,
      autosaveStaleBasis: { baseVersion: 1, draft: { bodyFormat: "html", bodyHtml: "<p>local</p>", title: "About", slug: "about", baseVersion: 1 } } });
    expect(screen.getByText("Loading the latest version discards your unsaved edits."), "the choice explains that loading discards edits").toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Load latest" }), "one conflict choice owns Load latest").toHaveLength(1);
    expect(screen.getByRole("button", { name: "Replace their version" }), "replacement is explicitly named").toBeInTheDocument();
    expect(container.querySelector('[data-agent-element="page-autosave-stale"]'), "the duplicate paused-autosave banner waits").toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Load latest" }));
    expect(ctrl.loadExternalChange, "the direct action calls the existing reload handler").toHaveBeenCalledTimes(1);
  });

  it("Load latest carries the page conflict agent element, role and label", async () => {
    const { ctrl } = renderEditor({ saveConflict: { ...CONFLICT } });
    const button = screen.getByRole("button", { name: "Load latest" });
    expect(button).toHaveAttribute("data-agent-element", "page-version-conflict-load-latest");
    expect(button).toHaveAttribute("data-agent-role", "button");
    expect(button).toHaveAttribute("data-agent-label", "Load latest version, discarding my unsaved edits");
    await userEvent.setup().click(button);
    expect(ctrl.loadExternalChange).toHaveBeenCalledTimes(1);
  });

  it("renders nothing at all when there is no conflict", () => {
    const { container } = renderEditor();
    expect(container.querySelector('[data-agent-element="page-version-conflict"]')).toBeNull();
  });

  it('"Replace their version" calls saveOverwritingConflict, and nothing else', async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ saveConflict: { ...CONFLICT } });
    await user.click(screen.getByRole("button", { name: "Replace their version" }));
    expect(ctrl.saveOverwritingConflict).toHaveBeenCalledTimes(1);
    expect(ctrl.dismissSaveConflict).not.toHaveBeenCalled();
    expect(ctrl.save).not.toHaveBeenCalled();
  });

  it('"Keep editing" dismisses without writing anything', async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ saveConflict: { ...CONFLICT } });
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(ctrl.dismissSaveConflict).toHaveBeenCalledTimes(1);
    expect(ctrl.saveOverwritingConflict).not.toHaveBeenCalled();
    expect(ctrl.save).not.toHaveBeenCalled();
  });
});

describe("title and slug fields", () => {
  it("reflects the controller's title and slug values", () => {
    renderEditor({ title: "My Page", slug: "my-page" });
    expect(screen.getByPlaceholderText("Untitled")).toHaveValue("My Page");
    expect(screen.getByLabelText("URL slug")).toHaveValue("my-page");
  });

  it("typing in the title field calls setTitle", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ title: "" });
    await user.type(screen.getByPlaceholderText("Untitled"), "X");
    expect(ctrl.setTitle).toHaveBeenCalledWith("X");
  });

  it("Enter in the single-line title is swallowed, while other keys type normally", () => {
    renderEditor({ title: "About" });
    const title = screen.getByPlaceholderText("Untitled");
    expect(fireEvent.keyDown(title, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(title, { key: "a" })).toBe(true);
  });

  it("typing in the slug field calls setSlug", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ slug: "" });
    await user.type(screen.getByLabelText("URL slug"), "y");
    expect(ctrl.setSlug).toHaveBeenCalledWith("y");
  });

  // Flipped 2026-09-24 (was a characterisation test pinning the working-copy slug). The link opens
  // the PUBLIC site, which only knows the saved slug, so an unsaved slug edit made it a 404. Posts
  // already build theirs from `post.slug`.
  // Jini 0.7.50 shows the link only for a live page (published, not scheduled), so these pages are published.
  it("the 'view live' link is built from the last-saved slug, not an unsaved slug edit", () => {
    renderEditor({ slug: "draft-slug", page: { ...BASE_PAGE, status: "published", slug: "saved-slug" } });
    const link = screen.getByRole("link", { name: /view/i });
    expect(link.getAttribute("href")).toMatch(/\/saved-slug$/);
  });

  // Regression (2026-09-03): a Page can now claim the literal root slug "/" (post.ts's ROOT_SLUG,
  // gated to kind: "page"). A naive `/${slug}` template doubles that into "//" — a link the site's
  // router can never match ("Cannot GET //", confirmed live in a browser before this fix). Asserts
  // the href ends in a single trailing slash, not two.
  it("the 'view live' link renders a single '/' for the root-slug page, not '//'", () => {
    renderEditor({ slug: "/", page: { ...BASE_PAGE, status: "published", slug: "/" } });
    const link = screen.getByRole("link", { name: /view/i });
    expect(link.getAttribute("href")).toMatch(/\/$/);
    expect(link.getAttribute("href")).not.toMatch(/\/\/$/);
  });

  // Jini 0.7.50: a draft or a not-yet-due scheduled page answers 404 on the public site, so no link is offered.
  it("offers no 'view live' link for a draft page or a page scheduled for later", () => {
    const { unmount } = renderEditor({ page: { ...BASE_PAGE, status: "draft" } });
    expect(screen.queryByRole("link", { name: /view/i })).not.toBeInTheDocument();
    unmount();
    renderEditor({ page: { ...BASE_PAGE, status: "published", publishAt: "2999-01-01T00:00:00.000Z" } });
    expect(screen.queryByRole("link", { name: /view/i })).not.toBeInTheDocument();
  });
});

describe("status, publish, save", () => {
  it("shows Publish only while the page is a draft", () => {
    renderEditor({ status: "draft" });
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeInTheDocument();
  });

  it("hides Publish once the page is published", () => {
    renderEditor({ status: "published" });
    expect(screen.queryByRole("button", { name: /^publish$/i })).not.toBeInTheDocument();
  });

  it("clicking Publish calls save('published')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ status: "draft" });
    await user.click(screen.getByRole("button", { name: /^publish$/i }));
    expect(ctrl.save).toHaveBeenCalledWith("published");
  });

  // Save goes through the controller's `onSave` (2026-10-10): with nothing changed it opens the
  // "Nothing changed" warning instead of saving — that branch is `unchangedSaveHandlers`' own test.
  it("clicking Save calls the controller's onSave, not save() directly", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor();
    await user.click(screen.getByRole("button", { name: /^save/i }));
    expect(ctrl.onSave).toHaveBeenCalledTimes(1);
    expect(ctrl.save).not.toHaveBeenCalled();
  });

  // The ⓘ tip beside Save when nothing changed was removed (owner, 2026-10-10: "not needed");
  // the "Nothing changed. Save anyway?" warning below still covers that case.
  it("shows no tip beside Save while nothing changed", () => {
    renderEditor({ dirty: false });
    expect(screen.getByRole("button", { name: /^save$/i })).toBeEnabled();
    expect(document.querySelector(".content-action-group .jini-ui-info-tip")).toBeNull();
  });

  it("the 'Nothing changed' warning's Save anyway and Cancel call their controller handlers", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ confirmingUnchangedSave: true });
    expect(screen.getByText("Nothing has changed since the last save. Save anyway?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save anyway" }));
    expect(ctrl.onUnchangedSaveConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(ctrl.onUnchangedSaveCancel).toHaveBeenCalledTimes(1);
    expect(ctrl.save).not.toHaveBeenCalled();
  });

  it("Save reads 'Saving…' while a save is in flight", () => {
    renderEditor({ saving: true });
    expect(screen.getByRole("button", { name: /saving…/i })).toBeInTheDocument();
  });

  it("Save reads 'Save •' when dirty and not saving", () => {
    renderEditor({ saving: false, dirty: true });
    expect(screen.getByRole("button", { name: "Save •" })).toBeInTheDocument();
  });

  it("Save reads plain 'Save' when neither saving nor dirty", () => {
    renderEditor({ saving: false, dirty: false });
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("changing the status select calls setStatus", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ status: "draft" });
    // Disambiguated by displayed value, not `getByRole("combobox")` alone — the template picker
    // (Task 4, 2026-08-11) shares the `combobox` role with the status select once a Page is
    // `bodyFormat: "html"` (`BASE_PAGE`'s own default), the same collision `PostEditor.unit.test.tsx`
    // notes for its own status select vs. its template picker.
    await user.selectOptions(screen.getByDisplayValue("Draft"), "published");
    expect(ctrl.setStatus).toHaveBeenCalledWith("published");
  });

  it("gives the status select a translated accessible name", () => {
    renderEditor({ t: (key: string) => (key === "Status" ? "Estado" : key) });
    expect(screen.getByRole("combobox", { name: "Estado" })).toHaveAttribute("data-agent-element", "page-status");
  });
});

/**
 * The template picker's `<label>` used to wrap only its own visually-hidden text, never the
 * `<select>`, so screen readers announced an unnamed combobox (same gap 1639f7a10 closed for the
 * status select). Both branches are pinned, plus a sweep of every view so the next unnamed control
 * fails here too.
 */
describe("Accessible names", () => {
  const spanish = (key: string) => ({ Template: "Plantilla" })[key] ?? key;

  it("names the template select when the theme declares templates", () => {
    renderEditor({ availableTemplates: ["pages-sidebar.html"], templateChoice: "pages-sidebar.html", t: spanish });
    expect(screen.getByRole("combobox", { name: "Plantilla" })).toHaveAttribute("data-agent-element", "page-template-choice");
  });

  it("names the disabled template select when the theme declares none", () => {
    renderEditor({ availableTemplates: [], t: spanish });
    expect(screen.getByRole("combobox", { name: "Plantilla" })).toBeDisabled();
  });

  it.each(["preview", "html", "interactive"] as const)("leaves no form control in the %s view without an accessible name", (view) => {
    renderEditor({ view, availableTemplates: ["pages-sidebar.html"], templateChoice: "" });
    const controls = document.body.querySelectorAll<HTMLElement>(
      "input:not([type=hidden]), select, textarea, button, [contenteditable=true]",
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control, control.outerHTML.slice(0, 160)).toHaveAccessibleName();
  });
});

describe("delete confirmation", () => {
  it("opens the ConfirmDialog on Delete, without touching window.confirm", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm");
    const { ctrl } = renderEditor({ title: "About" });
    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    expect(ctrl.setConfirmingDelete).toHaveBeenCalledWith(true);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("renders the dialog body with the page's title when confirmingDelete is true", () => {
    renderEditor({ confirmingDelete: true, title: "About" });
    expect(screen.getByText(/move &quot;about&quot; to trash\?|move "about" to trash\?/i)).toBeInTheDocument();
  });

  it("cancelling the dialog calls setConfirmingDelete(false), not remove", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ confirmingDelete: true });
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(ctrl.setConfirmingDelete).toHaveBeenCalledWith(false);
    expect(ctrl.remove).not.toHaveBeenCalled();
  });

  it("confirming the dialog calls remove", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ confirmingDelete: true });
    await user.click(screen.getByRole("button", { name: /move to trash/i }));
    expect(ctrl.remove).toHaveBeenCalledTimes(1);
  });
});

describe("view toggle (Preview / Interactive / HTML)", () => {
  it("marks the active view tab as selected", () => {
    renderEditor({ view: "preview" });
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Interactive" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "HTML" })).toHaveAttribute("aria-selected", "false");
  });

  it("clicking the HTML tab calls setView('html')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "preview" });
    await user.click(screen.getByRole("tab", { name: "HTML" }));
    expect(ctrl.setView).toHaveBeenCalledWith("html");
  });

  it("clicking the Interactive tab calls setView('interactive')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "preview" });
    await user.click(screen.getByRole("tab", { name: "Interactive" }));
    expect(ctrl.setView).toHaveBeenCalledWith("interactive");
  });

  /** This `.segmented` row is hand-rolled `role="tablist"`/`role="tab"` markup, not a `<TabBar>`,
   *  so a35ce9f12's keyboard fix did not reach it: a keyboard user had to Tab through all three
   *  view buttons instead of arrowing between them, and every one of them was its own tab stop. */
  it("ArrowRight moves to the next view tab and takes focus with it", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "html" });

    screen.getByRole("tab", { name: "HTML" }).focus();
    await user.keyboard("{ArrowRight}");

    expect(ctrl.setView).toHaveBeenCalledWith("interactive");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Interactive" }));
  });

  it("End moves to the last view tab and Home back to the first", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "html" });

    screen.getByRole("tab", { name: "HTML" }).focus();
    await user.keyboard("{End}");
    expect(ctrl.setView).toHaveBeenLastCalledWith("preview");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));

    await user.keyboard("{Home}");
    expect(ctrl.setView).toHaveBeenLastCalledWith("html");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "HTML" }));
  });

  it("keeps one roving tab stop: only the active view tab is in the native Tab order", () => {
    renderEditor({ view: "preview" });

    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "HTML" })).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tab", { name: "Interactive" })).toHaveAttribute("tabindex", "-1");
  });

  it("renders the rendered preview (not a textarea) in preview view", () => {
    renderEditor({ view: "preview" });
    expect(screen.getByTitle("Page preview")).toBeInTheDocument();
    expect(screen.queryByLabelText("Page HTML")).not.toBeInTheDocument();
  });

  it("clean published Preview links to the saved YouTube video", () => {
    const html = '<iframe src="https://www.youtube-nocookie.com/embed/saved-video"></iframe>';
    renderEditor({ view: "preview", status: "published", dirty: false, html, page: { ...BASE_PAGE, bodyHtml: html } });
    const link = screen.getByRole("link", { name: "Watch on YouTube" });
    expect(link, "the saved video has a canonical watch URL").toHaveAttribute("href", "https://www.youtube.com/watch?v=saved-video");
    expect(link, "the watch link opens a separate tab").toHaveAttribute("target", "_blank");
    expect(link, "the watch tab cannot access the admin opener or referrer").toHaveAttribute("rel", "noopener noreferrer");
  });

  it("pending Preview links to the working copy's videos", () => {
    const html = '<iframe src="https://www.youtube.com/embed/pending-one"></iframe><iframe src="https://www.youtube-nocookie.com/embed/pending-two"></iframe><iframe src="https://www.youtube.com/embed/pending-one"></iframe>';
    const { container } = renderEditor({ view: "preview", status: "published", dirty: true, contentDirty: true, html,
      page: { ...BASE_PAGE, bodyHtml: '<iframe src="https://www.youtube.com/embed/saved-video"></iframe>' } });
    expect(screen.getAllByRole("link", { name: "Watch on YouTube" }).map(link => link.getAttribute("href")), "only pending IDs appear once in document order").toEqual([
      "https://www.youtube.com/watch?v=pending-one", "https://www.youtube.com/watch?v=pending-two",
    ]);
    expect(container.querySelector('input[name="bodyHtml"]'), "the POST carries the same working HTML").toHaveValue(html);
    expect(screen.getByTitle("Page preview"), "pending Preview still uses the hidden POST").not.toHaveAttribute("src");
    expect(screen.getByTitle("Page preview"), "the sandbox stays unchanged").toHaveAttribute("sandbox", PAGE_PREVIEW_IFRAME_SANDBOX);
    expect(screen.getByTitle("Page preview"), "the referrer policy stays unchanged").toHaveAttribute("referrerpolicy", "no-referrer");
  });

  it("a document-format Page links to its YouTube node in Preview", () => {
    renderEditor({ view: "preview", html: "", page: { ...BASE_PAGE, bodyFormat: "doc", bodyJson: { type: "doc", content: [
      { type: "blockquote", content: [{ type: "youtube", attrs: { src: "https://youtu.be/doc-video" } }] },
    ] } } });
    expect(screen.getByRole("link", { name: "Watch on YouTube" }), "nested legacy YouTube nodes have a watch link").toHaveAttribute("href", "https://www.youtube.com/watch?v=doc-video");
  });

  it("fake YouTube hosts and other editor tabs have no watch link", () => {
    const { ctrl, rerender } = renderEditor({ view: "preview", html: '<iframe src="https://www.youtube.com.evil.test/embed/fake"></iframe><iframe src="https://example.com/embed/other"></iframe>' });
    expect(screen.queryByRole("link", { name: "Watch on YouTube" }), "lookalike hosts and other embeds are excluded").toBeNull();
    ctrl.html = '<iframe src="https://www.youtube.com/embed/real-video"></iframe>';
    ctrl.view = "html";
    rerender(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => ctrl} />);
    expect(screen.queryByRole("link", { name: "Watch on YouTube" }), "HTML view has no watch row").toBeNull();
    ctrl.view = "interactive";
    rerender(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => ctrl} />);
    expect(screen.queryByRole("link", { name: "Watch on YouTube" }), "Interactive view has no watch row").toBeNull();
  });

  // 2026-08-11 fix: the preview used to always show the raw stored body in a sandboxed iframe with
  // no theme CSS (`ADS-memory/reports/implementation/2026-08-11-basic-page-template.md`'s own "Risks"
  // section flagged this as a real gap, not a regression). The authenticated render endpoint
  // preserves the theme while excluding consent UI that cannot work in an opaque sandbox.
  it("clean published preview uses the authenticated render path, where consent is excluded", () => {
    renderEditor({ view: "preview", status: "published", dirty: false, contentDirty: false, slug: "about" });
    const preview = screen.getByTitle("Page preview");
    expect(preview).toHaveAttribute("src", expect.stringContaining("/pg1/template-preview"));
    expect(screen.queryByText(/preview them with the theme/i)).not.toBeInTheDocument();
  });

  // Remounting the no-store admin response keeps assistant writes fresh, including the root page.
  it("refreshes the authenticated preview when a saved page version changes", () => {
    const { ctrl, rerender } = renderEditor({ view: "preview", status: "published", dirty: false, contentDirty: false, slug: "/", page: { ...BASE_PAGE, version: 5 } });
    const before = screen.getByTitle("Page preview");
    expect(before).toHaveAttribute("src", expect.stringContaining("/pg1/template-preview"));
    ctrl.page = { ...BASE_PAGE, version: 6 };
    rerender(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => ctrl} />);
    expect(screen.getByTitle("Page preview")).not.toBe(before);
  });

  it("keeps pending page content on the authenticated route after tool navigation", () => {
    const { container } = renderEditor({ view: "preview", dirty: true, contentDirty: true, html: "<p>Pending</p>" });
    act(() => publishThemePreviewRefresh({ revision: "page-consent-refresh", path: "/public-page" }));
    expect(screen.getByTitle("Page preview")).not.toHaveAttribute("src");
    expect(container.querySelector("form")).toHaveAttribute("action", expect.stringContaining("/pg1/template-preview"));
    expect(container.querySelector('input[name="bodyHtml"]')).toHaveValue("<p>Pending</p>");
  });

  it("shows one translated muted consent note only in preview", () => {
    const note = "Cookie banner hidden in preview. Embedded videos may not play here; open the page to check.";
    const { ctrl, rerender } = renderEditor({ view: "preview", t: (key: string) => `T:${key}` });
    expect(screen.getAllByText(`T:${note}`)).toHaveLength(1);
    expect(screen.getByText(`T:${note}`)).toHaveClass("field-hint", "editor-preview-note");
    ctrl.view = "html";
    rerender(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => ctrl} />);
    expect(screen.queryByText(`T:${note}`)).toBeNull();
  });

  // Both preview branches carry `sandbox` with the shared flag set (`PAGE_PREVIEW_IFRAME_SANDBOX`'s
  // own doc says why each flag is there) — never a bare iframe, never `allow-top-navigation`.
  it("sandboxes the live-site preview iframe with the shared flag set", () => {
    renderEditor({ view: "preview", status: "published", dirty: false, contentDirty: false, slug: "about" });
    expect(screen.getByTitle("Page preview")).toHaveAttribute("sandbox", PAGE_PREVIEW_IFRAME_SANDBOX);
  });

  it("sandboxes the template-preview iframe with the shared flag set", () => {
    renderEditor({ view: "preview", status: "draft", dirty: false, contentDirty: false });
    expect(screen.getByTitle("Page preview")).toHaveAttribute("sandbox", PAGE_PREVIEW_IFRAME_SANDBOX);
  });

  // 2026-09-09 widening — a clean draft now gets the SAME template-preview mechanism a published
  // page does (a hidden form POSTs `html` into `templatePreviewUrl`, landing in the named iframe),
  // rather than the old raw-body `SrcDocSandbox` fallback: `template-preview.ts`'s own `bodyHtml`
  // override bypasses the visibility guard that used to make a draft's real body unreachable there.
  // The iframe itself carries no `src` (it's targeted by the hidden form instead); the form's
  // `action` is the real assertion.
  it("preview POSTs into templatePreviewUrl for a clean draft page, not the raw-body sandbox", () => {
    const { container } = renderEditor({ view: "preview", status: "draft", dirty: false, contentDirty: false });
    const preview = screen.getByTitle("Page preview");
    expect(preview).not.toHaveAttribute("src");
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
    const target = container.querySelector("form")!.getAttribute("target");
    expect(target).toBeTruthy();
    expect(preview).toHaveAttribute("name", target);
    const form = container.querySelector("form");
    expect(form).toHaveAttribute("action", expect.stringContaining("/pg1/template-preview"));
    // Preview notice lines were removed (owner, 2026-10-10).
    expect(screen.queryByText(/publish to make it visible on the site/i)).toBeNull();
  });

  // Template-preview fix (2026-08-11, widened 2026-09-09) — the reported bug's exact repro: picking a
  // DIFFERENT template on an otherwise-untouched published page. `dirty` is correctly `true` (an
  // unsaved `templateChoice` change), but `contentDirty` stays `false` — this must show a real
  // templated render, not the raw sandbox. The pending template rides `templatePreviewUrl`'s own
  // query string, which is now the hidden form's `action` rather than the iframe's `src`.
  it("preview POSTs the pending template choice, in the URL, when only the template choice is dirty on a published page", () => {
    const { container } = renderEditor({
      view: "preview",
      status: "published",
      dirty: true,
      contentDirty: false,
      templateChoice: "page-shell.html",
    });
    const form = container.querySelector("form");
    expect(form).toHaveAttribute("action", expect.stringContaining("/pg1/template-preview"));
    expect(form).toHaveAttribute("action", expect.stringContaining("templateChoice=page-shell.html"));
    // Preview notice lines were removed (owner, 2026-10-10).
    expect(screen.queryByText(/save to update the live page/i)).toBeNull();
  });

  // Proof this landed on the injection seam, not just on matching URL shape: `PageEditor.tsx` no
  // longer imports `lib/api` at all (see `page-editor-port.hooks.ts`'s `templatePreviewUrl` and
  // `use-page-editor.hooks.ts`'s `templatePreviewUrl` field) — it renders whatever the CONTROLLER
  // hands it. A URL the real `api.templatePreviewUrl` could never produce (no `/api/` prefix, no
  // `template-preview` segment) still ends up as the hidden form's `action` verbatim, which is only
  // possible if the component reads it off the controller rather than calling a global `api` itself.
  it("preview form's action is exactly the controller's templatePreviewUrl, not one this component computed itself", () => {
    const { container } = renderEditor({
      view: "preview",
      status: "published",
      dirty: true,
      contentDirty: false,
      templateChoice: "page-shell.html",
      templatePreviewUrl: "fake://template-preview/pg1?templateChoice=page-shell.html",
    });
    const form = container.querySelector("form");
    // The theme preview refresh (2026-10-06) appends `&__tovu_preview=<revision>`; everything before
    // it is still the controller's URL verbatim.
    expect(form!.getAttribute("action")).toMatch(/^fake:\/\/template-preview\/pg1\?templateChoice=page-shell\.html&__tovu_preview=[\w-]+$/);
  });

  // The hidden form's whole reason to exist: carrying the operator's PENDING, unsaved `html` into the
  // preview endpoint via a `bodyHtml` field — a plain `GET` iframe `src` has no way to send a body.
  it("the hidden form's bodyHtml field carries the current working-copy html, not the last-saved value", () => {
    const { container } = renderEditor({
      view: "preview",
      status: "published",
      dirty: true,
      contentDirty: true,
      html: "<p>Unsaved edit</p>",
    });
    const input = container.querySelector('input[name="bodyHtml"]');
    expect(input).toHaveValue("<p>Unsaved edit</p>");
  });

  // 2026-09-09 widening — a published page with unsaved content edits now gets the same POST
  // mechanism, distinguished from the two cases above by wording: `contentDirty` means title/slug/
  // status/body itself changed, not just the template picker.
  it("preview POSTs into templatePreviewUrl, with an 'unsaved edits' notice, when the page body itself has unsaved edits", () => {
    const { container } = renderEditor({ view: "preview", status: "published", dirty: true, contentDirty: true });
    const preview = screen.getByTitle("Page preview");
    expect(preview).not.toHaveAttribute("src");
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
    const target = container.querySelector("form")!.getAttribute("target");
    expect(target).toBeTruthy();
    expect(preview).toHaveAttribute("name", target);
    expect(container.querySelector("form")).toHaveAttribute("action", expect.stringContaining("/pg1/template-preview"));
    // The notice line was removed (owner, 2026-10-10).
    expect(screen.queryByText(/previewing your unsaved edits/i)).toBeNull();
  });

  it("preview POSTs into templatePreviewUrl, with an 'unsaved edits' notice, for a draft page with unsaved edits", () => {
    const { container } = renderEditor({ view: "preview", status: "draft", dirty: true, contentDirty: true });
    const preview = screen.getByTitle("Page preview");
    expect(preview).not.toHaveAttribute("src");
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
    const target = container.querySelector("form")!.getAttribute("target");
    expect(target).toBeTruthy();
    expect(preview).toHaveAttribute("name", target);
    expect(container.querySelector("form")).toHaveAttribute("action", expect.stringContaining("/pg1/template-preview"));
    // The notice line was removed (owner, 2026-10-10).
    expect(screen.queryByText(/previewing your unsaved edits/i)).toBeNull();
  });

  // Visibility-gap fix — `.page-preview-frame` renders up to 900px tall (`pages.css`), so a notice
  // placed AFTER it needed a scroll past that height to ever be seen. That gap was already diagnosed
  // and explicitly left unfixed by `ADS-memory/reports/implementation/
  // 2026-08-11-template-preview-render-bug.md` ("not a missing feature, a visibility gap") — an
  // operator who edits a page's HTML and switches to Preview without scrolling saw only an unstyled
  // wall of text with no visible explanation, indistinguishable from the theme CSS failing to load.
  // Asserts DOM order (notice before the iframe) rather than just presence, since presence alone
  // already passed before this fix — the bug was never that the notice was missing, only unreachable
  // without scrolling.
  //
  // 2026-10-10: the owner had every preview notice line removed ("remove this"), so the frame is the
  // first thing in the preview surface.
  it("shows no notice line above the preview frame", () => {
    const { container } = renderEditor({ view: "preview", status: "published", dirty: true, contentDirty: true });
    expect(container.querySelector(".page-preview-notice")).toBeNull();
    expect(screen.getByTitle("Page preview")).toBeInTheDocument();
  });

  it("shows the cookie consent warning for a direct frame while keeping its source editable", () => {
    const html = '<iframe src="https://video.example/player"></iframe>';
    renderEditor({ view: "html", html });
    expect(screen.getByText(/load without asking visitors for cookie consent/)).toBeVisible();
    expect(screen.getByDisplayValue(html)).not.toHaveAttribute("readonly");
  });

  it("renders an editable HTML textarea (not the preview) in html view", () => {
    renderEditor({ view: "html", html: "<p>hi</p>" });
    expect(screen.getByLabelText("Page HTML")).toHaveValue("<p>hi</p>");
    expect(screen.queryByTitle("Page preview")).not.toBeInTheDocument();
  });

  it("typing in the HTML textarea calls setHtml", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "html", html: "" });
    await user.type(screen.getByLabelText("Page HTML"), "x");
    expect(ctrl.setHtml).toHaveBeenCalledWith("x");
  });

  it("hides the device width toggle in html view", () => {
    renderEditor({ view: "html" });
    expect(screen.queryByRole("group", { name: /preview width/i })).not.toBeInTheDocument();
  });

  it("waits for the theme's canvas styling instead of mounting the editor unstyled", () => {
    const { ctrl, rerender } = renderEditor({ view: "interactive", canvasStyling: { status: "pending" } });
    expect(screen.getByText(/loading the theme/i)).toBeInTheDocument();
    expect(screen.queryByTestId("interactive-editor")).not.toBeInTheDocument();

    ctrl.canvasStyling = { status: "ready", styling: {} };
    rerender(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => ctrl} />);
    expect(screen.queryByText(/loading the theme/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("interactive-editor")).toBeInTheDocument();
  });
});

describe("device toggle (preview view only)", () => {
  it("marks the active device as pressed and shows its pixel width", () => {
    renderEditor({ view: "preview", device: "tablet" });
    expect(screen.getByRole("button", { name: "Tablet" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Desktop" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("834px")).toBeInTheDocument();
  });

  it("clicking a device button calls setDevice", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ view: "preview", device: "desktop" });
    await user.click(screen.getByRole("button", { name: "Mobile" }));
    expect(ctrl.setDevice).toHaveBeenCalledWith("mobile");
  });
});

describe("save/error messages", () => {
  it("shows the save-ok message when present", () => {
    renderEditor({ message: "Saved" });
    expect(screen.getByText("Saved")).toBeInTheDocument();
  });

  it("shows the save-error message when present", () => {
    renderEditor({ error: "failed to save page" });
    expect(screen.getByText("failed to save page")).toBeInTheDocument();
  });

  it("shows neither when both are null", () => {
    renderEditor({ message: null, error: null });
    // Scoped to the `.save-ok`/`.save-error` header spans specifically (rather than a bare
    // `/saved/i` text search) since the template-preview fix (2026-08-11) added a Preview-tab notice
    // that legitimately contains the word "saved" ("Previewing your saved content...") — an unrelated
    // element, not a false pass for this assertion's actual subject.
    expect(document.querySelector(".save-ok")).not.toBeInTheDocument();
    expect(document.querySelector(".save-error")).not.toBeInTheDocument();
  });
});

// Guards against a false-positive suite: if the component silently failed to mount at all, every
// query above would just as validly return "not found". Assert the shell renders too.
describe("sanity", () => {
  it("mounts the editor shell once a page is loaded", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: /edit page/i })).toBeInTheDocument());
  });
});

/** The template picker shares the `combobox` role with the status select, same collision
 *  `PostEditor.unit.test.tsx`'s own `templateSelect()` documents for its picker. */
function templateSelect(): HTMLSelectElement {
  const el = document.querySelector('[data-agent-element="page-template-choice"]');
  if (!(el instanceof HTMLSelectElement)) throw new Error("template picker not rendered");
  return el;
}

/**
 * Bare-page ruling (2026-09-23, S6) — `null` and `""` used to render and display identically ("No
 * template chosen"). They now diverge: `null` still renders the theme's page shell ("Theme default"),
 * `""` renders bare (only this Page's own HTML). This is genuinely new coverage — no pre-existing test
 * in this file touched `page-template-choice` at all.
 */
describe("Template picker (bare-page ruling)", () => {
  it("labels the bare option 'No template — HTML only', not the old 'No template chosen'", () => {
    renderEditor({ templateChoice: "", availableTemplates: ["pages-default.html"] });
    const select = templateSelect();
    expect(select).toHaveDisplayValue("No template — HTML only");
    expect(screen.queryByText("No template chosen")).not.toBeInTheDocument();
  });

  // The hint line beside "No template — HTML only" was removed (owner, 2026-10-10: it ran off the
  // right edge on phones and dragged the page sideways).
  it("shows no hint line beside the select, even with 'No template — HTML only' chosen", () => {
    renderEditor({ templateChoice: "", availableTemplates: ["pages-default.html"] });
    expect(screen.queryByText(/serves only this page's html/i)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue("");
  });

  // The exact regression `pagePickerValue` exists to prevent: a `null` Page (never chosen — "Theme
  // default") must not display as the bare option just because the theme's shell name happens to be
  // first/absent from the list.
  it("a null Page whose theme ships a page-shell template shows that template selected, not bare or the sentinel", () => {
    renderEditor({ templateChoice: null, availableTemplates: ["pages-default.html", "blog-post.html"] });
    const select = templateSelect();
    expect(select).toHaveValue("pages-default.html");
    expect(select).not.toHaveValue("");
  });

  it("a null Page whose theme ships no page-shell template shows the 'Theme default' sentinel option", () => {
    renderEditor({ templateChoice: null, availableTemplates: ["blog-post.html"] });
    const select = templateSelect();
    expect(select).toHaveDisplayValue("Theme default");
  });

  it("picking the bare option calls setTemplateChoice('')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ templateChoice: "pages-default.html", availableTemplates: ["pages-default.html"] });
    await user.selectOptions(templateSelect(), "");
    expect(ctrl.setTemplateChoice).toHaveBeenCalledWith("");
  });

  it("picking 'Theme default' calls setTemplateChoice(null)", async () => {
    // The sentinel option only renders when `pagePickerValue` needs it — a `null` Page whose theme
    // ships no page-shell template (same fixture as the "shows the sentinel" test above).
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ templateChoice: null, availableTemplates: ["blog-post.html"] });
    await user.selectOptions(templateSelect(), "__theme-default__");
    expect(ctrl.setTemplateChoice).toHaveBeenCalledWith(null);
  });
});

/**
 * The external-change notice (2026-09-16) — an assistant tool wrote a newer version of this page
 * while the editor had unsaved edits. `controller()`'s default `pendingExternalVersion: null` keeps
 * this notice off in every OTHER suite in this file; see that default's own comment for why the key
 * must be present, not merely falsy-by-omission.
 */
describe("external-change notice", () => {
  it("shows no notice when pendingExternalVersion is null", () => {
    renderEditor({ pendingExternalVersion: null });
    expect(screen.queryByText(/changed outside the editor/i)).not.toBeInTheDocument();
  });

  it("shows the notice with Load latest and Keep my edits when pendingExternalVersion is set", () => {
    renderEditor({ pendingExternalVersion: 4 });
    expect(screen.getByText(/changed outside the editor/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /load latest/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /keep my edits/i })).toBeInTheDocument();
  });

  // The message was rendered as a raw English constant, never through `t`, so every other locale
  // saw English on this banner while its two buttons were translated.
  it("renders the notice's message through the editor's translator", () => {
    renderEditor({ pendingExternalVersion: 4, t: (key: string) => `T:${key}` });
    expect(screen.getByText(/^T:Changed outside the editor/)).toBeInTheDocument();
  });

  it("Load latest calls loadExternalChange; Keep my edits calls dismissExternalChange", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderEditor({ pendingExternalVersion: 4 });
    await user.click(screen.getByRole("button", { name: /load latest/i }));
    expect(ctrl.loadExternalChange).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /keep my edits/i }));
    expect(ctrl.dismissExternalChange).toHaveBeenCalledTimes(1);
  });

  it("saved preview uses the authenticated route even after an external write", () => {
    renderEditor({
      view: "preview",
      status: "published",
      dirty: false,
      contentDirty: false,
      slug: "about",
      page: { ...BASE_PAGE, slug: "about", version: 9 },
    });
    const preview = screen.getByTitle("Page preview");
    expect(preview.getAttribute("src")).toContain("/pg1/template-preview");
  });
});

describe("Categories & Tags", () => {
  it("mounts the shared box for the open page, by its kind and id", () => {
    renderEditor();
    expect(screen.getByTestId("term-picker")).toHaveTextContent("page/pg1");
  });

  it("is not mounted before the page loads", () => {
    renderEditor({ page: null });
    expect(screen.queryByTestId("term-picker")).not.toBeInTheDocument();
  });
});

describe("doc-format pages and production logging", () => {
  it("offers no template picker for a doc-format page", () => {
    renderEditor({ page: { ...BASE_PAGE, bodyFormat: "doc" } });
    expect(document.querySelector(".editor-template-picker")).toBeNull();
    expect(screen.queryByRole("button", { name: /view template/i })).not.toBeInTheDocument();
  });

  it("writes the interactive-phase diagnostic only in development builds", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const phaseLines = () => info.mock.calls.filter(([first]) => first === "[page-editor] interactive");
    try {
      renderEditor();
      expect(phaseLines().length).toBeGreaterThan(0);
      cleanup();
      info.mockClear();
      vi.stubEnv("DEV", false);
      vi.resetModules();
      const { PageEditor: ProductionEditor } = await import("../PageEditor");
      const { render: renderProduction } = await import("@/__tests__/fetch-query-render");
      const view = renderProduction(<ProductionEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={() => controller()} />);
      view.unmount();
      expect(phaseLines()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
      vi.resetModules();
    }
  });
});

// bug#4617: the HTML and Interactive editors showed an empty body for such a page, and whatever was
// typed there was thrown away by Save.
describe("PageEditor: a page stored as a document (body format doc)", () => {
  const NOTICE =
    "This page was saved in the older document format, so its text can't be edited here. Convert it to an HTML page to edit it. Until then, Save changes only the title, URL and status.";
  const DOC_PAGE: AdminPost = {
    ...BASE_PAGE,
    bodyFormat: "doc",
    bodyHtml: null,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Have a question?" }] }] },
  };

  it.each(["html", "interactive"] as const)("says why and offers no %s editor", (view) => {
    renderEditor({ view, html: "", page: DOC_PAGE });

    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Page HTML" })).toBeNull();
    expect(screen.queryByTestId("interactive-editor")).toBeNull();
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
  });

  it("leaves a new page, whose document is still empty, editable", () => {
    renderEditor({ view: "html", html: "", page: { ...DOC_PAGE, bodyJson: { type: "doc", content: [] } } });

    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Page HTML" })).toBeInTheDocument();
  });

  const CONVERTED_HTML = "<p>Have a question?</p>";
  const CHANGED = "This page was changed somewhere else, so it was not converted. The latest version is shown now.";
  const FAILED = "Converting this page failed. Check the preview before saving.";

  /** An editor whose stored page the fake write turns into an HTML page, and that counts how often
   *  it was opened (each open is a fresh read of the page). */
  function renderConvertible(overrides: { read?: () => Promise<{ html: string; version: number }>; write?: () => Promise<unknown>; dirty?: boolean } = {}) {
    let stored: AdminPost = DOC_PAGE;
    const opened = vi.fn();
    const api = {
      read: vi.fn(overrides.read ?? (async () => ({ html: CONVERTED_HTML, version: 1 }))),
      write: vi.fn(
        overrides.write ??
          (async () => {
            stored = { ...DOC_PAGE, bodyFormat: "html", bodyHtml: CONVERTED_HTML, version: 2 };
          })
      ),
    };
    function useFakeEditor() {
      const [view, setView] = useState<PageEditorController["view"]>("preview");
      useEffect(() => void opened(), []);
      return controller({ page: stored, html: stored.bodyHtml ?? "", view, setView, dirty: overrides.dirty ?? false });
    }
    render(<PageEditor {...requiredPageEditorHooks} slug="pg1" usePageEditorHook={useFakeEditor} conversionApi={api as never} />);
    return { api, opened };
  }

  async function confirmConversion() {
    await userEvent.click(screen.getByRole("button", { name: "Convert to HTML to edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Convert page" }));
  }

  it("asks for confirmation before reading or writing anything", async () => {
    const { api } = renderConvertible();

    expect(screen.queryByRole("button", { name: "Convert page" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Convert to HTML to edit" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("The page becomes an HTML page");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(api.read).not.toHaveBeenCalled();
    expect(api.write).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Convert page" })).toBeNull();
  });

  it("writes the page's own content as HTML at the loaded version, then opens the HTML editor", async () => {
    const { api, opened } = renderConvertible();

    await confirmConversion();

    expect(await screen.findByRole("textbox", { name: "Page HTML" })).toHaveValue(CONVERTED_HTML);
    expect(api.read).toHaveBeenCalledWith({ id: "pg1" });
    expect(api.write).toHaveBeenCalledWith({ id: "pg1", html: CONVERTED_HTML, expectedVersion: 1 });
    expect(opened).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("does not write when the page changed since it was loaded", async () => {
    const { api, opened } = renderConvertible({ read: async () => ({ html: CONVERTED_HTML, version: 2 }) });

    await confirmConversion();

    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(api.write).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it("reports a conflicting write as a change made elsewhere", async () => {
    renderConvertible({
      write: async () => {
        throw new ApiError({ message: "version conflict", status: 409 }, {});
      },
    });

    await confirmConversion();

    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
  });

  it("shows the server's reason when the page cannot be converted", async () => {
    const reason = "This page's content could not be turned into HTML, so nothing was changed.";
    const { api } = renderConvertible({
      read: async () => {
        throw new ApiError({ message: reason, status: 422 }, {});
      },
    });

    await confirmConversion();

    expect(await screen.findByText(`${FAILED} ${reason}`)).toBeInTheDocument();
    expect(api.write).not.toHaveBeenCalled();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it("does not convert over unsaved changes", () => {
    renderConvertible({ dirty: true });

    expect(screen.getByRole("button", { name: "Convert to HTML to edit" })).toBeDisabled();
    expect(screen.getByText("Save your other changes before converting.")).toBeInTheDocument();
  });
});
