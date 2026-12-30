import { publishThemePreviewRefresh, resetThemePreviewRefresh } from "../theme-preview-refresh";
import { useThemeExplorePreview } from "../hooks/use-theme-explore-preview.hooks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { computeAccessibleName } from "dom-accessibility-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executePageCapability } from "@jini-ai/agentic/core";
import { createDomPageDriver } from "@jini-ai/agentic/dom";

import { ThemeExplore } from "../ThemeExplore";
import { themesApi } from "@/features/themes/api/themes-api";
import type { ThemeExploreController, ThemeExploreDetail, ThemeExploreFile } from "../hooks/use-theme-explore.hooks";

/**
 * @file `ThemeExplore` (the Explore screen, `ThemeExplore.tsx`) had no test file at all before this
 * pass (2026-08-11) — the 42 tests that already lived under this directory cover `Themes.tsx` (the
 * theme LIST screen) and `rules.ts`, neither of which this component is. Driven through the
 * `useThemeExploreHook` DI seam, the same convention `Themes.unit.test.tsx` and
 * `PageEditor.unit.test.tsx` use for their own screens.
 *
 * Two things this pass specifically pins down (2026-08-11 owner feedback on the Explore screen):
 * - Partials now preview standalone (`/theme-explore/{theme}/partial/{id}`) instead of showing "no
 *   standalone preview" — a partial is complete, styled markup the moment its CSS loads.
 * - The Preview pane has a Desktop/Tablet/Mobile width control (reusing `PageEditor.tsx`'s own
 *   `DEVICE_PREVIEW_WIDTHS`) plus a fullscreen affordance, keyboard-dismissible via Escape.
 */

afterEach(resetThemePreviewRefresh);

const FILES: ThemeExploreFile[] = [
  // `null`, but NOT "no control at all" — `index` is never its own reachable page
  // (`NON_ROUTABLE_THEME_PAGE_IDS`, `theme.ts`), so it shows a LOCKED, disabled switch (always ON,
  // with a reason) rather than nothing — see the "publish toggle" describe block below.
  // `modified: true` on exactly `index`, `about` and `styles.css` — the three files whose bytes differ
  // from their catalog original, so the only ones that get a Reset button and a modified marker. Every
  // other resettable file is `modified: false`; every non-resettable one is `modified: null`.
  { path: "pages/index.html", label: "index", kind: "page", readable: true, editable: true, resettable: true, modified: true, published: null, collidingContent: null },
  // Same shape as `index` above — the OTHER non-routable id, and the exact case that cost real
  // operator confusion before this: the owner selected `404`, saw no control at all, and concluded
  // the publish feature hadn't shipped.
  { path: "pages/404.html", label: "404", kind: "page", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
  // A declared Post/Page template shell (`ThemeManifest.templates`) — the THIRD non-candidate shape,
  // and the one with no independent public route at all, so its locked switch shows OFF rather than
  // ON (unlike `index`/`404` above) — see `lockedPublishReason`'s own doc for why.
  { path: "pages/blog-post.html", label: "blog-post", kind: "page", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
  // A real candidate page, currently PUBLISHED — see the "publish toggle" describe block below.
  { path: "pages/about.html", label: "about", kind: "page", readable: true, editable: true, resettable: true, modified: true, published: true, collidingContent: null },
  { path: "nav.html", label: "nav", kind: "partial", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
  { path: "footer.html", label: "footer", kind: "partial", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
  { path: "css/styles.css", label: "styles.css", kind: "style", readable: true, editable: true, resettable: true, modified: true, published: null, collidingContent: null },
  // Editable (2026-08-29 owner ask, reversing the 2026-08-11 one recorded in this fixture's own git
  // history: "we need the ability to edit CSS and JS for the themes"). Still `IDENTITY_LOCKED_GROUPS`
  // for rename/delete — see the "per-file overflow menu" describe block below.
  { path: "js/main.js", label: "main.js", kind: "script", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
  // The `other` catch-all group — also read-only-to-edit, but for a different reason (never asked to
  // be edited here at all, not "the owner doesn't want it edited").
  { path: "NOTICE.md", label: "NOTICE.md", kind: "other", readable: true, editable: false, resettable: false, modified: null, published: null, collidingContent: null },
  // Binary + author-added: the two cases that must NOT offer an editor or a Reset respectively.
  { path: "screenshots/index.png", label: "index.png", kind: "asset", readable: false, editable: false, resettable: true, modified: false, published: null, collidingContent: null },
  // A real candidate page, currently OFF — the other half of the "publish toggle" describe block below.
  { path: "pages/mine.html", label: "mine", kind: "page", readable: true, editable: true, resettable: false, modified: null, published: false, collidingContent: null },
  // A templated-tier Liquid source file — `other` group (no `templates/` case in `fileGroup`), but
  // readable (2026-08-12, `TEXT_READABLE_EXTENSIONS`) and, unlike `NOTICE.md` below, gets its own
  // real rendered preview — see the "preview src — pages, partials, and templates" describe block.
  { path: "templates/home.liquid", label: "home.liquid", kind: "other", readable: true, editable: false, resettable: true, modified: false, published: null, collidingContent: null },
];

function controller(overrides: Partial<ThemeExploreController> = {}): ThemeExploreController {
  return {
    detail: {
      id: "novice",
      name: "Novice",
      apiVersion: undefined,
      status: "valid",
      errors: [],
      hasOriginal: true,
    },
    files: FILES,
    selected: "pages/index.html",
    // Follows an overridden `selected` unless a test sets it, so a test that only moves `selected`
    // still sees that row highlighted, the way the real hook reports it when no switch is in flight.
    highlightedPath: "selected" in overrides ? (overrides.selected ?? null) : "pages/index.html",
    select: vi.fn(),
    view: "preview",
    setView: vi.fn(),
    source: "<p>hi</p>",
    setSource: vi.fn(),
    dirty: false,
    // Matches the real `useDirtyGuard`'s `confirmLeave` default: nothing dirty, so it's safe to leave
    // without asking. Tests that need the prompt path override this directly.
    confirmLeave: vi.fn(() => true),
    sourceLoaded: true,
    saving: false,
    error: null,
    dismissError: vi.fn(),
    notice: null,
    dismissNotice: vi.fn(),
    save: vi.fn(),
    resetting: false,
    resetConfirmOpen: false,
    openResetConfirm: vi.fn(),
    closeResetConfirm: vi.fn(),
    reset: vi.fn(),
    savingOriginal: false,
    saveOriginal: vi.fn(),
    renamingPath: null,
    renameDraft: "",
    setRenameDraft: vi.fn(),
    startRename: vi.fn(),
    cancelRename: vi.fn(),
    commitRename: vi.fn(),
    renaming: false,
    pageRenameWarning: null,
    confirmPageRename: vi.fn(),
    cancelPageRenameWarning: vi.fn(),
    copyingPath: null,
    copyFile: vi.fn(),
    deleteTarget: null,
    openDeleteConfirm: vi.fn(),
    closeDeleteConfirm: vi.fn(),
    deleting: false,
    confirmDelete: vi.fn(),
    publishing: false,
    setPagePublished: vi.fn(),
    // Identity `t` — matches what this screen got from a real, unmocked `useAdminLocale()` call
    // before this hook's own i18n pass (defaults to "en", and THEMES_DICT has no "en" entries, so
    // every lookup already fell through to `?? key`), so every existing literal-English-string
    // assertion below stays valid unchanged.
    t: (key: string) => key,
    ...overrides,
  };
}

function renderExplore(overrides: Partial<ThemeExploreController> = {}) {
  const ctrl = controller(overrides);
  const useThemeExploreHook = () => ctrl;
  const utils = render(<ThemeExplore themeId="novice" useThemeExploreHook={useThemeExploreHook} useThemeExplorePreviewHook={(required) => useThemeExplorePreview(required, { makeRevision: () => "test-revision" })} />);
  return { ctrl, ...utils };
}

describe("Explore without a theme query parameter", () => {
  it("loads the active theme before mounting the editor instead of requesting /themes/", async () => {
    const presentation = vi.spyOn(themesApi, "getPresentation").mockResolvedValue({
      settings: { workspaceId: "workspace-local", activeThemeId: "novice", updatedAt: "2026-10-06T00:00:00Z" },
      availableThemeIds: ["novice"], availableThemes: [{ id: "novice", tier: "static" }],
    } as Awaited<ReturnType<typeof themesApi.getPresentation>>);
    const getDetail = vi.spyOn(themesApi, "getThemeDetail").mockImplementation(async ({ themeId }) => {
      // The empty ID reproduces the registry-shaped response that caused files.map to fail.
      if (!themeId) return { themes: [] } as never;
      return {
        id: "novice", name: "Novice", tier: "static", status: "valid", errors: [],
        hasOriginal: true, pages: ["index"], partials: [],
        files: [{ path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true }],
      };
    });
    const getFile = vi.spyOn(themesApi, "getThemeFile").mockResolvedValue({ path: "pages/index.html", content: "<h1>Home</h1>" });
    try {
      render(<ThemeExplore themeId="" />);
      expect(getDetail.mock.calls).toEqual([]);
      await waitFor(() => expect(screen.getByTitle("Theme preview")).toBeInTheDocument());
      expect(presentation).toHaveBeenCalledTimes(1);
      expect(getDetail.mock.calls).toEqual([[{ themeId: "novice" }]]);
      await waitFor(() => expect(getFile.mock.calls).toEqual([[{ themeId: "novice", path: "pages/index.html" }]]));
      expect(new URL((screen.getByTitle("Theme preview") as HTMLIFrameElement).src).pathname).toBe("/theme-explore/novice/index");
    } finally {
      presentation.mockRestore();
      getDetail.mockRestore();
      getFile.mockRestore();
    }
  });

  it("offers a Themes link when no theme is active and never mounts an empty-ID editor", async () => {
    const presentation = vi.spyOn(themesApi, "getPresentation").mockResolvedValue({
      settings: { workspaceId: "workspace-local", activeThemeId: "", updatedAt: "2026-10-06T00:00:00Z" },
      availableThemeIds: [], availableThemes: [],
      activeThemeTemplates: [], activeThemeStaticPageIds: [],
    });
    const useThemeExploreHook = vi.fn(() => controller());
    try {
      render(<ThemeExplore themeId="" useThemeExploreHook={useThemeExploreHook} />);
      expect((await screen.findByRole("link", { name: "Themes" })).getAttribute("href")).toBe("/admin/themes");
      expect(useThemeExploreHook.mock.calls).toEqual([]);
      expect(screen.queryByTitle("Theme preview")).toBeNull();
    } finally {
      presentation.mockRestore();
    }
  });
});

describe("preview src — pages, partials, and templates", () => {
  it("points a selected PAGE's preview at /theme-explore/{theme}/{pageId}", () => {
    renderExplore({ selected: "pages/about.html" });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(iframe.src).toContain("/theme-explore/novice/about");
    expect(new URL(iframe.src).pathname).toBe("/theme-explore/novice/about");
    expect(iframe.src).not.toContain("/partial/");
  });

  it("points a selected PARTIAL's preview at /theme-explore/{theme}/partial/{partialId} — regression for 'Partials have no standalone preview'", () => {
    renderExplore({ selected: "nav.html" });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(iframe.src).toContain("/theme-explore/novice/partial/nav");
    expect(new URL(iframe.src).pathname).toBe("/theme-explore/novice/partial/nav");
    expect(screen.queryByText(/no standalone preview/i)).not.toBeInTheDocument();
  });

  it("keeps the legacy v=0 query and reloads a partial from the durable feed", () => {
    renderExplore({ selected: "footer.html" });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(iframe.src).toContain("/theme-explore/novice/partial/footer");
    expect(iframe.src).toContain("v=0");
    expect(new URL(iframe.src).pathname).toBe("/theme-explore/novice/partial/footer");
    expect(new URL(iframe.src).searchParams.get("v")).toBe("0");
    act(() => publishThemePreviewRefresh({ revision: "partial-saved" }));
    const refreshed = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(refreshed).not.toBe(iframe);
    expect(new URL(refreshed.src).pathname).toBe("/theme-explore/novice/partial/footer");
    expect(new URL(refreshed.src).searchParams.get("__tovu_preview")).toBe("partial-saved");
    expect(new URL(refreshed.src).searchParams.get("v")).toBe("0");
  });

  /**
   * Not previously covered at all (found during the 2026-08-11 function-quality self-check on
   * `previewSrcFor`): the asset-serving branch was gated on `kind === "asset" && !editable` before
   * the readable/editable split, then broadened to `!readable` alone so an unrecognized-extension
   * binary landing in the new `other` group also gets served — but nothing asserted either shape.
   */
  it("points a non-readable ASSET's preview at the raw /theme-assets/ URL", () => {
    renderExplore({ selected: "screenshots/index.png" });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBe("/theme-preview-assets/test-revision/novice/screenshots/index.png?v=0&__tovu_preview=test-revision");
  });

  it("points a non-readable OTHER-group file's preview at the same raw URL — the broadened case, not just assets", () => {
    renderExplore({
      files: [...FILES, { path: "vendor.bin", label: "vendor.bin", kind: "other", readable: false, editable: false, resettable: false, modified: null, published: null, collidingContent: null }],
      selected: "vendor.bin",
    });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBe("/theme-preview-assets/test-revision/novice/vendor.bin?v=0&__tovu_preview=test-revision");
  });

  /**
   * 2026-08-17 owner ask (verbatim): "Can we get preview to just render everything, in a simple
   * manner. If it's an image, it renders that. If it's a JavaScript, it just renders like HTML. If
   * it's JSON same." That fix pointed CSS/JS/JSON at the raw `/theme-assets/` URL inside the
   * device-scaled iframe. Owner screenshot 2026-10-10 ("the preview looks weird, too small"):
   * Chrome's raw JSON viewer shrunk to a 1280px frame is unreadable. These readable files still show
   * SOMETHING in Preview (never the "select a file" notice), but as line-numbered code at normal
   * size, with the device/reload/fullscreen controls replaced by the Wrap toggle.
   */
  it.each<{ label: string; path: string; extra?: ThemeExploreFile }>([
    { label: "STYLE (CSS)", path: "css/styles.css" },
    { label: "SCRIPT (JS)", path: "js/main.js" },
    {
      label: "CONFIG (JSON)",
      path: "theme.json",
      extra: { path: "theme.json", label: "theme.json", kind: "config", readable: true, editable: true, resettable: true, modified: false, published: null, collidingContent: null },
    },
  ])("shows a readable $label file's Preview as read-only code, not the scaled iframe", ({ path, extra }) => {
    renderExplore({ files: extra ? [...FILES, extra] : FILES, selected: path, source: "{\n  \"name\": \"x\"\n}" });
    expect(screen.queryByTitle("Theme preview")).not.toBeInTheDocument();
    const code = screen.getByRole("region", { name: "Theme file source (read-only)" });
    expect(code).toHaveTextContent('"name": "x"');
    expect(screen.queryByText(/select a file to preview/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /preview width/i })).not.toBeInTheDocument();
    expect(screen.queryByText("1280px")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view preview fullscreen/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wrap: on" })).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles the code Preview's line wrapping from the toolbar", async () => {
    const user = userEvent.setup();
    const { container } = renderExplore({ selected: "css/styles.css" });
    expect(container.querySelector(".theme-explore-code-view .jini-code-viewer--wrap")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Wrap: on" }));
    expect(screen.getByRole("button", { name: "Wrap: off" })).toHaveAttribute("aria-pressed", "false");
    expect(container.querySelector(".theme-explore-code-view .jini-code-viewer--wrap")).toBeNull();
  });

  it("shows an empty code Preview while the selected file's source is not loaded", () => {
    renderExplore({ selected: "css/styles.css", source: "stale buffer from another file", sourceLoaded: false });
    expect(screen.getByRole("region", { name: "Theme file source (read-only)" })).not.toHaveTextContent("stale buffer");
  });

  /**
   * Owner-reported (2026-08-12): "I still don't see a preview of the liquid with the styles at
   * all." At the time, a `.liquid` template was `readable` (see the FILES fixture above) but not
   * `kind === "page"`/`"partial"`, so `previewSrcFor` returned `null` and the Preview tab fell
   * through to the same generic "Select a file to preview." copy shown for a totally different
   * situation. ~70 minutes later the same day, `2a7cb56` (server: `theme-page-preview.ts`'s
   * `/theme-explore/{theme}/template/{templateId}` route, backed by the same `renderSite`/
   * `renderLiquidInSandbox` pipeline the live public site renders through) and `89fabb9` (client:
   * `previewSrcFor` wired to it) gave `.liquid` files a real preview, same as a page or partial —
   * this test now pins that down instead of the honest-gap message that preceded it.
   */
  it("points a selected .liquid TEMPLATE's preview at /theme-explore/{theme}/template/{templateId}, not the generic notice", () => {
    renderExplore({ selected: "templates/home.liquid" });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    // Pins the exact templateId boundary via the query-string delimiter — "home" alone would also
    // match the unstripped "home.liquid" (a leading-substring false pass), so the assertion checks
    // for "home?v=" specifically, matching `previewSrcFor`'s `?v=0`.
    expect(iframe.src).toContain("/theme-explore/novice/template/home?v=0");
    expect(screen.queryByText(/select a file to preview/i)).not.toBeInTheDocument();
  });
  it("renders a v2 Liquid page through the template route despite its page group", () => {
    renderExplore({
      files: [{ path: "render/pages/entry.liquid", label: "entry.liquid", kind: "page", readable: true, editable: false, resettable: true, modified: false, published: null, collidingContent: null }],
      selected: "render/pages/entry.liquid",
    });
    const iframe = screen.getByTitle("Theme preview") as HTMLIFrameElement;
    expect(new URL(iframe.src).pathname).toBe("/theme-explore/novice/template/entry");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  });
});

/**
 * 2026-08-17: `previewSrcFor` now returns a real raw-asset URL for every file kind — the only
 * remaining `previewSrc === null` case is nothing selected at all. An ordinary `other`-group file
 * like `NOTICE.md` used to fall into this generic message too; it now gets a real preview URL like
 * everything else (see the "preview src — pages, partials, and templates" describe block above).
 * 2026-10-10: Preview shows such a file as read-only code rather than mounting that URL.
 */
describe("preview notice — generic 'select a file' message", () => {
  it("shows an ordinary readable other-group file (e.g. NOTICE.md) in Preview as code, not the generic notice", () => {
    renderExplore({ view: "preview", selected: "NOTICE.md", source: "# Notice" });
    expect(screen.getByRole("region", { name: "Theme file source (read-only)" })).toHaveTextContent("# Notice");
    expect(screen.queryByTitle("Theme preview")).not.toBeInTheDocument();
    expect(screen.queryByText(/select a file to preview/i)).not.toBeInTheDocument();
  });

  it("keeps the generic message when nothing is selected", () => {
    renderExplore({ view: "preview", selected: null });
    expect(screen.getByText(/^select a file to preview\.?$/i)).toBeInTheDocument();
  });
});

it("publishes both editor tabs to the page tools and runs the normal tab action", async () => {
  const { ctrl } = renderExplore({ view: "preview" });
  expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("data-agent-element", "theme-explore-view-preview");
  const html = screen.getByRole("tab", { name: "HTML" });
  expect(html).toHaveAttribute("data-agent-element", "theme-explore-view-html");
  await userEvent.click(html);
  expect(ctrl.setView).toHaveBeenCalledExactlyOnceWith("html");
});

describe("device width control", () => {
  it("shows the Desktop/Tablet/Mobile group in preview view", () => {
    renderExplore({ view: "preview" });
    expect(screen.getByRole("group", { name: /preview width/i })).toBeInTheDocument();
    // A page keeps the device controls; the Wrap toggle is only for files Preview shows as code.
    expect(screen.queryByRole("button", { name: /^wrap:/i })).not.toBeInTheDocument();
  });

  it("hides the device control in html view", () => {
    renderExplore({ view: "html" });
    expect(screen.queryByRole("group", { name: /preview width/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view preview fullscreen/i })).not.toBeInTheDocument();
  });

  it("defaults to Desktop pressed and shows its pixel width, matching DEVICE_PREVIEW_WIDTHS.desktop", () => {
    renderExplore({ view: "preview" });
    expect(screen.getByRole("button", { name: "Desktop" })).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Desktop", "Tablet", "Mobile"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("data-agent-element", `theme-explore-preview-device-${name.toLowerCase()}`);
    }
    expect(screen.getByText("1280px")).toBeInTheDocument();
    expect(screen.getByTitle("Theme preview").parentElement).toHaveStyle({ width: "1280px" });
  });

  it("clicking Tablet presses Tablet, un-presses Desktop, and updates the width readout", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    await user.click(screen.getByRole("button", { name: "Tablet" }));
    expect(screen.getByRole("button", { name: "Tablet" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Desktop" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("834px")).toBeInTheDocument();
    expect(screen.getByTitle("Theme preview").parentElement).toHaveStyle({ width: "834px" });
  });

  it("clicking Mobile updates the readout to DEVICE_PREVIEW_WIDTHS.mobile", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    await user.click(screen.getByRole("button", { name: "Mobile" }));
    expect(screen.getByText("390px")).toBeInTheDocument();
    expect(screen.getByTitle("Theme preview").parentElement).toHaveStyle({ width: "390px" });
  });
});

describe("fullscreen preview", () => {
  it("has no open attribute before the trigger is clicked", () => {
    renderExplore({ view: "preview" });
    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("opens the dialog when the fullscreen trigger is clicked", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    const trigger = screen.getByRole("button", { name: /view preview fullscreen/i });
    expect(trigger).toHaveAttribute("data-agent-element", "theme-explore-fullscreen-open");
    await user.click(trigger);
    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(true);
    const close = screen.getByRole("button", { name: /close fullscreen preview/i });
    expect(close).toHaveAttribute("data-agent-element", "theme-explore-fullscreen-close");
    await user.click(close);
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("closes on the dialog's native cancel event (Escape) and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    const trigger = screen.getByRole("button", { name: /view preview fullscreen/i });
    await user.click(trigger);

    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    const cancelEvent = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancelEvent);

    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(trigger).toHaveFocus();
  });

  it("closes on a click on the dialog's own backdrop area (not a click on its content)", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    await user.click(screen.getByRole("button", { name: /view preview fullscreen/i }));

    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    // The backdrop reports the dialog as the target, with the pointer outside the dialog's box.
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 20, right: 920, top: 30, bottom: 630 } as DOMRect);
    fireEvent.click(dialog, { clientX: 5, clientY: 5 });
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("stays open on a click in the dialog's own space beside the preview", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    await user.click(screen.getByRole("button", { name: /view preview fullscreen/i }));

    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 20, right: 920, top: 30, bottom: 630 } as DOMRect);
    fireEvent.click(dialog, { clientX: 40, clientY: 300 });
    expect(dialog.hasAttribute("open")).toBe(true);
  });

  it("closes via its own close button and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    renderExplore({ view: "preview" });
    const trigger = screen.getByRole("button", { name: /view preview fullscreen/i });
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: /close fullscreen preview/i }));

    const dialog = document.querySelector("dialog.theme-explore-preview-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(trigger).toHaveFocus();
  });

  it("disables the fullscreen trigger when there is nothing selected to preview", () => {
    renderExplore({ view: "preview", selected: null });
    expect(screen.getByRole("button", { name: /view preview fullscreen/i })).toBeDisabled();
  });
});

/**
 * Assets, CSS, and Reset (2026-08-11 owner asks). The file list used to show ONLY pages and
 * partials, which hid every file an author changes to make a downloaded theme theirs.
 */
describe("file list beyond pages and partials", () => {
  // 2026-10-11: the groups are tabs above the preview now (owner: "the file list that's on the left,
  // make that up top"), showing one group's files at a time instead of six stacked lists.
  it("groups styles, scripts and assets alongside pages and partials, one group tab each", async () => {
    const user = userEvent.setup();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const list = screen.getByRole("navigation", { name: "Theme files" });
    const groups = within(list).getByRole("tablist", { name: "File groups" });
    // Name plus file count; the fixture has 5 pages, 2 partials, 1 style, 1 script, 1 asset and
    // 2 other, and no config file, so no Config tab.
    expect(within(groups).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Pages5",
      "Partials2",
      "Styles1",
      "Scripts1",
      "Assets1",
      "Other2",
    ]);
    // Opens on the selected file's group (index → Pages).
    expect(within(groups).getByRole("tab", { name: /^Pages/ })).toHaveAttribute("aria-selected", "true");
    expect(within(list).queryByRole("button", { name: "styles.css" })).not.toBeInTheDocument();

    // Non-page/partial entries keep their extension — `styles` vs `styles.css` is the distinction
    // an author needs in a Styles list.
    await user.click(within(groups).getByRole("tab", { name: /^Styles/ }));
    expect(within(groups).getByRole("tab", { name: /^Styles/ })).toHaveAttribute("aria-selected", "true");
    expect(within(list).getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "theme-explore-group-style");
    expect(within(list).getByRole("button", { name: "styles.css" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "index" })).not.toBeInTheDocument();
    await user.click(within(groups).getByRole("tab", { name: /^Scripts/ }));
    expect(within(list).getByRole("button", { name: "main.js" })).toBeInTheDocument();
  });

  it("opens on the group of a selected file outside Pages", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ selected: "js/main.js" })} />);
    expect(screen.getByRole("tab", { name: /^Scripts/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "main.js" })).toHaveAttribute("aria-current", "true");
  });

  it("collapses a long group behind Show all, and expands it on click", async () => {
    const user = userEvent.setup();
    const manyAssets: ThemeExploreFile[] = Array.from({ length: 14 }, (_, i) => ({
      path: `assets/icon-${i}.svg`, label: `icon-${i}.svg`, kind: "asset", readable: false, editable: false,
      resettable: true, modified: false, published: null, collidingContent: null,
    }));
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ files: manyAssets, selected: "assets/icon-0.svg" })}
      />
    );
    expect(screen.getAllByRole("button", { name: /^icon-/ })).toHaveLength(10);
    const more = screen.getByRole("button", { name: "Show all (14)" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(screen.getAllByRole("button", { name: /^icon-/ })).toHaveLength(14);
    expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
  });

  it("puts no Show all under a short group", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    expect(screen.queryByRole("button", { name: /^Show all/ })).not.toBeInTheDocument();
  });

  it("refuses to put a binary file in the editor, offering the preview instead", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "screenshots/index.png", view: "html" })}
      />
    );
    // A textarea here would show mojibake, and saving it back would corrupt the file.
    expect(screen.queryByRole("textbox", { name: "Theme file source" })).not.toBeInTheDocument();
    expect(screen.getByText(/binary file/i)).toBeInTheDocument();
  });
});

describe("reset to original", () => {
  it("asks before resetting, and does not reset on the click that opens the prompt", async () => {
    const user = userEvent.setup();
    const openResetConfirm = vi.fn();
    const reset = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ openResetConfirm, reset })}
      />
    );
    // "Reset index" — filename-qualified (2026-08-11 toolbar restructure), not bare "Reset"; see
    // the "toolbar buttons are bound to the file" describe block below for the dedicated coverage.
    await user.click(screen.getByRole("button", { name: "Reset index" }));
    expect(openResetConfirm).toHaveBeenCalledTimes(1);
    // The whole point of the confirmation: the destructive call has NOT happened yet.
    expect(reset).not.toHaveBeenCalled();
  });

  it("warns that work will be lost, and names the exact file", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ resetConfirmOpen: true, selected: "pages/about.html" })}
      />
    );
    expect(screen.getByText(/will be lost/i)).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
    // Named explicitly rather than "this file" — the prompt must never be ambiguous about its target.
    expect(screen.getByText("pages/about.html")).toBeInTheDocument();
  });

  it("offers no Reset for a file the author added, which has no original to restore", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/mine.html" })}
      />
    );
    // Absent rather than disabled: a greyed-out Reset invites "why can't I?", absence just means
    // the option does not apply.
    expect(screen.queryByRole("button", { name: /^reset/i })).not.toBeInTheDocument();
  });

  it("offers no Reset for a resettable file whose bytes still match its original", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "nav.html" })}
      />
    );
    // `nav.html` has a catalog original (`resettable: true`) but `modified: false`: a reset would
    // change nothing, so the button is absent for the same reason it is for an author-added file.
    expect(screen.queryByRole("button", { name: /^reset/i })).not.toBeInTheDocument();
  });

  it("marks exactly the modified files in the file list, with a tooltip saying why", async () => {
    const user = userEvent.setup();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const list = screen.getByRole("navigation", { name: "Theme files" });
    const expectMarked = (label: string, marked: boolean) => {
      const row = within(list).getByRole("button", { name: label }).closest("li") as HTMLElement;
      const dot = within(row).queryByRole("img", { name: "Modified" });
      if (marked) expect(dot).toHaveAttribute("title", "Modified from the original");
      else expect(dot).not.toBeInTheDocument();
    };
    // Pages shows first: `index` and `about` differ from their originals; `mine` has no original.
    expect(within(list).getAllByRole("img", { name: "Modified" })).toHaveLength(2);
    expectMarked("index", true);
    expectMarked("about", true);
    expectMarked("mine", false);
    // Resettable-but-identical (`nav`): not marked.
    await user.click(within(list).getByRole("tab", { name: /^Partials/ }));
    expectMarked("nav", false);
    await user.click(within(list).getByRole("tab", { name: /^Styles/ }));
    expectMarked("styles.css", true);
  });

  // Only one group's chips are on screen at a time, so a group tab carries a dot when any file in it
  // is modified. Decorative (`aria-hidden`): the per-file marker inside the group is the named one.
  it("dots exactly the group tabs that hold a modified file", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const dotted = screen
      .getAllByRole("tab")
      .filter((tab) => tab.querySelector(".theme-explore-group-modified"))
      .map((tab) => tab.id);
    expect(dotted).toEqual(["theme-explore-group-page", "theme-explore-group-style"]);
  });
});

/**
 * `other` read-only (2026-08-11 owner ask, for the catch-all group specifically). Scripts used to
 * share this same read-only-to-edit treatment, but 2026-08-29 (owner ask: "we need the ability to
 * edit CSS and JS for the themes") reversed that for `script` specifically — see the "editable" test
 * below for the new expectation, and the "per-file overflow menu" describe block further down for why
 * script's NAME/EXISTENCE (rename/delete) is still locked even though its content is not.
 */
describe("read-only groups (other)", () => {
  it("explains that a bundled inherited template is read-only and shows its source without Save", () => {
    const file = { ...FILES[2], inherited: true, editable: false, resettable: false, modified: null };
    renderExplore({ files: [file], selected: file.path, view: "html", source: "<h1>Bundled</h1>" });
    expect(screen.getByText(/inherited from the bundled theme.*read-only/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Theme file source (read-only)")).toHaveValue("<h1>Bundled</h1>");
    expect(screen.getByLabelText("Theme file source (read-only)")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /more actions/i })).not.toBeInTheDocument();
  });

  it("shows an 'other'-group file (e.g. NOTICE.md) in a read-only viewer, with a generic reason", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "NOTICE.md", view: "html" })}
      />
    );
    expect(screen.queryByText(/binary file/i)).not.toBeInTheDocument();
    expect(screen.getByText(/read-only in explore/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Theme file source (read-only)")).toHaveAttribute("readonly");
  });

  it("hides the Save button entirely for a read-only file — not just disabled", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "NOTICE.md", view: "html" })}
      />
    );
    expect(screen.queryByRole("button", { name: /^save/i })).not.toBeInTheDocument();
  });

  it("still shows the Save button for an editable file", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/about.html", view: "html" })}
      />
    );
    expect(screen.getByRole("button", { name: /saved|save/i })).toBeInTheDocument();
  });
});

/**
 * Regression for the 2026-08-29 reversal: a script now renders through the SAME editable path an
 * ordinary page does — a plain textarea with an `onChange`, no read-only notice, and a Save button.
 * This is exactly what the OLD "shows a script's source in a read-only viewer..." test (removed here)
 * used to assert the OPPOSITE of; that assertion would now fail against the current controller/UI.
 */
describe("scripts are editable (2026-08-29)", () => {
  it("shows a script's source in an editable textarea, not the read-only viewer", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "js/main.js", view: "html" })}
      />
    );
    expect(screen.queryByText(/binary file/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/read-only in explore/i)).not.toBeInTheDocument();
    const textarea = screen.getByLabelText("Theme file source") as HTMLTextAreaElement;
    expect(textarea).not.toHaveAttribute("readonly");
  });

  it("shows the Save button for a script, same as any other editable file", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "js/main.js", view: "html", dirty: true })}
      />
    );
    expect(screen.getByRole("button", { name: /save main\.js/i })).toBeInTheDocument();
  });
});

/** The ⋮ menu (Copy/Rename/Delete) and double-click-to-rename — Copy/Rename were 2026-08-11's owner
 *  ask; Delete is 2026-08-29's. */
describe("per-file overflow menu — copy, rename, and delete", () => {
  /**
   * The ⋮ trigger is revealed by CSS (`:hover`/`:focus-within`/`[aria-expanded]`), which jsdom does
   * not compute — not testable directly here. What IS testable, and is the one piece of that reveal
   * logic actually driven by React state rather than pure CSS interaction, is that the SELECTED
   * row's own `.is-active` class (the state class `.theme-explore-file-row.is-active .row-menu-trigger`
   * keys off) tracks `selected` correctly. A regression here (e.g. `is-active` applied to the wrong
   * row) would make the CSS rule's live-browser behavior wrong regardless of the rule itself.
   */
  it("marks only the selected file's row is-active, for the CSS reveal rule to key off", () => {
    render(
      <ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ selected: "pages/about.html" })} />
    );
    const aboutRow = screen.getByRole("button", { name: "about" }).closest("li");
    const indexRow = screen.getByRole("button", { name: "index" }).closest("li");
    expect(aboutRow).toHaveClass("theme-explore-file-row", "is-active");
    expect(indexRow).toHaveClass("theme-explore-file-row");
    expect(indexRow).not.toHaveClass("is-active");
  });

  // 2026-09-14: in the HTML view a clicked file stays unopened until its text lands (see the hook's
  // `highlightedPath`), so the list must follow the click, not the file still open in the editor.
  it("highlights the clicked file's row while its text is still loading, not the file still open", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/index.html", highlightedPath: "pages/about.html" })}
      />
    );
    const aboutButton = screen.getByRole("button", { name: "about" });
    const indexRow = screen.getByRole("button", { name: "index" }).closest("li");
    expect(aboutButton.closest("li")).toHaveClass("is-active");
    expect(aboutButton).toHaveAttribute("aria-current", "true");
    expect(indexRow).not.toHaveClass("is-active");
  });

  it("offers Copy, Rename, and Delete for every file, including identity-locked ones (script)", async () => {
    const user = userEvent.setup();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    await user.click(screen.getByRole("tab", { name: /^Scripts/ }));
    await user.click(screen.getByRole("button", { name: /more actions for main\.js/i }));
    expect(screen.getByRole("menuitem", { name: "Copy" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
  });

  it("Delete in the ⋮ menu calls openDeleteConfirm with that file's path", async () => {
    const user = userEvent.setup();
    const openDeleteConfirm = vi.fn();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ openDeleteConfirm })} />);
    await user.click(screen.getByRole("button", { name: /more actions for about/i }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(openDeleteConfirm).toHaveBeenCalledWith("pages/about.html");
  });

  it("Copy in the ⋮ menu calls copyFile with that file's path", async () => {
    const user = userEvent.setup();
    const copyFile = vi.fn();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ copyFile })} />);
    await user.click(screen.getByRole("button", { name: /more actions for about/i }));
    await user.click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(copyFile).toHaveBeenCalledWith("pages/about.html");
  });

  it("Rename in the ⋮ menu calls startRename with that file's path", async () => {
    const user = userEvent.setup();
    const startRename = vi.fn();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ startRename })} />);
    await user.click(screen.getByRole("button", { name: /more actions for about/i }));
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(startRename).toHaveBeenCalledWith("pages/about.html");
  });

  it("double-clicking a filename calls startRename — the fast path the owner asked for alongside the menu", async () => {
    const user = userEvent.setup();
    const startRename = vi.fn();
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ startRename })} />);
    await user.dblClick(screen.getByRole("button", { name: "about" }));
    expect(startRename).toHaveBeenCalledWith("pages/about.html");
  });

  it("renders an inline text input in place of the filename while that file is being renamed", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ renamingPath: "pages/about.html", renameDraft: "about" })}
      />
    );
    expect(screen.getByDisplayValue("about")).toBeInTheDocument();
    // The plain filename button for THIS file is replaced, not just covered — only one control for
    // "about" should exist at a time.
    expect(screen.queryByRole("button", { name: "about" })).not.toBeInTheDocument();
    // A different file's row is unaffected.
    expect(screen.getByRole("button", { name: "index" })).toBeInTheDocument();
  });

  it("typing in the rename input calls setRenameDraft", async () => {
    const user = userEvent.setup();
    const setRenameDraft = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ renamingPath: "pages/about.html", renameDraft: "about", setRenameDraft })}
      />
    );
    await user.type(screen.getByDisplayValue("about"), "x");
    expect(setRenameDraft).toHaveBeenCalledWith("aboutx");
  });

  it("Enter commits the rename, Escape abandons it", async () => {
    const user = userEvent.setup();
    const commitRename = vi.fn();
    const cancelRename = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() =>
          controller({ renamingPath: "pages/about.html", renameDraft: "about-us", commitRename, cancelRename })
        }
      />
    );
    const input = screen.getByDisplayValue("about-us");
    await user.type(input, "{Enter}");
    expect(commitRename).toHaveBeenCalledTimes(1);
    expect(cancelRename).not.toHaveBeenCalled();

    await user.type(input, "{Escape}");
    expect(cancelRename).toHaveBeenCalledTimes(1);
  });
});

/**
 * Regression test for this batch's RowMenu wiring (last screen in the "wire every `<RowMenu>` call
 * site" workstream — see `taxonomy/__tests__/taxonomy-agent-drive.unit.test.tsx` for the original
 * finding this reuses). Drives the real `executePageCapability` and the real `createDomPageDriver`,
 * not `userEvent`.
 *
 * KNOWN GAP (documented fully in `taxonomy-agent-drive.unit.test.tsx`): `RowMenu` portals its
 * dropdown to `document.body`, while Tovu's real agent bridge (`App.hooks.ts`) scopes its driver to
 * `contentEl` on purpose — narrower than `document.body`. The trigger is discoverable and clickable
 * through that scoped root; the item it reveals is not. Asserted directly below (`root: container`,
 * matching `contentEl`) rather than against `document.body`, which would hide the gap.
 */
describe("driving the per-file RowMenu through page.* verbs", () => {
  interface FoundElement {
    handle: string;
    role?: string;
    label: string;
  }

  async function handlesOf(driver: ReturnType<typeof createDomPageDriver>): Promise<string[]> {
    const result = (await executePageCapability({ driver, capabilityId: "page.find_elements", input: {} })) as { elements: FoundElement[] };
    return result.elements.map((element) => element.handle);
  }

  it("publishes a distinct, clickable handle per file, path-derived and shared across groups", async () => {
    // "index"/"about" (pages) here; "nav" (partial) is behind its group tab since 2026-10-11 — see
    // the next test, which proves the handle is computed once across ALL files, not per group.
    const { container } = render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    await screen.findByRole("button", { name: "about" });
    // Scoped to `container`, the same way `App.hooks.ts` scopes the real bridge to `contentEl`
    // rather than `document.body` — see this block's own doc comment above.
    const driver = createDomPageDriver({ root: container, pages: {} });

    const before = await handlesOf(driver);
    expect(before).toContain("theme-explore-file-pages-index-html-menu");
    expect(before).toContain("theme-explore-file-pages-about-html-menu");
    expect(before).not.toContain("theme-explore-file-nav-html-menu");
    // Distinct handles — path-derived, not position-derived. A duplicate would not fail loudly; it
    // would make `page.click` silently resolve to whichever menu the DOM reaches first (see
    // `buildAgentListHandles`'s own doc comment).
    expect(new Set(before).size).toBe(before.length);
    expect(before).not.toContain("theme-explore-file-pages-about-html-menu-item-copy");

    // The trigger itself IS reachable and clickable through the scoped root — an ordinary
    // descendant of `container`, not portaled.
    await executePageCapability({ driver, capabilityId: "page.click", input: { handle: "theme-explore-file-pages-about-html-menu" } });
    await driver.settle?.({});

    // Through the production-shaped scoped root, the opened item is still invisible — not because
    // the click failed, but because `RowMenu` rendered it into `document.body`, outside `container`.
    const afterScoped = await handlesOf(driver);
    expect(afterScoped).not.toContain("theme-explore-file-pages-about-html-menu-item-copy");

    // Proves the click DID work and the item DOES exist — just unreachable via the scoped root
    // above. Never used by the real bridge; shown here only to isolate the cause.
    const bodyDriver = createDomPageDriver({ root: document.body, pages: {} });
    const bodyHandles = await handlesOf(bodyDriver);
    expect(bodyHandles).toContain("theme-explore-file-pages-about-html-menu-item-copy");
    // "about"'s own item, not "index"'s — "index"'s menu was never opened.
    expect(bodyHandles).not.toContain("theme-explore-file-pages-index-html-menu-item-copy");
  });

  // An assistant reaches another group's files the way a person does: through the group tab's own
  // handle. The file's menu handle is the same path-derived one it would have in any group.
  it("publishes a handle per group tab that brings that group's file handles into view", async () => {
    const { container } = render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    await screen.findByRole("button", { name: "about" });
    // ARIA exposes a tab; agent metadata exposes the supported click verb for this button.
    expect(container.querySelector("#theme-explore-group-partial")).toHaveAttribute("data-agent-role", "button");
    const driver = createDomPageDriver({ root: container, pages: {} });
    const before = await handlesOf(driver);
    expect(before).toEqual(expect.arrayContaining(["theme-explore-group-page", "theme-explore-group-partial", "theme-explore-group-asset"]));

    await executePageCapability({ driver, capabilityId: "page.click", input: { handle: "theme-explore-group-partial" } });
    await driver.settle?.({});

    const after = await handlesOf(driver);
    expect(after).toContain("theme-explore-file-nav-html-menu");
    expect(after).not.toContain("theme-explore-file-pages-about-html-menu");
  });
});

/** Renaming a page changes its public URL — the one rename outcome this screen warns about before
 *  it happens, the same way Reset warns before it destroys work. */
describe("page rename URL-change warning", () => {
  it("is not shown until commitRename has diverted into it", () => {
    // `ConfirmDialog` renders its body markup regardless of `open` — same native-`<dialog>` shape as
    // the fullscreen preview dialog above in this file — so the check is the `open` attribute
    // (queried directly, like that dialog's own tests do; `getByRole` treats a `<dialog>` without
    // `open` as outside the accessibility tree, so it cannot find content inside one either).
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const dialogs = Array.from(document.querySelectorAll("dialog.confirm-dialog"));
    const dialog = dialogs.find((d) => d.textContent?.includes("Rename this page?"));
    expect(dialog?.hasAttribute("open")).toBe(false);
  });

  it("names both the source path and the new name once it is open", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() =>
          controller({ pageRenameWarning: { path: "pages/about.html", name: "about-us.html" } })
        }
      />
    );
    expect(screen.getByText(/changes its public url/i)).toBeInTheDocument();
    expect(screen.getByText("pages/about.html")).toBeInTheDocument();
    expect(screen.getByText("about-us.html")).toBeInTheDocument();
  });

  it("confirming calls confirmPageRename; cancelling calls cancelPageRenameWarning without it", async () => {
    const user = userEvent.setup();
    const confirmPageRename = vi.fn();
    const cancelPageRenameWarning = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() =>
          controller({
            pageRenameWarning: { path: "pages/about.html", name: "about-us.html" },
            confirmPageRename,
            cancelPageRenameWarning,
          })
        }
      />
    );
    await user.click(screen.getByRole("button", { name: "Rename page" }));
    expect(confirmPageRename).toHaveBeenCalledTimes(1);
    expect(cancelPageRenameWarning).not.toHaveBeenCalled();
  });

  it("Cancel dismisses the rename warning without confirming the rename", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderExplore({ pageRenameWarning: { path: "pages/about.html", name: "about-us.html" } });
    const dialog = screen.getByRole("button", { name: "Rename page" }).closest("dialog")!;
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ctrl.cancelPageRenameWarning).toHaveBeenCalledTimes(1);
    expect(ctrl.confirmPageRename).not.toHaveBeenCalled();
  });
});

/**
 * Delete confirmation (2026-08-29 owner ask) — same "name the exact target, unconditional pause"
 * shape Reset's own dialog above uses, since delete is the one operation on this screen with no undo
 * at all (this repo keeps no theme-file revision history).
 */
describe("delete confirmation", () => {
  it("is not shown until openDeleteConfirm sets a target", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const dialogs = Array.from(document.querySelectorAll("dialog.confirm-dialog"));
    const dialog = dialogs.find((d) => d.textContent?.includes("Delete this file?"));
    expect(dialog?.hasAttribute("open")).toBe(false);
  });

  it("names the exact file pending delete, and asks for confirmation", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ deleteTarget: "pages/about.html" })}
      />
    );
    expect(screen.getByText(/are you sure you want to delete/i)).toBeInTheDocument();
    expect(screen.getByText("pages/about.html")).toBeInTheDocument();
    expect(screen.getByText(/moves the file to the theme's trash.*can be restored/i)).toBeInTheDocument();
    expect(screen.getByText(/ask the assistant to restore it/i)).toBeInTheDocument();
    expect(screen.queryByText(/permanently removes|no way to get it back/i)).not.toBeInTheDocument();
  });

  it("confirming calls confirmDelete; cancelling calls closeDeleteConfirm without it", async () => {
    const user = userEvent.setup();
    const confirmDelete = vi.fn();
    const closeDeleteConfirm = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() =>
          controller({ deleteTarget: "pages/about.html", confirmDelete, closeDeleteConfirm })
        }
      />
    );
    await user.click(screen.getByRole("button", { name: "Delete file" }));
    expect(confirmDelete).toHaveBeenCalledTimes(1);
    expect(closeDeleteConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /cancel/i }));
    expect(closeDeleteConfirm).toHaveBeenCalledTimes(1);
    expect(confirmDelete).toHaveBeenCalledTimes(1);
  });
});

/**
 * 2026-08-11 toolbar restructure (owner-approved): `← All themes` becomes a button, and Save/Reset
 * move up beside it into the same row instead of docking to the Preview/HTML tab row below. The one
 * requirement that keeps a page-level toolbar honest about acting on a per-FILE screen: both buttons
 * carry the selected file's own name in their label.
 */
describe("toolbar restructure — back button plus file-bound Save/Reset", () => {
  it("renders the back control as a button, not a bare link", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller()} />);
    const back = screen.getByRole("button", { name: "All themes" });
    expect(back.tagName).toBe("BUTTON");
  });

  // Owner, 2026-10-11: "just make it a back arrow to the left, and leave the Saved and Reset buttons
  // where they are" — an icon-only arrow named by aria-label/title, first in the header, before the
  // title block, and no longer inside the Save/Reset row.
  it("renders 'All themes' as an icon-only back arrow at the header's left, outside the Save/Reset row", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ selected: "pages/about.html" })} />);
    const back = screen.getByRole("button", { name: "All themes" });
    expect(back).toHaveTextContent(/^$/);
    expect(back).toHaveAttribute("title", "All themes");
    const header = back.closest(".theme-explore-header") as HTMLElement;
    expect(header.firstElementChild).toBe(back);
    expect(back.closest(".page-actions")).toBeNull();
    expect(screen.getByRole("button", { name: "Saved" }).closest(".theme-explore-header-actions")).not.toBeNull();
  });

  it("labels Save with the selected file's name, and calls save() on click", async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/about.html", dirty: true, save })}
      />
    );
    const button = screen.getByRole("button", { name: "Save about" });
    expect(button).toHaveClass("btn-primary");
    await user.click(button);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("labels Reset with the selected file's name", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/about.html" })}
      />
    );
    expect(screen.getByRole("button", { name: "Reset about" })).toBeInTheDocument();
  });

  it("Save reads 'Saved' (not the filename label) once the file is no longer dirty", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ selected: "pages/about.html", dirty: false })}
      />
    );
    expect(screen.getByRole("button", { name: "Saved" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save about" })).not.toBeInTheDocument();
  });
});

/**
 * Every error on this screen (rename refusal, name collision, containment rejection, a save/reset
 * failure) shares one presentation now: a `Toast`, not the full-width inline banner this used to be
 * (2026-08-11, owner: "it should be a toast" — see `use-theme-explore.hooks.ts`'s `lockedRenameReason`
 * for the rename-refusal case specifically, which is what actually produces `error` for this screen
 * in practice).
 */
describe("error toast", () => {
  it("renders the error as an alert-role toast, not the old inline banner", () => {
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ error: "theme.json can't be renamed — every theme requires this exact file to load at all." })}
      />
    );
    const toast = screen.getByRole("alert");
    expect(toast).toHaveTextContent("theme.json can't be renamed");
    // Not a second, competing presentation of the same message.
    expect(document.querySelectorAll(".notice.error").length).toBe(0);
  });

  it("dismissing the toast calls dismissError", async () => {
    const user = userEvent.setup();
    const dismissError = vi.fn();
    render(
      <ThemeExplore
        themeId="novice"
        useThemeExploreHook={() => controller({ error: "boom", dismissError })}
      />
    );
    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(dismissError).toHaveBeenCalledTimes(1);
  });

  it("renders nothing error-shaped when there is no error", () => {
    render(<ThemeExplore themeId="novice" useThemeExploreHook={() => controller({ error: null })} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

/**
 * The publish toggle for the selected page (2026-08-30 owner ask, restyled the same day from a
 * two-button Off/Published segmented control to a single iOS-style switch — "Can the publish just
 * be a toggle rather than the tab... a green toggle, Apple style"). Replaces the invented
 * `_unpublished/` folder convention with a real control.
 *
 * Three shapes, not two: absent entirely for a file the publish question never applies to at all (a
 * partial, a stylesheet, …); a DISABLED "locked" switch with its reason in the ⓘ tooltip (owner,
 * 2026-10-11 — it used to be visible text beside the switch) for a page that exists
 * but can never be independently toggled (`index`/`404`/a declared template shell) — the regression
 * this pass specifically closes, see the "locked pages" block below; and a live, enabled switch for
 * a real candidate page.
 */
describe("publish toggle — the selected page's publish state", () => {
  it("shows nothing at all for a file the publish question does not apply to", () => {
    for (const path of ["nav.html", "css/styles.css", "js/main.js", "NOTICE.md", "screenshots/index.png"]) {
      renderExplore({ selected: path });
      expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    }
  });

  /**
   * The regression block: `index`/`404`/a declared template shell used to fall into the exact same
   * `published === null` bucket as a stylesheet or an image, so the control vanished for all of them
   * alike — the owner selected `404` specifically, saw nothing, and concluded the publish feature
   * hadn't shipped at all. Each of these three now gets a PRESENT, disabled switch with a reason
   * instead of silently disappearing.
   */
  describe("locked pages — present and disabled, never silently absent", () => {
    it("shows a disabled, ON switch with a reason for the theme's home page (index)", () => {
      renderExplore({ selected: "pages/index.html" });
      const toggle = screen.getByRole("switch", { name: "Publish index" });
      expect(toggle).toHaveAttribute("aria-checked", "true");
      expect(toggle).toBeDisabled();
      expect(screen.getByText("Home page fallback — shown at / until one of your pages is set as the home page")).toBeInTheDocument();
    });

    it("shows a disabled, ON switch with a reason for the site's error page (404) — regression for the exact bug reported: selecting 404 showed no control at all", () => {
      renderExplore({ selected: "pages/404.html" });
      const toggle = screen.getByRole("switch", { name: "Publish 404" });
      expect(toggle).toHaveAttribute("aria-checked", "true");
      expect(toggle).toBeDisabled();
      expect(screen.getByText("Always published — error page")).toBeInTheDocument();
    });

    it("shows a disabled, OFF switch with a reason for a declared template shell — it has no independent public route at all, unlike index/404", () => {
      renderExplore({ selected: "pages/blog-post.html" });
      const toggle = screen.getByRole("switch", { name: "Publish blog-post" });
      expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(toggle).toBeDisabled();
      expect(screen.getByText("Not a standalone page — used as a content template")).toBeInTheDocument();
    });

    it.each([
      ["pages/404.html", "Publish 404", "Always published — error page"],
      ["pages/blog-post.html", "Publish blog-post", "Not a standalone page — used as a content template"],
    ])("puts %s's reason ONLY in the ⓘ tooltip — the row is just Publish, the switch and ⓘ (owner, 2026-10-11)", (path, switchName, reason) => {
      renderExplore({ selected: path });
      const row = screen.getByText("Publish").closest(".theme-explore-publish-toggle") as HTMLElement;
      // No visible reason text in the row: the only copy of it is InfoTip's hidden description span.
      expect(within(row).getByText(reason)).not.toBeVisible();
      expect(row.querySelector(".theme-explore-publish-reason")).toBeNull();
      // The ⓘ is named by the reason, and the switch still announces it as its description.
      expect(within(row).getByRole("button", { name: reason })).toHaveTextContent("ⓘ");
      expect(within(row).getByRole("switch", { name: switchName })).toHaveAccessibleDescription(reason);
    });

    it("clicking a locked switch never calls setPagePublished", async () => {
      const user = userEvent.setup();
      const setPagePublished = vi.fn();
      renderExplore({ selected: "pages/404.html", setPagePublished });
      // A disabled button does not dispatch click at all — asserts the DOM-level guarantee this
      // control's own handler additionally guards against explicitly (see `ThemeExplorePublishToggle`).
      await user.click(screen.getByRole("switch", { name: "Publish 404" }));
      expect(setPagePublished).not.toHaveBeenCalled();
    });
  });

  it("shows an enabled, ON switch for a page that is currently published", () => {
    renderExplore({ selected: "pages/about.html" });
    const toggle = screen.getByRole("switch", { name: "Publish about" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toBeDisabled();
  });

  it("shows an enabled, OFF switch for a page that is currently unpublished", () => {
    renderExplore({ selected: "pages/mine.html" });
    const toggle = screen.getByRole("switch", { name: "Publish mine" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).not.toBeDisabled();
  });

  it("clicking the switch calls setPagePublished(false) for the currently published selected page", async () => {
    const user = userEvent.setup();
    const setPagePublished = vi.fn();
    renderExplore({ selected: "pages/about.html", setPagePublished });
    await user.click(screen.getByRole("switch", { name: "Publish about" }));
    expect(setPagePublished).toHaveBeenCalledWith(false);
  });

  it("clicking the switch calls setPagePublished(true) for the currently unpublished selected page", async () => {
    const user = userEvent.setup();
    const setPagePublished = vi.fn();
    renderExplore({ selected: "pages/mine.html", setPagePublished });
    await user.click(screen.getByRole("switch", { name: "Publish mine" }));
    expect(setPagePublished).toHaveBeenCalledWith(true);
  });

  it("disables the switch while a publish round trip is in flight", () => {
    renderExplore({ selected: "pages/about.html", publishing: true });
    expect(screen.getByRole("switch", { name: "Publish about" })).toBeDisabled();
  });

  it("renders the switch on the SAME toolbar row as the Preview/HTML tabs, immediately beside them — not the old separate row below", () => {
    renderExplore({ selected: "pages/about.html" });
    const tablist = screen.getByRole("tablist", { name: "Editor view" });
    const toggle = screen.getByRole("switch", { name: "Publish about" });
    const start = tablist.closest(".theme-explore-toolbar-start");
    expect(start).not.toBeNull();
    expect(toggle.closest(".theme-explore-toolbar-start")).toBe(start);
    // The old dedicated second row is gone entirely, not just hidden.
    expect(document.querySelector(".theme-explore-publish-row")).not.toBeInTheDocument();
  });

  /**
   * The "what is Publish" info icon (owner ask, 2026-08-30) — one explanation for the whole control,
   * so it renders for BOTH shapes {@link ThemeExplorePublishToggle} can take (a live toggle and a
   * locked switch), not just the enabled case. Reuses `InfoTip` (`components/InfoTip.tsx`), which
   * already carries its own dedicated a11y test suite (`InfoTip.unit.test.tsx` — open/close on
   * hover/focus/Escape, accessible name via `aria-label`); these tests cover only this CALL SITE:
   * that the icon is actually wired in with the right copy, in the right place, for every state.
   */
  describe("publish info tooltip", () => {
    const PUBLISH_INFO_LABEL =
      "Whether this page has its own live URL on your site. Theme pages start off, because a theme ships generic placeholder content rather than yours. Turn one on once you've made it your own.";

    it("renders after the switch, not between the label and the switch, for a live toggle", () => {
      renderExplore({ selected: "pages/about.html" });
      const row = screen.getByText("Publish").closest(".theme-explore-publish-toggle") as HTMLElement;
      expect(row).not.toBeNull();
      const icon = within(row).getByLabelText(PUBLISH_INFO_LABEL);
      const switchEl = within(row).getByRole("switch", { name: "Publish about" });
      // DOM order, not just co-presence. The icon follows the switch (owner, 2026-08-30, revising
      // an earlier "right after Publish": "i wanted you to have the info icon after the toggle").
      expect(
        switchEl.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    // Owner, 2026-10-11: a locked page's one ⓘ carries its own reason instead (see the "locked
    // pages" block above) — the general text is about turning a page on, which it can't do.
    it("is replaced by the page's own reason for a LOCKED page (404) — still exactly one ⓘ in the row", () => {
      renderExplore({ selected: "pages/404.html" });
      expect(screen.queryByLabelText(PUBLISH_INFO_LABEL)).not.toBeInTheDocument();
      const row = screen.getByText("Publish").closest(".theme-explore-publish-toggle") as HTMLElement;
      expect(within(row).getAllByRole("button")).toHaveLength(1);
      expect(within(row).getByRole("button", { name: "Always published — error page" })).toBeInTheDocument();
    });

    it("is reachable and openable by keyboard alone, not hover-only", () => {
      renderExplore({ selected: "pages/about.html" });
      expect(screen.queryByText(PUBLISH_INFO_LABEL)).not.toBeInTheDocument();
      const icon = screen.getByLabelText(PUBLISH_INFO_LABEL);
      // `fireEvent` (auto-`act()`-wrapped by RTL) rather than a raw `.focus()` call, so the resulting
      // `useInfoTip` state update is flushed before the assertion — the same open-on-focus path
      // `InfoTip.unit.test.tsx`'s own "opens on focus" case proves for the component in isolation;
      // this is the call-site wiring check.
      fireEvent.focus(icon);
      expect(screen.getByText(PUBLISH_INFO_LABEL)).toBeInTheDocument();
    });
  });
});

/**
 * 2026-10-10 (owner: "Get rid of that card completely"): a theme page whose URL a content record
 * already claims no longer gets a `.notice.warning` card under the toolbar ("… is this site's home
 * page, so visitors see it at / instead of this theme page …" + an "Open …" link). The only
 * surviving signal is the Publish toggle's own hint, which for `index` reads "Not shown —
 * {title} is your home page" (`selectedFilePublishState` → `homeFallbackPublishReason`) — since
 * 2026-10-11 only in the toggle's ⓘ tooltip, not as visible text (owner).
 */
describe("no slug-collision card — a content record claims this page's own URL", () => {
  const HOME_PAGE = { id: "home-1", slug: "/", title: "Home", kind: "page" as const };
  const POST = { id: "post-1", slug: "mine", title: "What Is Tovu?", kind: "post" as const };

  function filesWithCollision(path: string, collidingContent: { id: string; slug: string; title: string; kind: "post" | "page" }) {
    return FILES.map((f) => (f.path === path ? { ...f, collidingContent } : f));
  }

  function expectNoCollisionCard() {
    expect(document.querySelector(".theme-explore-slug-collision-warning")).not.toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="theme-explore-slug-collision-warning"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="theme-explore-slug-collision-open-record"]')).not.toBeInTheDocument();
    expect(screen.queryByText(/instead of this theme page/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open (Home|What Is Tovu\?)/ })).not.toBeInTheDocument();
  }

  it("shows no card for index while a Page is the home page, but keeps the hint as the Publish toggle's ⓘ tooltip (not visible text)", () => {
    renderExplore({ selected: "pages/index.html", files: filesWithCollision("pages/index.html", HOME_PAGE) });
    expectNoCollisionCard();
    expect(screen.getByRole("switch", { name: "Publish index" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Not shown — Home is your home page" })).toHaveTextContent("ⓘ");
    expect(screen.getByText("Not shown — Home is your home page")).not.toBeVisible();
  });

  it.each([
    ["an UNPUBLISHED page", "pages/mine.html"],
    ["a PUBLISHED page", "pages/about.html"],
  ])("shows no card for %s that a content record shares the URL of", (_label, path) => {
    renderExplore({ selected: path, files: filesWithCollision(path, POST) });
    expectNoCollisionCard();
  });
});

describe("editable HTML source textarea", () => {
  it("shows the cookie consent warning for a direct script while keeping its source editable", () => {
    const source = '<script src="/widget.js"></script>';
    renderExplore({ view: "html", selected: "pages/index.html", source });
    expect(screen.getByText(/load without asking visitors for cookie consent/)).toBeVisible();
    const editor = screen.getByRole("textbox", { name: "Theme file source" });
    expect(editor).toHaveValue(source);
    expect(editor).not.toHaveAttribute("readonly");
  });

  it("calls setSource as the operator types", async () => {
    const user = userEvent.setup();
    const setSource = vi.fn();
    renderExplore({ view: "html", selected: "pages/index.html", source: "", setSource });

    const textarea = screen.getByRole("textbox", { name: "Theme file source" });
    await user.type(textarea, "x");

    expect(setSource).toHaveBeenCalledWith("x");
  });

  it("shows an empty read-only source, never the editable textarea, while the source is not loaded", () => {
    renderExplore({ view: "html", selected: "pages/index.html", source: "<p>stale</p>", sourceLoaded: false });

    expect(screen.queryByRole("textbox", { name: "Theme file source" })).not.toBeInTheDocument();
    const textarea = screen.getByLabelText("Theme file source (read-only)");
    expect(textarea).toHaveAttribute("readonly");
    expect(textarea).toHaveValue("");
    expect(screen.queryByText("This file type is read-only in Explore.")).not.toBeInTheDocument();
  });
});

describe("ThemeExploreDirectionsNotice — no stored original", () => {
  const noOriginal: ThemeExploreDetail = {
    id: "novice",
    name: "Novice",
    apiVersion: undefined,
    status: "valid",
    errors: [],
    hasOriginal: false,
  };

  it("shows nothing when the theme has a stored original (the default)", () => {
    renderExplore();
    expect(screen.queryByText(/nothing can be reset/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save as original" })).not.toBeInTheDocument();
  });

  it("warns that nothing can be reset and offers to save the theme as its original", async () => {
    const user = userEvent.setup();
    const saveOriginal = vi.fn(async () => {});
    renderExplore({ detail: noOriginal, saveOriginal });

    expect(screen.getByText("This theme has no stored original, so nothing can be reset.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save as original" }));
    expect(saveOriginal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /copy/i })).not.toBeInTheDocument();
  });

  it("disables the button and says Saving… while the save is in flight", () => {
    renderExplore({ detail: noOriginal, savingOriginal: true });
    const button = screen.getByRole("button", { name: "Saving…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });
});

describe("ThemeExploreStatusNotice — theme failing to load", () => {
  it("shows nothing when the theme's status is valid (the default)", () => {
    renderExplore();
    expect(screen.queryByText("This theme is not loading:")).not.toBeInTheDocument();
  });

  it("shows the theme's own errors when its status is not valid", () => {
    renderExplore({
      detail: {
        id: "novice",
        name: "Novice",
        apiVersion: undefined,
        status: "error",
        errors: ["theme.json is not valid JSON", "missing pages/index.html"],
        hasOriginal: true,
      },
    });
    expect(screen.getByText(/This theme is not loading:/)).toBeInTheDocument();
    expect(screen.getByText(/theme\.json is not valid JSON; missing pages\/index\.html/)).toBeInTheDocument();
  });
});

describe("Preview/HTML view tabs", () => {
  it("clicking the HTML tab calls setView", async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    renderExplore({ setView });

    await user.click(screen.getByRole("tab", { name: "HTML" }));

    expect(setView).toHaveBeenCalledWith("html");
  });

  it("clicking the Preview tab calls setView", async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    renderExplore({ view: "html", setView });

    await user.click(screen.getByRole("tab", { name: "Preview" }));

    expect(setView).toHaveBeenCalledWith("preview");
  });

  /** Hand-rolled `.segmented` tablist markup, so a35ce9f12's `TabBar` keyboard fix never reached
   *  it: no arrow keys, and both buttons were separate native tab stops. */
  it("ArrowRight moves to the next view tab and takes focus with it", async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    renderExplore({ setView });

    screen.getByRole("tab", { name: "Preview" }).focus();
    await user.keyboard("{ArrowRight}");

    expect(setView).toHaveBeenCalledWith("html");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "HTML" }));
  });

  it("End moves to the last view tab and Home back to the first", async () => {
    const user = userEvent.setup();
    const setView = vi.fn();
    renderExplore({ setView });

    screen.getByRole("tab", { name: "Preview" }).focus();
    await user.keyboard("{End}");
    expect(setView).toHaveBeenLastCalledWith("html");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "HTML" }));

    await user.keyboard("{Home}");
    expect(setView).toHaveBeenLastCalledWith("preview");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));
  });

  it("keeps one roving tab stop: only the active view tab is in the native Tab order", () => {
    renderExplore({ view: "html" });

    expect(screen.getByRole("tab", { name: "HTML" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("tabindex", "-1");
  });
});

describe("reset confirm dialog — confirming actually resets", () => {
  it("clicking 'Reset file' in the confirm dialog calls reset()", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    renderExplore({ resetConfirmOpen: true, reset });

    await user.click(screen.getByRole("button", { name: "Reset file" }));

    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe("the 'All themes' back arrow navigates back to the theme list", () => {
  it.each([false, true])("consults the unsaved-edit guard before navigating back (%s)", async (allowed) => {
    const origin = "/admin/themes/explore?theme=novice";
    window.history.replaceState(null, "", origin);
    try {
      const user = userEvent.setup();
      const confirmLeave = vi.fn(() => allowed);
      renderExplore({ dirty: true, confirmLeave });
      await user.click(screen.getByRole("button", { name: "All themes" }));
      expect(confirmLeave).toHaveBeenCalledTimes(1);
      expect(window.location.pathname + window.location.search).toBe(allowed ? "/admin/themes" : origin);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("clicking it navigates via the SPA router instead of a full page load", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=novice");
    const user = userEvent.setup();
    renderExplore();

    await user.click(screen.getByRole("button", { name: "All themes" }));

    expect(window.location.pathname).toBe("/admin/themes");
    window.history.replaceState(null, "", "/");
  });
});

describe("toolbar and status states", () => {
  it("says Saving… on the Save button while a save runs, and Resetting… on Reset while a reset runs", () => {
    renderExplore({ dirty: true, saving: true, resetting: true });
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Resetting…" })).toBeDisabled();
  });

  it("names the macOS save shortcut on Apple platforms", () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, "platform");
    Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true });
    try {
      renderExplore({ dirty: true });
      expect(screen.getByTitle("Save (⌘S)")).toBeInTheDocument();
    } finally {
      if (original) Object.defineProperty(window.navigator, "platform", original);
      else delete (window.navigator as { platform?: string }).platform;
    }
  });

  it("names the Ctrl save shortcut on a host with no navigator (SSR), or one without a platform", () => {
    vi.stubGlobal("navigator", undefined);
    try {
      renderExplore({ dirty: true });
      expect(screen.getByTitle("Save (Ctrl+S)")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
    cleanup();
    vi.stubGlobal("navigator", {});
    try {
      renderExplore({ dirty: true });
      expect(screen.getByTitle("Save (Ctrl+S)")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a success notice as a toast", () => {
    renderExplore({ notice: "Saved index." });
    expect(screen.getByText("Saved index.")).toBeInTheDocument();
  });

  it("shows only the load error when the theme detail never arrived", () => {
    renderExplore({ detail: undefined, error: "Theme novice could not be read." });
    expect(screen.getByText("Theme novice could not be read.")).toHaveClass("notice", "error");
  });
});

describe("Explore — remaining file-list and resolution states", () => {
  it("shows the active-theme lookup failure as an error notice, still offering the Themes link", async () => {
    const presentation = vi.spyOn(themesApi, "getPresentation").mockRejectedValue(new Error("Presentation settings unavailable"));
    try {
      render(<ThemeExplore themeId="" useThemeExploreHook={() => controller()} />);
      const message = await screen.findByText("Presentation settings unavailable");
      expect(message.closest(".notice")).toHaveClass("error");
      expect(screen.getByRole("link", { name: "Themes" })).toBeInTheDocument();
    } finally {
      presentation.mockRestore();
    }
  });

  it("labels Copy as Copying… on the row whose copy is in flight", async () => {
    const user = userEvent.setup();
    renderExplore({ copyingPath: "pages/index.html" });
    await user.click(screen.getByRole("button", { name: "More actions for index" }));
    expect(screen.getByRole("menuitem", { name: "Copying…" })).toBeInTheDocument();
  });

  it("gives every file-row control a distinct accessible name when filenames match", () => {
    const paths = ["css/blog/styles.css", "css/shop/styles.css"];
    const sample = FILES.find(file => file.kind === "style")!;
    renderExplore({ files: paths.map(path => ({ ...sample, path })), selected: paths[0] });
    const list = within(screen.getByRole("navigation", { name: "Theme files" })).getByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    for (const role of ["button", "link"] as const) {
      const controls = rows.flatMap(row => within(row).queryAllByRole(role));
      const names = controls.map(control => computeAccessibleName(control));
      expect(names).not.toContain("");
      expect(new Set(names).size, names.join(", ")).toBe(names.length);
    }
  });

  it("moves between file groups with the arrow keys", async () => {
    const user = userEvent.setup();
    renderExplore();
    const tablist = screen.getByRole("tablist", { name: "File groups" });
    const tabs = within(tablist).getAllByRole("tab");
    const active = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    tabs[active]!.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(within(tablist).getAllByRole("tab")[(active + 1) % tabs.length]).toHaveAttribute("aria-selected", "true"));
  });

  it("selects no group tab and labels no panel for a theme with no files", () => {
    renderExplore({ files: [], selected: null });
    const tablist = screen.queryByRole("tablist", { name: "File groups" });
    for (const tab of tablist ? within(tablist).queryAllByRole("tab") : []) expect(tab).toHaveAttribute("aria-selected", "false");
    expect(document.getElementById("theme-explore-files-panel")).not.toHaveAttribute("aria-labelledby");
  });
});

describe("Explore — Save with no file selected", () => {
  it("offers a plain Save (no file name) when edits exist but no file is selected", () => {
    renderExplore({ selected: null, dirty: true });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
});
