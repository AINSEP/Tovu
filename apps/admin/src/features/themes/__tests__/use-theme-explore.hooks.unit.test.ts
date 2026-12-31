import { lockedPublishReason } from "../../pages/lib/theme-page-publish-state";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultAdminLocalePort } from "@/hooks/admin-locale-dependencies.hooks";
import { themesApi } from "@/features/themes/api/themes-api";
import { ApiError } from "@/lib/admin-http/request";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";

import { t as translateThemes } from "../themes-i18n";
import { createFakeThemeExplorePort } from "../hooks/theme-explore-dependencies.hooks";
import type { ThemeExplorePort } from "../hooks/theme-explore-port.hooks";
import {
  canResetThemeFile,
  dispatchPublishToggle,
  isThemeFileModified,
  loadedFileAfterRename,
  publishToggleTipLabel,
  requestedSelectionMove,
  selectedFilePublishState,
  shouldAdoptRefreshedText,
  shouldAwaitFileText,
  themeExploreHtmlMode,
  useThemeExplore,
  useWiredThemeExplore,
  withServerModifiedState,
  type RequestedSelectionMove,
  type SelectionHoldSnapshot,
  type ThemeExploreController,
  type ThemeExploreFile,
} from "../hooks/use-theme-explore.hooks";
import { THEME_FILES_RESOURCE } from "../rules";
import { publishThemePreviewRefresh, resetThemePreviewRefresh } from "../theme-preview-refresh";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file `useThemeExplore` driven against the injected `ThemeExplorePort`, no `fetch` stub and no
 * `api` spy. `ThemeExplore.unit.test.tsx` covers the component's own rendering entirely through a
 * full-controller fake on `useThemeExploreHook` (never the real hook), so this is the first test
 * to exercise `useThemeExplore` itself.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useThemeExplore — injected port (no fetch stub, no api spy)", () => {
  it("preserves inherited read-only metadata while loading bundled source", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "render/pages/future.html", group: "page", readable: true, editable: false,
        resettable: false, inherited: true }],
      contents: { "render/pages/future.html": "<h1>Bundled</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (key) => key } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Bundled</h1>"));
    expect(result.current.files[0]).toMatchObject({ inherited: true, editable: false, resettable: false });
    expect(result.current.sourceLoaded).toBe(true);
  });

  it("loads detail/files from the injected port and never touches the real api client", async () => {
    const getDetailSpy = vi.spyOn(themesApi, "getThemeDetail");
    const port = createFakeThemeExplorePort({
      detail: { id: "basic", name: "Basic", tier: "declarative", status: "active", errors: [], hasOriginal: true },
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));

    await waitFor(() => expect(result.current.detail?.name).toBe("Basic"));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    expect(result.current.selected).toBe("pages/index.html");
    expect(getDetailSpy).not.toHaveBeenCalled();
  });

  it("routes save through the injected port and clears dirty", async () => {
    const putSpy = vi.spyOn(themesApi, "putThemeFile");
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    expect(result.current.dirty).toBe(true);

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.dirty).toBe(false);
    expect(result.current.notice).toBe("Saved pages/index.html");
    expect(putSpy).not.toHaveBeenCalled();
  });

  /**
   * Negative verification (per this refactor's own required check): temporarily replacing
   * `port.getThemeDetail(...)`/`port.putThemeFile(...)` in `use-theme-explore.hooks.ts` with direct
   * calls to the real `api` import and re-running this suite fails both assertions above (no real
   * network in this test env) — see this feature's commit/handoff report for the recorded run.
   */
  it("stays with detail null while the injected port's detail call is still pending", () => {
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = () => new Promise(() => {});
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    expect(result.current.detail).toBeNull();
    expect(result.current.files).toEqual([]);
  });

  /**
   * Regression (owner-reported, 2026-08-12): clicking a `.liquid` template in Explore downloaded the
   * file instead of previewing it. Root cause traced to the server's theme-detail listing route
   * (`explore.ts`'s `TEXT_READABLE_EXTENSIONS`), which did not include `.liquid` and so reported
   * `readable: false` for every templated-tier `.liquid` file — sending `ThemeExplore.tsx`'s
   * `previewSrcFor` down the "not readable" branch that points an iframe straight at the raw,
   * `application/octet-stream`-served `/theme-assets/...` URL (see that function's own doc comment).
   *
   * First fixed with a client-side override in `mapDetailFiles` (this hook); moved server-side
   * 2026-08-12 once `.liquid` joined `TEXT_READABLE_EXTENSIONS`, so this hook is back to a plain
   * passthrough and the fixture below mirrors what the server now ACTUALLY returns
   * (`readable: true`) rather than a value this hook has to correct. Kept as its own test (not
   * folded into the generic passthrough case) because a `.liquid` template's read-only-preview
   * round trip is exactly the behavior the owner reported broken — a regression here should read as
   * "the liquid preview bug is back", not as an anonymous passthrough failure.
   */
  it("fetches a .liquid template's source once the server reports it readable (server is the source of truth, not a client override)", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        // Mirrors exactly what `explore.ts`'s `describeThemeFile` returns for a templated-tier
        // `.liquid` file today: `other` group (no `pages/`/`.css`/`.m?js`/`.c?js`/config-json/root-
        // html match), `readable: true` (extension now IN `TEXT_READABLE_EXTENSIONS`), `editable:
        // false` (`other` is one of `READ_ONLY_GROUPS` — readability changed, writability did not).
        { path: "templates/entry.liquid", group: "other", readable: true, editable: false, resettable: true },
      ],
      contents: {
        "pages/index.html": "<h1>Home</h1>",
        "templates/entry.liquid": "{% render_block component: \"tovu/site-header\" %}",
      },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "storefront", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    const liquidFile = result.current.files.find((f) => f.path === "templates/entry.liquid");
    expect(liquidFile?.readable).toBe(true);
    // `editable` is untouched — the server's write gate (`isThemeFileWritable`) still refuses a PUT
    // for `.liquid`, so this stays a read-only preview, not a new edit surface.
    expect(liquidFile?.editable).toBe(false);

    act(() => result.current.select("templates/entry.liquid"));
    await waitFor(() => expect(result.current.source).toBe('{% render_block component: "tovu/site-header" %}'));
  });

  /**
   * Negative companion to the test above: if the server ever regresses `.liquid` back to
   * `readable: false` (e.g. someone reverts the `TEXT_READABLE_EXTENSIONS` entry), this hook must
   * NOT silently paper over it anymore — the client-side override was removed on purpose, so the
   * source fetch effect (gated on `readable`) must skip the request, matching how it already
   * behaves for any other non-readable file.
   */
  it("does NOT override a .liquid file back to readable if the server reports readable: false (override was removed, not relocated)", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "templates/entry.liquid", group: "other", readable: false, editable: false, resettable: true }],
      contents: { "templates/entry.liquid": "{% render_block component: \"tovu/site-header\" %}" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "storefront", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    const liquidFile = result.current.files.find((f) => f.path === "templates/entry.liquid");
    expect(liquidFile?.readable).toBe(false);

    act(() => result.current.select("templates/entry.liquid"));
    // No override left to fetch the source — stays blank, same as any other non-readable file.
    await waitFor(() => expect(result.current.selected).toBe("templates/entry.liquid"));
    expect(result.current.source).toBe("");
  });
});

/**
 * 2026-08-19 architecture audit findings 1 & 2: `startRename`'s client-side pre-check
 * (`LOCKED_RENAME_PATHS`) used to hardcode v1's `pages/index.html` unconditionally — no test in this
 * file exercised it before this addition. Now derived from `resolveThemeLayout` (the same
 * `@jini-ai/cms/themes/layout` resolver the server route uses), keyed off `detail.apiVersion` from the port's
 * own response, so a v2 theme's `render/pages/index.html` is locked too instead of silently allowing
 * an inline rename the server would then refuse with a round trip.
 */
/**
 * `?page=` preselection (2026-08-27, owner request) — the Theme Pages tab's URL cell now links here
 * with the page it names, so Explore has to open ON that page instead of always on the theme's
 * index. Matched on the file's LABEL (basename minus `.html`), which is exactly the key
 * `presentation/get.ts` builds `activeThemeStaticPageIds` from (`Object.keys(theme.pages)`, and
 * `theme.ts` keys that map by `file.slice(0, -".html".length)`) — so the same id round-trips through
 * the URL for a v1 theme's `pages/x.html` and a v2 theme's `render/pages/x.html` alike, without this
 * hook having to know which layout it is looking at.
 */
describe("useThemeExplore — ?page= preselection", () => {
  const FILES = [
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/404.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/theme.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "render/pages/index.html": "<h1>Home</h1>",
    "render/pages/404.html": "<h1>Not found</h1>",
    "css/theme.css": "body{}",
  };

  it("opens the page named by pageId, resolving the bare id against a v2 render/pages/ layout", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "404" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/404.html");
    await waitFor(() => expect(result.current.source).toBe("<h1>Not found</h1>"));
  });

  /**
   * Owner-reported bug (verbatim URL: `?theme=basic&page=signin.html` opened the theme's `404`
   * page instead of `signin`, with no indication anything was wrong). Root cause:  `?page=`'s old
   * matcher compared the raw value straight against a page's LABEL and nothing else, so a value
   * that still carries the `.html` extension a bare `?page=` link never has matched nothing at all.
   * The shared resolver's third form — a page label with `.html` appended back on — is the fix.
   */
  it("resolves a pageId that still carries its .html extension against the bare page label (owner-reported bug)", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "404.html" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/404.html");
    expect(result.current.error).toBeNull();
  });

  /**
   * 2026-08-31 owner-reported bug fix: a `pageId` that names nothing this theme has used to fall
   * back to the default with NO indication anything was wrong — the exact silent-mismatch shape the
   * owner's own `?page=about.html` report was about (see `theme-explore-url.hooks.ts`'s file header
   * for the full trace). It still falls back to the default selection (never "nothing"), but now
   * surfaces an explicit miss instead of pretending the requested page was found.
   */
  it("falls back to the default selection when pageId names a page this theme does not have, and surfaces the miss", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "nope" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/index.html");
    expect(result.current.error).toBe('"nope" isn\'t a page or file in this theme.');
  });

  it("never resolves a pageId onto a non-page file, so ?page=theme.css cannot open a stylesheet — and surfaces the miss, since a bare label cannot address it", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "theme.css" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/index.html");
    expect(result.current.error).toBe('"theme.css" isn\'t a page or file in this theme.');
  });

  it("keeps the pre-existing default selection when no pageId is supplied at all", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/index.html");
  });

  it("resolves pageId 'index' to the theme's own index page — the one id that is not its own site route", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "index" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/index.html");
  });
});

/**
 * `defaultSelectedPath`'s own apiVersion fix (2026-08-31, verified live against the real `basic`
 * theme at `http://localhost:5173/admin/themes/explore?theme=basic`). The server
 * (`listThemeFiles`, `theme-files.ts`) returns a theme's files ALPHABETICALLY SORTED, so a v2
 * theme's page files arrive in an order where `"404.html"` sorts before every other page,
 * `"index.html"` included. `defaultSelectedPath` used to look for the literal v1 path
 * `pages/index.html` only, so on a v2 theme that check always missed and fell through to "the
 * first page in file order" — silently landing on 404 for every bare `?theme=basic` visit, not
 * just a mismatched `?page=`/`?file=`. `FILES` below is deliberately declared in that same
 * (404-before-index) order, matching production, so a regression here reproduces the real bug
 * instead of being masked by a fixture that happens to list `index` first.
 */
describe("useThemeExplore — default selection resolves the v2 index page regardless of file order", () => {
  const FILES = [
    { path: "render/pages/404.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "render/pages/404.html": "<h1>Not found</h1>",
    "render/pages/about.html": "<h1>About</h1>",
    "render/pages/index.html": "<h1>Home</h1>",
  };

  it("opens the index page, not the alphabetically-first page, for a v2 theme with no page/file param", async () => {
    const port = createFakeThemeExplorePort({
      detail: { id: "basic", name: "Basic", tier: "static", status: "valid", errors: [], hasOriginal: true, apiVersion: 2 },
      files: FILES,
      contents: CONTENTS,
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/index.html");
    expect(result.current.error).toBeNull();
  });
});

/**
 * `?file=` (2026-08-30, owner ask) — the general, full-relative-path deep link that supersedes
 * `?page=`'s bare-id-only, pages-only mechanism: `theme.json`/`tokens.json`/CSS/JS all live in the
 * same file list, and a bare id has no way to address any of those. Matched on the exact PATH, not a
 * label, so filenames repeating across directories (a partial and a page sharing a name) never
 * collide.
 */
describe("useThemeExplore — ?file= preselection", () => {
  const FILES = [
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/404.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "theme.json", group: "config" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "render/pages/index.html": "<h1>Home</h1>",
    "render/pages/404.html": "<h1>Not found</h1>",
    "theme.json": "{}",
  };

  it("opens the exact file named by fileId, extension and all", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "render/pages/404.html" })
    );
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/404.html");
  });

  it("can address a non-page file — something ?page= structurally cannot do", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "theme.json" }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("theme.json");
  });

  it("takes priority over pageId when both are present", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "index", fileId: "render/pages/404.html" })
    );
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/404.html");
  });

  it("falls back through pageId, then the ordinary default, when fileId names nothing this theme has", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "does/not-exist.html", pageId: "404" })
    );
    await waitFor(() => expect(result.current.selected).not.toBeNull());
    expect(result.current.selected).toBe("render/pages/404.html");
  });
});

/**
 * `select` mirrors the selection into the address bar (2026-08-30 owner ask, refined 2026-08-31 per
 * the owner's own "these URLs are ugly ... they should just be `?theme=basic&page=signin`" report)
 * — `?page=<label>` for an ordinary page, `?file=<path>` for anything else, bookmarkable, shareable,
 * and agent-addressable either way. `history.replaceState`, not this app's `navigate()` — see
 * `writeThemeExploreSelectionToUrl`'s own doc (`theme-explore-url.hooks.ts`) for why routing this
 * through `navigate()` would make every sidebar click re-trigger the initial-load effect and refetch
 * the whole theme.
 */
describe("useThemeExplore — select writes the selection back to the address bar", () => {
  const FILES = [
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/theme.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "render/pages/index.html": "<h1>Home</h1>",
    "render/pages/about.html": "<h1>About</h1>",
    "css/theme.css": "body{}",
  };

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("selecting a page writes the short ?page=<label> form — the owner's own ask", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());

    act(() => result.current.select("render/pages/about.html"));

    const params = new URLSearchParams(window.location.search);
    expect(params.get("page")).toBe("about");
    expect(params.get("file")).toBeNull();
    expect(params.get("theme")).toBe("basic");
    expect(result.current.selected).toBe("render/pages/about.html");
  });

  it("selecting a non-page file writes the full ?file=<path> form — a bare label cannot address it", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());

    act(() => result.current.select("css/theme.css"));

    const params = new URLSearchParams(window.location.search);
    expect(params.get("file")).toBe("css/theme.css");
    expect(params.get("page")).toBeNull();
    expect(params.get("theme")).toBe("basic");
  });

  it("clears a stale ?file= when selecting a page, so the two links in the URL can never disagree", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&file=render/pages/index.html");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());

    act(() => result.current.select("render/pages/about.html"));

    const params = new URLSearchParams(window.location.search);
    expect(params.get("file")).toBeNull();
    expect(params.get("page")).toBe("about");
  });

  it("clears a stale ?page= when selecting a non-page file, so the two links in the URL can never disagree", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&page=index");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());

    act(() => result.current.select("css/theme.css"));

    const params = new URLSearchParams(window.location.search);
    expect(params.get("page")).toBeNull();
    expect(params.get("file")).toBe("css/theme.css");
  });

  it("does not add a new history entry — replaceState, not pushState", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const lengthBefore = window.history.length;
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).not.toBeNull());

    act(() => result.current.select("render/pages/about.html"));

    expect(window.history.length).toBe(lengthBefore);
  });
});

/**
 * `select` refuses to silently discard a dirty buffer (Opus themes+widgets review, OPEN item 1):
 * clicking another file while the open one has unsaved edits used to drop them with no prompt at
 * all. `confirmLeave` (from the shared `useDirtyGuard`) is now consulted first.
 */
describe("useThemeExplore — select guards a dirty buffer before switching files", () => {
  const FILES = [
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "render/pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "render/pages/index.html": "<h1>Home</h1>",
    "render/pages/about.html": "<h1>About</h1>",
  };

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("prompts and stays on the dirty file when the operator declines", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    expect(result.current.dirty).toBe(true);

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => result.current.select("render/pages/about.html"));

    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(result.current.selected).toBe("render/pages/index.html");
    expect(result.current.source).toBe("<h1>Changed</h1>");
  });

  it("words the leave prompt with the screen's translator", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const t = (key: string) => translateThemes({ locale: "es", key });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => result.current.select("render/pages/about.html"));
    expect(confirmSpy).toHaveBeenCalledWith("Tienes cambios sin guardar. ¿Salir sin guardar?");
  });

  it("switches files once the operator confirms leaving the dirty buffer", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    vi.spyOn(window, "confirm").mockReturnValue(true);

    act(() => result.current.select("render/pages/about.html"));

    await waitFor(() => expect(result.current.selected).toBe("render/pages/about.html"));
    await waitFor(() => expect(result.current.source).toBe("<h1>About</h1>"));
  });

  it("never prompts when the buffer is clean", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    const confirmSpy = vi.spyOn(window, "confirm");
    act(() => result.current.select("render/pages/about.html"));

    await waitFor(() => expect(result.current.selected).toBe("render/pages/about.html"));
    expect(confirmSpy).not.toHaveBeenCalled();
  });
  // Bug class (11-02 o2/lane C): every path that switches the open file must consult confirmLeave.
  // `copyFile` opens the new copy, and used to do it without asking, so a dirty buffer was lost.
  it("copyFile prompts first and, when declined, neither copies nor drops the dirty buffer", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const copySpy = vi.spyOn(port, "copyThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => { await result.current.copyFile("render/pages/about.html"); });

    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(copySpy).not.toHaveBeenCalled();
    expect(result.current.selected).toBe("render/pages/index.html");
    expect(result.current.source).toBe("<h1>Changed</h1>");
  });

  it("copyFile copies and opens the copy once the operator confirms leaving the dirty buffer", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const copySpy = vi.spyOn(port, "copyThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    await act(async () => { await result.current.copyFile("render/pages/about.html"); });

    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(copySpy).toHaveBeenCalledExactlyOnceWith({ themeId: "basic", path: "render/pages/about.html" });
    expect(result.current.selected).toBe("render/pages/about-1.html");
  });

  it("copyFile never prompts when the buffer is clean", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    const confirmSpy = vi.spyOn(window, "confirm");
    await act(async () => { await result.current.copyFile("render/pages/about.html"); });

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(result.current.selected).toBe("render/pages/about-1.html");
  });
});

/**
 * `setPagePublished` (2026-08-30 owner ask) — the real publish/unpublish mechanism. Acts on the
 * SELECTED file's page implicitly, matching `save`/`reset`'s own shape, and patches `files` locally
 * from the response rather than refetching the whole theme (see the hook's own doc comment for why a
 * refetch would learn nothing a full theme reload doesn't already guarantee).
 */
describe("useThemeExplore — setPagePublished", () => {
  const FILES = [
    { path: "render/pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true, published: null },
    { path: "render/pages/pricing.html", group: "page" as const, readable: true, editable: true, resettable: true, published: true },
    { path: "css/theme.css", group: "style" as const, readable: true, editable: true, resettable: true, published: null },
  ];
  const CONTENTS = {
    "render/pages/index.html": "<h1>Home</h1>",
    "render/pages/pricing.html": "<h1>Pricing</h1>",
    "css/theme.css": "body{}",
  };

  it("unpublishes the selected page through the port and patches its own file entry", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const setPagePublishedSpy = vi.spyOn(port, "setPagePublished");
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "render/pages/pricing.html" })
    );
    await waitFor(() => expect(result.current.selected).toBe("render/pages/pricing.html"));

    await act(async () => {
      await result.current.setPagePublished(false);
    });

    expect(setPagePublishedSpy).toHaveBeenCalledWith({ themeId: "basic", page: "pricing", published: false });
    const pricing = result.current.files.find((f) => f.path === "render/pages/pricing.html");
    expect(pricing?.published).toBe(false);
    expect(result.current.notice).toBe("Unpublished pricing");
    // No other file's own state is disturbed.
    const index = result.current.files.find((f) => f.path === "render/pages/index.html");
    expect(index?.published).toBeNull();
  });

  it("is a no-op for a selected file with no publish state at all (not a candidate page)", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const setPagePublishedSpy = vi.spyOn(port, "setPagePublished");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "css/theme.css" }));
    await waitFor(() => expect(result.current.selected).toBe("css/theme.css"));

    await act(async () => {
      await result.current.setPagePublished(true);
    });

    expect(setPagePublishedSpy).not.toHaveBeenCalled();
  });

  it("surfaces a port failure as error and leaves the file's state unchanged", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    port.setPagePublished = () => Promise.reject(new Error("theme is tier 'declarative'"));
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "render/pages/pricing.html" })
    );
    await waitFor(() => expect(result.current.selected).toBe("render/pages/pricing.html"));

    await act(async () => {
      await result.current.setPagePublished(false);
    });

    expect(result.current.error).toBe("theme is tier 'declarative'");
    expect(result.current.files.find((f) => f.path === "render/pages/pricing.html")?.published).toBe(true);
  });
});

/**
 * `collidingContent` (2026-08-30) — the slug-collision signal `describeThemeFile` reports
 * alongside `published`, mapped through the exact same absent/undefined-normalizes-to-null idiom
 * `mapDetailFiles` already applies to `published` (see that function's own doc comment).
 */
describe("useThemeExplore — collidingContent mapping", () => {
  it("passes through a wire-provided collidingContent unchanged", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        {
          path: "pages/about.html",
          group: "page" as const,
          readable: true,
          editable: true,
          resettable: true,
          published: true,
          collidingContent: { id: "post-1", slug: "about", title: "What Is Tovu?", kind: "post" },
        },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    expect(result.current.files[0].collidingContent).toEqual({
      id: "post-1",
      slug: "about",
      title: "What Is Tovu?",
      kind: "post",
    });
  });

  it("normalizes an absent collidingContent to null, same as published", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/signin.html", group: "page" as const, readable: true, editable: true, resettable: true, published: true },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    expect(result.current.files[0].collidingContent).toBeNull();
  });

  it("normalizes an absent published to null too — the same ?? null idiom, its own call site", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "css/theme.css", group: "style" as const, readable: true, editable: true, resettable: true }],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    // Strict `toBeNull()`, not merely falsy — `mapDetailFiles`'s contract is `boolean | null`, never
    // `undefined`, and only a strict check can tell "normalized to null" apart from "the ?? was
    // silently dropped and this is still undefined".
    expect(result.current.files[0].published).toBeNull();
  });
});

describe("useThemeExplore — modified mapping", () => {
  it("passes a wire-provided modified: true and modified: false through unchanged", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true, modified: true },
        { path: "css/theme.css", group: "style" as const, readable: true, editable: true, resettable: true, modified: false },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    expect(result.current.files.map((f) => [f.path, f.modified])).toEqual([
      ["pages/index.html", true],
      ["css/theme.css", false],
    ]);
  });

  it("normalizes an absent modified to null, the same ?? null idiom as published", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/mine.html", group: "page" as const, readable: true, editable: true, resettable: false }],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    expect(result.current.files[0].modified).toBeNull();
  });
});

describe("useThemeExplore — startRename's client-side lock mirrors the server's apiVersion-aware required files", () => {
  it("v1 (apiVersion undefined): locks pages/index.html, allows an ordinary page", async () => {
    const port = createFakeThemeExplorePort({
      detail: { id: "t", name: "T", tier: "static", status: "valid", errors: [], hasOriginal: true },
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("pages/index.html"));
    expect(result.current.renamingPath).toBeNull();
    // Exact match, not a loose /can't be renamed/ regex — the index page gets its OWN "exact page"
    // wording (`lockedIdentityChangeReason`'s first branch), distinct from the generic "exact file"
    // message every OTHER required file gets. A loose regex can't tell the two apart, which is
    // exactly what let this branch go untested before (mutation-sweep flagged it).
    expect(result.current.error).toBe(
      "pages/index.html can't be renamed — every theme requires this exact page to load at all."
    );

    act(() => result.current.startRename("pages/about.html"));
    expect(result.current.renamingPath).toBe("pages/about.html");
  });

  it("v2 (apiVersion: 2): locks render/pages/index.html, allows an ordinary render/pages page", async () => {
    const port = createFakeThemeExplorePort({
      detail: {
        id: "basic",
        name: "Basic",
        tier: "static",
        status: "valid",
        errors: [],
        hasOriginal: true,
        apiVersion: 2,
      },
      files: [
        { path: "render/pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "render/pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("render/pages/index.html"));
    expect(result.current.renamingPath).toBeNull();
    expect(result.current.error).toBe(
      "render/pages/index.html can't be renamed — every theme requires this exact page to load at all."
    );

    act(() => result.current.startRename("render/pages/about.html"));
    // A v2 theme's ordinary page must still be renamable — only its required index page is locked.
    expect(result.current.renamingPath).toBe("render/pages/about.html");
  });
});

/**
 * `commitRename` funnels into `performRename` with no guard against a second rename (on a
 * different file) starting before the first settles — network completion order does not have to
 * match click/start order. Same bug class `use-sites.hooks.ts`'s `activate` and
 * `use-themes.hooks.ts`'s `activate`/`download` were fixed for; see `performRename`'s
 * `renameSettlement` doc comment.
 */
describe("useThemeExplore — rename race safety", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
    { path: "css/b.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];

  it("the LAST-started rename wins even when an earlier rename's response arrives after it", async () => {
    const deferred: Record<string, { resolve: (value: { path: string }) => void }> = {};
    const port = createFakeThemeExplorePort({
      files: FILES,
      contents: { "pages/index.html": "<html></html>" },
    });
    port.renameThemeFile = vi.fn(({ themeId: _themeId, path: _sourcePath, name }: { themeId: string; path: string; name: string }) => {
      return new Promise<{ path: string }>((resolve) => {
        deferred[name] = { resolve };
      });
    });

    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    // Two renames started back to back, before the first settles: a.css -> a2.css first,
    // b.css -> b2.css second — b2 is the operator's actual, final action.
    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("a2.css"));
    act(() => result.current.commitRename());

    act(() => result.current.startRename("css/b.css"));
    act(() => result.current.setRenameDraft("b2.css"));
    act(() => result.current.commitRename());

    await waitFor(() => expect(port.renameThemeFile).toHaveBeenCalledTimes(2));

    // Network settles OUT of start order: b2 (started LAST) resolves first; a2 (started first)
    // resolves after it.
    await act(async () => {
      deferred["b2.css"].resolve({ path: "css/b2.css" });
    });
    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b2.css"));

    await act(async () => {
      deferred["a2.css"].resolve({ path: "css/a2.css" });
    });
    // Give a2.css's now-stale settlement a chance to land before asserting nothing changed.
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The operator's LAST-started rename (b2) must still be what is shown — a2's late-arriving
    // response must not overwrite it just because it settled second.
    expect(result.current.notice).toBe("Renamed to css/b2.css");
    expect(result.current.renaming).toBe(false);
  });

  it("a stale FAILED rename settling after a newer, successful rename must not resurrect a stale error", async () => {
    const deferred: Record<string, { reject: (reason: unknown) => void; resolveOk: (value: { path: string }) => void }> = {};
    const port = createFakeThemeExplorePort({
      files: FILES,
      contents: { "pages/index.html": "<html></html>" },
    });
    port.renameThemeFile = vi.fn(({ themeId: _themeId, path: _sourcePath, name }: { themeId: string; path: string; name: string }) => {
      return new Promise<{ path: string }>((resolve, reject) => {
        deferred[name] = { reject, resolveOk: resolve };
      });
    });

    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("a2.css"));
    act(() => result.current.commitRename());

    act(() => result.current.startRename("css/b.css"));
    act(() => result.current.setRenameDraft("b2.css"));
    act(() => result.current.commitRename());

    await waitFor(() => expect(port.renameThemeFile).toHaveBeenCalledTimes(2));

    // The LAST-started rename (b2) succeeds first.
    await act(async () => {
      deferred["b2.css"]!.resolveOk({ path: "css/b2.css" });
    });
    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b2.css"));
    expect(result.current.error).toBeNull();

    // The stale, superseded a2 rename now fails — its error must not resurrect over b2's
    // already-successful, already-displayed outcome.
    await act(async () => {
      deferred["a2.css"]!.reject(new Error("failed to rename file"));
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.error).toBeNull();
    expect(result.current.notice).toBe("Renamed to css/b2.css");
  });

  /**
   * The `finally` block's own stale-settlement guard is a THIRD, independent check from the
   * success/catch guards above (same shape `use-themes.hooks.ts`'s `activate`/`download` finally
   * guards document) — a test that only checks the FINAL `renaming` value can't tell whether this
   * guard fired, since both outcomes converge to the same end state. It only diverges from a no-op
   * when the stale call settles WHILE the newer one is still in flight.
   */
  it("a stale rename settling while a newer rename is still pending must not clear renaming early", async () => {
    const deferred: Record<string, { resolve: (value: { path: string }) => void }> = {};
    const port = createFakeThemeExplorePort({
      files: FILES,
      contents: { "pages/index.html": "<html></html>" },
    });
    port.renameThemeFile = vi.fn(({ themeId: _themeId, path: _sourcePath, name }: { themeId: string; path: string; name: string }) => {
      return new Promise<{ path: string }>((resolve) => {
        deferred[name] = { resolve };
      });
    });

    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("a2.css"));
    act(() => result.current.commitRename());

    act(() => result.current.startRename("css/b.css"));
    act(() => result.current.setRenameDraft("b2.css"));
    act(() => result.current.commitRename());

    await waitFor(() => expect(port.renameThemeFile).toHaveBeenCalledTimes(2));
    expect(result.current.renaming).toBe(true);

    // a2 (stale) settles now, while b2's own call is STILL pending.
    await act(async () => {
      deferred["a2.css"]!.resolve({ path: "css/a2.css" });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // b2's rename has not settled yet — renaming must still read true, not be cleared by a2's
    // stale settlement.
    expect(result.current.renaming).toBe(true);

    await act(async () => {
      deferred["b2.css"]!.resolve({ path: "css/b2.css" });
    });
    await waitFor(() => expect(result.current.renaming).toBe(false));
  });
});

/**
 * `copyFile`'s OLD in-flight guard (`copyingPath !== null`) was state-based, so a genuine
 * same-tick double-fire (two calls landing in the same synchronous tick, before React re-renders
 * with `copyingPath` reflecting the first call) could still slip both past it — the same narrower
 * weakness `use-sites.hooks.ts`'s `createSite` had before `bac64077`. See `copyFile`'s
 * `copyingRef` doc comment.
 */
describe("useThemeExplore — copyFile same-tick double-fire safety", () => {
  it("two synchronous copyFile calls on the same path in ONE tick must not both reach the port", async () => {
    const FILES = [
      { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
      { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
    ];
    const port = createFakeThemeExplorePort({ files: FILES, contents: { "pages/index.html": "<html></html>" } });
    const copyThemeFile = vi.fn(port.copyThemeFile.bind(port));
    port.copyThemeFile = copyThemeFile;

    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    // Both calls fire synchronously in the SAME callback, before React re-renders with
    // `copyingPath` reflecting the first call — genuinely the same tick, not two `act()`s.
    act(() => {
      void result.current.copyFile("css/a.css");
      void result.current.copyFile("css/a.css");
    });

    await waitFor(() => expect(result.current.copyingPath).toBeNull());

    expect(copyThemeFile).toHaveBeenCalledTimes(1);
  });
});

/**
 * Delete (2026-08-29 owner ask, alongside Copy/Rename). `openDeleteConfirm` mirrors `startRename`'s
 * own client-side pre-check shape almost exactly — same `lockedIdentityPaths`/`IDENTITY_LOCKED_GROUPS`
 * gate, same "refuse inline with a toast instead of opening the UI" behavior for a locked file — so
 * this suite mirrors the rename-lock suite above, plus `confirmDelete`'s own round trip.
 */
describe("useThemeExplore — delete", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "js/main.js", group: "script" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = {
    "pages/index.html": "<h1>Home</h1>",
    "pages/about.html": "<h1>About</h1>",
    "js/main.js": "console.log(1);",
  };

  it("openDeleteConfirm sets deleteTarget for an eligible file, with no server call yet", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    expect(result.current.deleteTarget).toBe("pages/about.html");
    expect(result.current.error).toBeNull();
  });

  it("refuses inline (error set, deleteTarget stays null) for a REQUIRED file, same as startRename's own lock", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("pages/index.html"));
    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.error).toMatch(/can't be deleted/);
  });

  it("refuses inline for an IDENTITY_LOCKED_GROUPS member (script) even though its CONTENT is editable", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("js/main.js"));
    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.error).toMatch(/can't be deleted/);
  });

  it("closeDeleteConfirm clears the target without calling the port", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const deleteSpy = vi.spyOn(port, "deleteThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    act(() => result.current.closeDeleteConfirm());
    expect(result.current.deleteTarget).toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("confirmDelete removes the file via the port and refetches the file list", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const deleteSpy = vi.spyOn(port, "deleteThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    expect(result.current.deleteTarget).toBe("pages/about.html");

    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(deleteSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/about.html" });
    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.deleting).toBe(false);
    expect(result.current.notice).toBe("Deleted pages/about.html");
    expect(result.current.files.some((f) => f.path === "pages/about.html")).toBe(false);
  });

  it("confirmDelete falls back the SELECTED file's own selection when the deleted file was open", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("pages/index.html"));

    act(() => result.current.select("pages/about.html"));
    await waitFor(() => expect(result.current.selected).toBe("pages/about.html"));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    await act(async () => {
      await result.current.confirmDelete();
    });

    // The open file was deleted — selection falls back to the theme's default page rather than
    // continuing to point at a path that no longer exists.
    expect(result.current.selected).toBe("pages/index.html");
  });

  it("confirmDelete surfaces a port failure as error and leaves the dialog open with deleting reset", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    port.deleteThemeFile = () => Promise.reject(new Error("boom"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(result.current.error).toBe("boom");
    expect(result.current.deleting).toBe(false);
    // The confirmation stays open on failure — the operator has not been told it's safe to walk away.
    expect(result.current.deleteTarget).toBe("pages/about.html");
  });
});

describe("useThemeExplore — initial load failure", () => {
  it("surfaces an Error rejection from getThemeDetail as error", async () => {
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = () => Promise.reject(new Error("theme not found"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "ghost", dependencies: { port, t: (k) => k } }));

    await waitFor(() => expect(result.current.error).toBe("theme not found"));
    expect(result.current.detail).toBeNull();
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "ghost", dependencies: { port, t: (k) => k } }));

    await waitFor(() => expect(result.current.error).toBe("The theme did not load. No details were returned. Check your connection to the site."));
  });

  it("surfaces a 'not a page or file' toast when a requested ?page=/?file= misses, without failing the load", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() =>
      useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { pageId: "does-not-exist" })
    );

    await waitFor(() => expect(result.current.error).toBe('"does-not-exist" isn\'t a page or file in this theme.'));
    // Still lands on the ordinary default selection — a bad param degrades, it does not block the load.
    expect(result.current.selected).toBe("pages/index.html");
  });
});

/**
 * The `getThemeDetail` payload the deferred-resolution tests below hand back. This is the real
 * route's shape, which is WIDER than `ThemeExplorePort["getThemeDetail"]`'s own return type — the
 * port deliberately drops `pages`/`partials` (see `theme-explore-port.hooks.ts`), and a fake that
 * still carries them is what a real response looks like on the wire.
 */
type DeferredThemeDetail = {
  id: string;
  name: string;
  tier: string;
  status: string;
  errors: string[];
  pages: string[];
  partials: string[];
  hasOriginal: boolean;
  files: never[];
};

describe("useThemeExplore — initial load effect cleanup (cancelled)", () => {
  it("drops a stale successful getThemeDetail response after unmount", async () => {
    let resolveDetail!: (value: DeferredThemeDetail) => void;
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = vi.fn(
      () =>
        new Promise<DeferredThemeDetail>((resolve) => {
          resolveDetail = resolve;
        })
    );
    const { result, unmount } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(port.getThemeDetail).toHaveBeenCalledTimes(1));

    unmount();

    // The now-cancelled effect's response lands after unmount — must not throw, and (since the
    // hook is gone) there is nothing left to assert on except that this settles cleanly.
    expect(() => {
      resolveDetail({
        id: "basic",
        name: "Basic",
        tier: "declarative",
        status: "active",
        errors: [],
        pages: [],
        partials: [],
        hasOriginal: true,
        files: [],
      });
    }).not.toThrow();
    expect(result.current.error).toBeNull();
  });

  it("drops a stale FAILED getThemeDetail response after unmount", async () => {
    let rejectDetail!: (reason: unknown) => void;
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectDetail = reject;
        })
    );
    const { result, unmount } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(port.getThemeDetail).toHaveBeenCalledTimes(1));

    unmount();

    expect(() => rejectDetail(new Error("too late"))).not.toThrow();
    expect(result.current.error).toBeNull();
  });

  it("drops an old theme's failed detail load after the new theme has loaded on the mounted hook", async () => {
    let rejectStale!: (reason: unknown) => void;
    const stale = new Promise<never>((_resolve, reject) => { rejectStale = reject; });
    const port = createFakeThemeExplorePort({
      detail: { id: "b", name: "Theme B", tier: "static", status: "valid", errors: [], hasOriginal: true },
      files: [],
    });
    const getDetail = port.getThemeDetail.bind(port);
    vi.spyOn(port, "getThemeDetail").mockImplementation(({ themeId: id }) => id === "a" ? stale : getDetail({ themeId: id }));
    const { result, rerender } = renderHook(
      ({ themeId }) => useThemeExplore({ themeId, dependencies: { port, t: (k) => k } }),
      { initialProps: { themeId: "a" } }
    );
    await waitFor(() => expect(port.getThemeDetail).toHaveBeenCalledWith({ themeId: "a" }));
    rerender({ themeId: "b" });
    await waitFor(() => expect(result.current.detail?.id).toBe("b"));
    await act(async () => {
      rejectStale(new Error("stale theme failed"));
      await stale.catch(() => {});
    });
    expect(result.current.detail?.id).toBe("b");
    expect(result.current.error).toBeNull();
  });

  /**
   * The two tests above prove the guard doesn't THROW post-unmount, but `result.current` is frozen
   * at the last render once unmounted — they can't observe whether a write was actually skipped.
   * This one keeps the hook MOUNTED throughout by changing `themeId` instead (the same dependency
   * change that runs this effect's cleanup for real), so `result.current` stays live and can prove
   * the stale response's content never lands.
   */
  it("a stale successful response for an OLD themeId does not overwrite state the NEW themeId already loaded", async () => {
    let resolveStale!: (value: DeferredThemeDetail) => void;
    const port = createFakeThemeExplorePort({
      detail: { id: "b", name: "Theme B", tier: "static", status: "valid", errors: [], hasOriginal: true },
      files: [],
    });
    const realGetThemeDetail = port.getThemeDetail.bind(port);
    port.getThemeDetail = vi.fn(({ themeId }: { themeId: string }) => {
      if (themeId === "a") return new Promise<DeferredThemeDetail>((resolve) => (resolveStale = resolve));
      return realGetThemeDetail({ themeId });
    });

    const { result, rerender } = renderHook(
      ({ themeId }: { themeId: string }) => useThemeExplore({ themeId, dependencies: { port, t: (k) => k } }),
      { initialProps: { themeId: "a" } }
    );
    await waitFor(() => expect(port.getThemeDetail).toHaveBeenCalledWith({ themeId: "a" }));

    // Navigate to a different theme before "a"'s load ever resolves — this runs the OLD effect's
    // cleanup (`cancelled = true`) and starts a fresh one for "b", which resolves normally.
    rerender({ themeId: "b" });
    await waitFor(() => expect(result.current.detail?.id).toBe("b"));

    // "a"'s stale response lands now, well after "b" is already showing.
    await act(async () => {
      resolveStale({
        id: "STALE-A",
        name: "Stale A",
        tier: "static",
        status: "valid",
        errors: [],
        pages: [],
        partials: [],
        hasOriginal: true,
        files: [],
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.detail?.id).toBe("b");
  });
});

describe("useThemeExplore — file-content effect failure", () => {
  it("surfaces an Error rejection from getThemeFile as error", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.getThemeFile = () => Promise.reject(new Error("read failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));

    await waitFor(() => expect(result.current.error).toBe("read failed"));
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.getThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));

    await waitFor(() => expect(result.current.error).toBe("The file did not open. No details were returned. Check your connection to the site."));
  });

  it("drops a stale FAILED getThemeFile response for a selection the operator has already navigated away from", async () => {
    const deferred: Record<string, { reject: (reason: unknown) => void }> = {};
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>" },
    });
    port.getThemeFile = vi.fn(
      ({ themeId: _themeId, path }: { themeId: string; path: string }) =>
        new Promise<never>((_resolve, reject) => {
          deferred[path] = { reject };
        })
    );
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(port.getThemeFile).toHaveBeenCalledTimes(1));

    act(() => result.current.select("pages/about.html"));
    await waitFor(() => expect(port.getThemeFile).toHaveBeenCalledTimes(2));

    await act(async () => {
      deferred["pages/index.html"]!.reject(new Error("too late"));
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The stale rejection must not surface as an error for the file the operator has since moved on
    // from.
    expect(result.current.error).toBeNull();
  });

  it("drops a stale getThemeFile response for a selection the operator has already navigated away from", async () => {
    const deferred: Record<string, { resolve: (value: { content: string }) => void }> = {};
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>" },
    });
    port.getThemeFile = vi.fn(
      ({ themeId: _themeId, path }: { themeId: string; path: string }) =>
        new Promise<{ content: string }>((resolve) => {
          deferred[path] = { resolve };
        })
    );
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(port.getThemeFile).toHaveBeenCalledTimes(1));

    // Navigate away before the first file's content ever arrives.
    act(() => result.current.select("pages/about.html"));
    await waitFor(() => expect(port.getThemeFile).toHaveBeenCalledTimes(2));

    // The stale index.html response now lands — it must not clobber the about.html source that's
    // still pending, nor the currently-selected file.
    await act(async () => {
      deferred["pages/index.html"]!.resolve({ content: "<h1>Home</h1>" });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.selected).toBe("pages/about.html");
    expect(result.current.source).toBe("");

    await act(async () => {
      deferred["pages/about.html"]!.resolve({ content: "<h1>About</h1>" });
    });
    await waitFor(() => expect(result.current.source).toBe("<h1>About</h1>"));
  });
});

describe("useThemeExplore — save", () => {
  it("is a no-op when nothing is selected", async () => {
    const port = createFakeThemeExplorePort({ files: [] });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "empty", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    expect(result.current.selected).toBeNull();

    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.saving).toBe(false);
  });

  it("saves against the text it loaded, then against its own last save, and keeps the edit when refused", async () => {
    const port = createFakeThemeExplorePort({ contents: { "pages/index.html": "one" } });
    let onServer = "one";
    port.getThemeFile = async () => ({ content: onServer, hash: `hash of ${onServer}`, supportsExpectedHash: true });
    port.putThemeFile = vi.fn(async ({ path, content }: { path: string; content: string }, { expectedHash }: { expectedHash?: string } = {}) => {
      if (expectedHash !== `hash of ${onServer}`) throw new Error("This file changed or was removed. Reload it before saving.");
      onServer = content;
      return { path, bytes: content.length, hash: `hash of ${content}` };
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("one"));
    for (const text of ["two", "three"]) {
      act(() => result.current.setSource(text));
      await act(() => result.current.save());
      expect(onServer).toBe(text);
      expect(result.current.dirty).toBe(false);
    }

    onServer = "written by the assistant";
    act(() => result.current.setSource("four"));
    await act(() => result.current.save());
    expect(onServer).toBe("written by the assistant");
    expect(result.current.error).toMatch(/changed or was removed/);
    expect(result.current.source).toBe("four");
    expect(result.current.dirty).toBe(true);
  });

  it("surfaces an Error rejection from putThemeFile as error and stops saving", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.putThemeFile = () => Promise.reject(new Error("write failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe("write failed");
    expect(result.current.saving).toBe(false);
    // The failed save left the working copy dirty — nothing was actually persisted.
    expect(result.current.dirty).toBe(true);
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.putThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe("The site did not confirm saving the file. No details were returned. Check your connection to the site.");
  });

  it("does not write the previous file's buffer into a newly selected file whose read failed", async () => {
    const bigTooLarge = "file 'pages/big.html' exceeds the 1000000-byte readable limit";
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/big.html", group: "page", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const serverRead = port.getThemeFile;
    port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) =>
      path === "pages/big.html" ? Promise.reject(new Error(bigTooLarge)) : serverRead({ themeId, path });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.select("pages/big.html"));
    await waitFor(() => expect(result.current.error).toBe(bigTooLarge));
    act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.sourceLoaded).toBe(false);
    expect(result.current.dirty).toBe(false);
  });

  it("does not write the previous file's buffer into a newly selected file whose read is still in flight", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>" },
    });
    const serverRead = port.getThemeFile;
    port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) => (path === "pages/about.html" ? new Promise(() => {}) : serverRead({ themeId, path }));
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    act(() => result.current.setSource("<h1>Home</h1><p>unsaved</p>"));
    // The buffer is dirty, so `select` now confirms leaving it first (Opus themes+widgets review,
    // OPEN item 1) — the operator agreeing to leave is what this test is actually about (whether the
    // still-in-flight destination read can end up saving the stale buffer into the wrong file), not
    // the confirmation prompt itself.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    act(() => result.current.select("pages/about.html"));
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.sourceLoaded).toBe(false);
    expect(result.current.dirty).toBe(false);
  });

  it("does not write a file's buffer into the same path of a newly opened theme whose read is still in flight", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Theme A</h1>" },
    });
    const serverRead = port.getThemeFile;
    port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) => (themeId === "b" ? new Promise(() => {}) : serverRead({ themeId, path }));
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result, rerender } = renderHook(
      ({ themeId }: { themeId: string }) => useThemeExplore({ themeId, dependencies: { port, t: (k) => k } }),
      { initialProps: { themeId: "a" } }
    );
    await waitFor(() => expect(result.current.source).toBe("<h1>Theme A</h1>"));

    act(() => result.current.setSource("<h1>Theme A</h1><p>edited</p>"));
    rerender({ themeId: "b" });
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.sourceLoaded).toBe(false);
    expect(result.current.dirty).toBe(false);
  });
});

/**
 * A gap the 12232a2b fix (this file's own header — `sourceLoaded`) left open: that fix keyed
 * `sourceLoaded` off `loadedFile` matching `themeId`/`selected`, on the assumption that the open
 * file's `readable` flag never flips WITHOUT `selected` also changing. It can: a full `files`
 * refetch (rename/copy/delete of some OTHER file, which all replace the whole list from the
 * server) can bring back the SAME selected path now reporting `readable: false` — e.g. it grew past
 * the 1 MB text-read limit in the meantime. The file-read effect's `selectedReadable === false`
 * branch blanked `source`/`savedSource` for exactly this case already, but left `loadedFile`
 * pointing at the still-selected path, so `sourceLoaded` stayed `true` straight through the
 * transition, and `save`'s own guard (`!sourceLoaded`) never caught it.
 */
describe("useThemeExplore — save vs. a readable flip on the open file with no selection change", () => {
  it("clears sourceLoaded (and refuses save) when a refetch reports the open file no longer readable", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "css/other.css", group: "style", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/index.html": "<h1>Home</h1>", "css/other.css": "body{}" },
    });
    const serverDetail = port.getThemeDetail;
    let detailCalls = 0;
    // First call is the initial load (both files readable). Every call after that — triggered below
    // by deleting the OTHER file, which refetches the whole list — reports the OPEN file's `readable`
    // flipped to false, with `selected` never asked to change.
    port.getThemeDetail = async ({ themeId }: { themeId: string }) => {
      detailCalls += 1;
      const r = await serverDetail({ themeId });
      if (detailCalls === 1) return r;
      return { ...r, files: r.files.map((f) => (f.path === "pages/index.html" ? { ...f, readable: false } : f)) };
    };
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    expect(result.current.sourceLoaded).toBe(true);

    act(() => result.current.openDeleteConfirm("css/other.css"));
    await act(async () => {
      await result.current.confirmDelete();
    });

    // The open file is still selected — only its `readable` flag moved.
    expect(result.current.selected).toBe("pages/index.html");
    expect(result.current.files.find((f) => f.path === "pages/index.html")?.readable).toBe(false);
    expect(result.current.source).toBe("");
    expect(result.current.sourceLoaded).toBe(false);
    expect(themeExploreHtmlMode({ file: result.current.files.find((f) => f.path === "pages/index.html"), sourceLoaded: result.current.sourceLoaded })).toBe(
      "binary"
    );

    // Whatever ends up in the buffer next (typed, or left over) must never reach the server: the file
    // on disk is not what `source` holds.
    act(() => result.current.setSource("<h1>Typed after the flip</h1>"));
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.sourceLoaded).toBe(false);
  });
});

/**
 * `reset` — restore the open file to its catalog original. No existing suite ever called it before
 * this describe block: `resetConfirmOpen`'s own guard is a UI dialog concern (`ThemeExplore.tsx`),
 * not something this hook enforces itself, so this drives `reset()` directly.
 */
describe("useThemeExplore — reset", () => {
  it("is a no-op when nothing is selected", async () => {
    const port = createFakeThemeExplorePort({ files: [] });
    const resetSpy = vi.spyOn(port, "resetThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "empty", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());

    await act(async () => {
      await result.current.reset();
    });

    expect(resetSpy).not.toHaveBeenCalled();
    expect(result.current.resetting).toBe(false);
  });

  it("adopts the server's returned content and closes the confirm dialog", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Changed</h1>" },
    });
    port.resetThemeFile = () => Promise.resolve({ content: "<h1>Original</h1>" });
    const resetSpy = vi.spyOn(port, "resetThemeFile");
    const getThemeFileSpy = vi.spyOn(port, "getThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));
    act(() => result.current.setSource("<h1>Edited</h1>"));
    act(() => result.current.openResetConfirm());

    await act(async () => {
      await result.current.reset();
    });

    expect(resetSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html" });
    expect(getThemeFileSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html" });
    expect(result.current.source).toBe("<h1>Original</h1>");
    expect(result.current.sourceLoaded).toBe(true);
    expect(result.current.dirty).toBe(false);
    expect(result.current.notice).toBe("Reset pages/index.html to the original");
    expect(result.current.resetConfirmOpen).toBe(false);
    expect(result.current.resetting).toBe(false);
    // Text came back with the reset, so the file is not read again.
    expect(getThemeFileSpy).toHaveBeenCalledTimes(1);
  });

  /** GET `/file`'s refusal for a file past the 1 MB text-read limit — `readThemeFile`'s exact message. */
  const TOO_LARGE = "file 'pages/index.html' exceeds the 1000000-byte readable limit";

  /**
   * A port whose reset restores a file past the text-read limit: reset answers `content: null`, and
   * every read after the first one is refused the way GET `/file` refuses that file.
   */
  function oversizedResetPort() {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Changed</h1>" },
    });
    port.resetThemeFile = () => Promise.resolve({ content: null });
    const serverRead = port.getThemeFile;
    const getThemeFileSpy = vi.fn(serverRead);
    getThemeFileSpy.mockImplementationOnce(serverRead).mockRejectedValue(new Error(TOO_LARGE));
    port.getThemeFile = getThemeFileSpy;
    return { port, getThemeFileSpy };
  }

  it("after a content: null reset, re-reads the file and lands unloaded on GET /file's refusal", async () => {
    const { port, getThemeFileSpy } = oversizedResetPort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));
    act(() => result.current.setSource("<h1>Edited</h1>"));
    act(() => result.current.openResetConfirm());

    await act(async () => {
      await result.current.reset();
    });

    await waitFor(() => expect(result.current.error).toBe(TOO_LARGE));
    expect(result.current.notice).toBe("Reset pages/index.html to the original");
    expect(result.current.resetConfirmOpen).toBe(false);
    expect(result.current.sourceLoaded).toBe(false);
    expect(result.current.source).toBe("");
    expect(result.current.dirty).toBe(false);
    expect(themeExploreHtmlMode({ file: result.current.files[0], sourceLoaded: result.current.sourceLoaded })).toBe("unloaded");
    expect(getThemeFileSpy).toHaveBeenCalledTimes(2);
  });

  it("Save after a content: null reset does not call putThemeFile, even with a changed buffer", async () => {
    const { port } = oversizedResetPort();
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));

    await act(async () => {
      await result.current.reset();
    });
    act(() => result.current.setSource("<h1>Typed over the restored file</h1>"));
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).not.toHaveBeenCalled();
    expect(result.current.dirty).toBe(false);
    expect(result.current.saving).toBe(false);
    expect(result.current.notice).toBe("Reset pages/index.html to the original");
  });

  it("surfaces an Error rejection from resetThemeFile as error and leaves the confirm dialog open", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.resetThemeFile = () => Promise.reject(new Error("reset failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.openResetConfirm());

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe("reset failed");
    expect(result.current.resetting).toBe(false);
    // Failure never reaches the "close the dialog" line — the operator is still looking at it.
    expect(result.current.resetConfirmOpen).toBe(true);
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.resetThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe("The site did not confirm resetting the file. No details were returned. Check your connection to the site.");
  });
});

/**
 * After a Save or Reset, the open file's `modified`/`resettable` must be the server's answer, not the
 * value loaded with the page. `trackingPort` models `explore.ts`'s `describeThemeFile`: the listing
 * compares the live content with a catalog original, and PUT/reset change the live content, so every
 * detail read after a mutation says what the real server would.
 */
describe("useThemeExplore — modified state after Save and Reset", () => {
  const PATH = "pages/index.html";
  const ORIGINAL = "<h1>Home</h1>";

  function trackingPort(live: string) {
    let current = live;
    const port = createFakeThemeExplorePort({ files: [], contents: {} });
    port.getThemeDetail = async () => ({
      id: "basic",
      name: "Basic",
      tier: "static",
      status: "active",
      errors: [],
      hasOriginal: true,
      files: [{ path: PATH, group: "page", readable: true, editable: true, resettable: true, modified: current !== ORIGINAL }],
    });
    port.getThemeFile = async () => ({ content: current });
    port.putThemeFile = async ({ themeId: _themeId, path, content }: { themeId: string; path: string; content: string }) => {
      current = content;
      return { path, bytes: content.length };
    };
    port.resetThemeFile = async () => {
      current = ORIGINAL;
      return { content: ORIGINAL };
    };
    return port;
  }

  function openFile(result: { current: ThemeExploreController }): ThemeExploreFile {
    const found = result.current.files.find((f) => f.path === result.current.selected);
    if (!found) throw new Error("no open file");
    return found;
  }

  it("saving an untouched file marks it modified and offers Reset", async () => {
    const port = trackingPort(ORIGINAL);
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    expect(openFile(result).modified).toBe(false);

    act(() => result.current.setSource("<h1>Changed</h1>"));
    await act(async () => {
      await result.current.save();
    });

    expect(openFile(result).modified).toBe(true);
    expect(openFile(result).resettable).toBe(true);
    expect(isThemeFileModified(openFile(result))).toBe(true);
    expect(canResetThemeFile({ file: openFile(result) })).toBe(true);
  });

  it("resetting a modified file marks it unmodified and hides Reset", async () => {
    const port = trackingPort("<h1>Changed</h1>");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));
    expect(openFile(result).modified).toBe(true);

    await act(async () => {
      await result.current.reset();
    });

    expect(openFile(result).modified).toBe(false);
    expect(openFile(result).resettable).toBe(true);
    expect(isThemeFileModified(openFile(result))).toBe(false);
    expect(canResetThemeFile({ file: openFile(result) })).toBe(false);
  });

  it("saving a modified file's original content back marks it unmodified and hides Reset", async () => {
    const port = trackingPort("<h1>Changed</h1>");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));
    expect(openFile(result).modified).toBe(true);

    act(() => result.current.setSource(ORIGINAL));
    await act(async () => {
      await result.current.save();
    });

    expect(openFile(result).modified).toBe(false);
    expect(openFile(result).resettable).toBe(true);
    expect(isThemeFileModified(openFile(result))).toBe(false);
    expect(canResetThemeFile({ file: openFile(result) })).toBe(false);
  });

  it("keeps edits typed while the post-save refresh is in flight, and never re-reads the open file", async () => {
    const port = trackingPort(ORIGINAL);
    const getThemeFileSpy = vi.spyOn(port, "getThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    const serverDetail = port.getThemeDetail;
    let releaseDetail: (() => void) | undefined;
    port.getThemeDetail = ({ themeId }: { themeId: string }) =>
      new Promise((resolve) => {
        releaseDetail = () => resolve(serverDetail({ themeId }));
      });

    act(() => result.current.setSource("<h1>Saved</h1>"));
    let saved: Promise<void> | undefined;
    act(() => {
      saved = result.current.save();
    });
    await waitFor(() => expect(releaseDetail).toBeDefined());
    act(() => result.current.setSource("<h1>Saved</h1><p>typed after</p>"));
    await act(async () => {
      releaseDetail!();
      await saved;
    });

    expect(openFile(result).modified).toBe(true);
    expect(result.current.source).toBe("<h1>Saved</h1><p>typed after</p>");
    expect(result.current.dirty).toBe(true);
    expect(getThemeFileSpy).toHaveBeenCalledTimes(1);
  });

  it("marks a file past the text-read limit unmodified after reset and leaves it unloaded on the read's refusal", async () => {
    const port = trackingPort("<h1>Changed</h1>");
    const serverReset = port.resetThemeFile;
    port.resetThemeFile = async ({ themeId, path }: { themeId: string; path: string }) => {
      await serverReset({ themeId: themeId, path: path });
      return { content: null };
    };
    const serverRead = port.getThemeFile;
    const getThemeFileSpy = vi.fn(serverRead);
    getThemeFileSpy.mockImplementationOnce(serverRead).mockRejectedValue(new Error("file too large"));
    port.getThemeFile = getThemeFileSpy;
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));

    await act(async () => {
      await result.current.reset();
    });

    await waitFor(() => expect(result.current.error).toBe("file too large"));
    expect(openFile(result).modified).toBe(false);
    expect(result.current.source).toBe("");
    expect(result.current.sourceLoaded).toBe(false);
    expect(getThemeFileSpy).toHaveBeenCalledTimes(2);
  });

  it("reports a failed refresh as its own error, leaving the save itself done", async () => {
    const port = trackingPort(ORIGINAL);
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    port.getThemeDetail = () => Promise.reject(new Error("detail failed"));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe("detail failed");
    expect(result.current.notice).toBe("Saved pages/index.html");
    expect(result.current.dirty).toBe(false);
    expect(result.current.saving).toBe(false);
    expect(openFile(result).modified).toBe(false);
  });

  it("falls back to a generic message when a post-reset refresh rejection is not an Error instance", async () => {
    const port = trackingPort("<h1>Changed</h1>");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));
    port.getThemeDetail = () => Promise.reject("nope");

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe("The file list did not refresh. No details were returned. Check your connection to the site.");
    expect(result.current.notice).toBe("Reset pages/index.html to the original");
    expect(result.current.resetting).toBe(false);
  });

  /**
   * Two saves whose post-save detail reads settle in reverse order. Each read snapshots the server's
   * state when it is REQUESTED, so the first read is stale by the time it lands: it says modified
   * (after `<h1>Changed</h1>`), while the second says unmodified (the original saved back).
   */
  async function saveTwiceWithReadsPending(
    result: { current: ThemeExploreController },
    port: ReturnType<typeof trackingPort>
  ) {
    const serverDetail = port.getThemeDetail;
    const pending: Array<{ resolve: () => void; reject: (reason: unknown) => void }> = [];
    port.getThemeDetail = ({ themeId }: { themeId: string }) =>
      new Promise((resolve, reject) => {
        const snapshot = serverDetail({ themeId });
        pending.push({ resolve: () => resolve(snapshot), reject });
      });
    const saves: Array<Promise<void>> = [];
    act(() => result.current.setSource("<h1>Changed</h1>"));
    act(() => {
      saves.push(result.current.save());
    });
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => result.current.setSource(ORIGINAL));
    act(() => {
      saves.push(result.current.save());
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    return { pending, saves };
  }

  it("a stale post-save refresh settling after a newer one does not overwrite the newer modified state", async () => {
    const port = trackingPort(ORIGINAL);
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    const { pending, saves } = await saveTwiceWithReadsPending(result, port);

    await act(async () => {
      pending[1]!.resolve();
      await saves[1];
    });
    expect(openFile(result).modified).toBe(false);
    await act(async () => {
      pending[0]!.resolve();
      await saves[0];
    });

    expect(openFile(result).modified).toBe(false);
    expect(canResetThemeFile({ file: openFile(result) })).toBe(false);
  });

  it("a stale post-save refresh failing after a newer one succeeded surfaces no error", async () => {
    const port = trackingPort(ORIGINAL);
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    const { pending, saves } = await saveTwiceWithReadsPending(result, port);

    await act(async () => {
      pending[1]!.resolve();
      await saves[1];
    });
    await act(async () => {
      pending[0]!.reject(new Error("stale read failed"));
      await saves[0];
    });

    expect(result.current.error).toBeNull();
    expect(openFile(result).modified).toBe(false);
  });

  it("does not refresh the file list after a failed save", async () => {
    const port = trackingPort(ORIGINAL);
    const getThemeDetailSpy = vi.spyOn(port, "getThemeDetail");
    port.putThemeFile = () => Promise.reject(new Error("write failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));

    act(() => result.current.setSource("<h1>Changed</h1>"));
    await act(async () => {
      await result.current.save();
    });

    expect(result.current.error).toBe("write failed");
    expect(getThemeDetailSpy).toHaveBeenCalledTimes(1);
  });

  it("does not refresh the file list after a failed reset", async () => {
    const port = trackingPort("<h1>Changed</h1>");
    const getThemeDetailSpy = vi.spyOn(port, "getThemeDetail");
    port.resetThemeFile = () => Promise.reject(new Error("reset failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Changed</h1>"));

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe("reset failed");
    expect(getThemeDetailSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * Copy and Rename already refetch the whole detail. These pin that the new path's `modified`/
 * `resettable` come from that refetch: the server has no catalog original at a copied or renamed
 * path, so it reports `resettable: false, modified: null` there, whatever the source file said.
 */
describe("useThemeExplore — modified state after Copy and Rename", () => {
  const MODIFIED_STYLE = {
    path: "css/a.css",
    group: "style" as const,
    readable: true,
    editable: true,
    resettable: true,
    modified: true,
  };

  function withNoOriginalAt(port: ReturnType<typeof createFakeThemeExplorePort>, newPath: string) {
    const serverDetail = port.getThemeDetail;
    port.getThemeDetail = async ({ themeId }: { themeId: string }) => {
      const detail = await serverDetail({ themeId });
      return {
        ...detail,
        files: detail.files.map((f) => (f.path === newPath ? { ...f, resettable: false, modified: null } : f)),
      };
    };
  }

  it("a copy of a modified file lists as not resettable, with modified null", async () => {
    const port = createFakeThemeExplorePort({ files: [MODIFIED_STYLE], contents: { "css/a.css": "body{}" } });
    withNoOriginalAt(port, "css/a-1.css");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    await act(async () => {
      await result.current.copyFile("css/a.css");
    });

    const copy = result.current.files.find((f) => f.path === "css/a-1.css");
    expect(copy?.resettable).toBe(false);
    expect(copy?.modified).toBeNull();
    expect(canResetThemeFile({ file: copy })).toBe(false);
    expect(result.current.files.find((f) => f.path === "css/a.css")?.modified).toBe(true);
  });

  it("a renamed modified file lists as not resettable, with modified null", async () => {
    const port = createFakeThemeExplorePort({ files: [MODIFIED_STYLE], contents: { "css/a.css": "body{}" } });
    withNoOriginalAt(port, "css/b.css");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("css/a.css"));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b.css"));
    const renamed = result.current.files.find((f) => f.path === "css/b.css");
    expect(renamed?.resettable).toBe(false);
    expect(renamed?.modified).toBeNull();
    expect(canResetThemeFile({ file: renamed })).toBe(false);
  });
});

/**
 * A mutation that SUCCEEDED followed by a detail re-read that failed. Delete, Copy and Rename used to
 * run both inside one try, so the read's failure landed in the mutation's own catch and the screen
 * said the mutation failed — while the file was already deleted, copied or renamed. A retry then
 * deleted a missing file, made a second copy, or renamed a path that no longer exists. Save and
 * Reset already report the re-read as its own error (`refreshModifiedState`); these pin the other
 * three to the same contract.
 */
describe("useThemeExplore — a failed re-read after a successful Delete, Copy or Rename", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>", "css/a.css": "body{}" };

  /** Loads normally, then every later detail read fails — the re-read after the mutation. */
  async function renderWithFailingReread() {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const hook = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(hook.result.current.files.length).toBe(3));
    port.getThemeDetail = () => Promise.reject(new Error("detail read failed"));
    return { port, result: hook.result };
  }

  it("Delete: the dialog closes, the notice says Deleted, the file leaves the list, and the read failure is its own error", async () => {
    const { port, result } = await renderWithFailingReread();
    const deleteSpy = vi.spyOn(port, "deleteThemeFile");
    act(() => result.current.select("pages/about.html"));
    await waitFor(() => expect(result.current.selected).toBe("pages/about.html"));
    act(() => result.current.openDeleteConfirm("pages/about.html"));

    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.deleting).toBe(false);
    expect(result.current.notice).toBe("Deleted pages/about.html");
    expect(result.current.error).toBe("detail read failed");
    expect(result.current.files.map((f) => f.path)).toEqual(["pages/index.html", "css/a.css"]);
    expect(result.current.selected).toBe("pages/index.html");
  });

  it("Copy: the notice says Copied and the read failure is its own error", async () => {
    const { port, result } = await renderWithFailingReread();
    const copySpy = vi.spyOn(port, "copyThemeFile");

    await act(async () => {
      await result.current.copyFile("css/a.css");
    });

    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(copySpy).toHaveBeenCalledWith({ themeId: "basic", path: "css/a.css" });
    expect(result.current.notice).toBe("Copied to css/a-1.css");
    expect(result.current.error).toBe("detail read failed");
    expect(result.current.copyingPath).toBeNull();
  });

  it("Copy: a non-Error read failure is reported with the generic refresh message", async () => {
    const { port, result } = await renderWithFailingReread();
    port.getThemeDetail = () => Promise.reject("nope");

    await act(async () => {
      await result.current.copyFile("css/a.css");
    });

    expect(result.current.notice).toBe("Copied to css/a-1.css");
    expect(result.current.error).toBe("The file list did not refresh. No details were returned. Check your connection to the site.");
  });

  it("Rename: the notice says Renamed and the read failure is its own error", async () => {
    const { port, result } = await renderWithFailingReread();
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));

    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.renaming).toBe(false));
    expect(renameSpy).toHaveBeenCalledWith({ themeId: "basic", path: "css/a.css", name: "b.css" });
    expect(result.current.notice).toBe("Renamed to css/b.css");
    expect(result.current.error).toBe("detail read failed");
  });
});

describe("useThemeExplore — performRename failure and the non-selected-file ternary", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];
  const CONTENTS = { "pages/index.html": "<h1>Home</h1>", "css/a.css": "body{}" };

  it("reports a NAME_TAKEN ApiError with its own dedicated message", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    port.renameThemeFile = () => Promise.reject(new ApiError({ message: "conflict", status: 409 }, { code: "NAME_TAKEN" }));
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.error).toBe("'b.css' already exists in this theme"));
    expect(result.current.renaming).toBe(false);
  });

  it("reports a generic Error's own message when it isn't a NAME_TAKEN ApiError", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    port.renameThemeFile = () => Promise.reject(new Error("server exploded"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.error).toBe("server exploded"));
  });

  it("falls back to a generic rename-failed message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    port.renameThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.error).toBe("The site did not confirm renaming the file. No details were returned. Check your connection to the site."));
  });

  it("updates selection to the new path when the renamed file WAS the one open", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("pages/index.html"));

    act(() => result.current.select("css/a.css"));
    await waitFor(() => expect(result.current.selected).toBe("css/a.css"));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b.css"));
    expect(result.current.selected).toBe("css/b.css");
  });

  it("keeps the existing selection unchanged when the renamed file was not the one open", async () => {
    const port = createFakeThemeExplorePort({ files: FILES, contents: CONTENTS });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("pages/index.html"));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("b.css"));
    await act(async () => {
      result.current.commitRename();
    });

    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b.css"));
    // The rename targeted css/a.css, not the currently-open pages/index.html — selection must not
    // have been dragged along with it.
    expect(result.current.selected).toBe("pages/index.html");
  });
});

describe("useThemeExplore — startRename's generic read-only-group message names the RENAME action", () => {
  it("says 'renaming' (not 'deleting') when locking an IDENTITY_LOCKED_GROUPS member for rename", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "js/main.js", group: "script", readable: true, editable: true, resettable: true },
      ],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("js/main.js"));

    expect(result.current.renamingPath).toBeNull();
    expect(result.current.error).toMatch(/renaming it could break/);
  });
});

describe("useThemeExplore — commitRename validation", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];

  it("is a no-op when nothing is being renamed", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.commitRename());

    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("refuses an empty (whitespace-only) name without calling the port", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("   "));
    act(() => result.current.commitRename());

    expect(result.current.error).toBe("Name cannot be empty");
    expect(renameSpy).not.toHaveBeenCalled();
    // Stays in rename-edit mode — the operator can fix the draft in place.
    expect(result.current.renamingPath).toBe("css/a.css");
  });

  it("refuses a name containing a path separator without calling the port", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("sub/b.css"));
    act(() => result.current.commitRename());

    expect(result.current.error).toBe("Name cannot contain a path separator");
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("refuses a backslash the same way as a forward slash", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("sub\\b.css"));
    act(() => result.current.commitRename());

    expect(result.current.error).toBe("Name cannot contain a path separator");
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("silently closes rename-edit mode on a same-name draft, with no port call", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("css/a.css"));
    // Draft starts equal to the current basename already (startRename seeds it that way) — commit
    // immediately without editing it.
    act(() => result.current.commitRename());

    expect(result.current.renamingPath).toBeNull();
    expect(result.current.error).toBeNull();
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("diverts a PAGE rename into pageRenameWarning instead of renaming immediately", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(3));

    act(() => result.current.startRename("pages/about.html"));
    act(() => result.current.setRenameDraft("contact.html"));
    act(() => result.current.commitRename());

    expect(result.current.pageRenameWarning).toEqual({ path: "pages/about.html", name: "contact.html" });
    expect(result.current.renamingPath).toBeNull();
    expect(renameSpy).not.toHaveBeenCalled();
  });
});

describe("useThemeExplore — confirmPageRename / cancelPageRenameWarning", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
  ];

  it("is a no-op when there is no pending page-rename warning", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    await act(async () => {
      await result.current.confirmPageRename();
    });

    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("performs the rename and clears the warning once confirmed", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("pages/about.html"));
    act(() => result.current.setRenameDraft("contact.html"));
    act(() => result.current.commitRename());
    expect(result.current.pageRenameWarning).not.toBeNull();

    await act(async () => {
      await result.current.confirmPageRename();
    });

    expect(result.current.pageRenameWarning).toBeNull();
    expect(result.current.notice).toBe("Renamed to pages/contact.html");
  });

  it("cancelPageRenameWarning discards the pending warning with no server call", async () => {
    const port = createFakeThemeExplorePort({ files: FILES });
    const renameSpy = vi.spyOn(port, "renameThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(2));

    act(() => result.current.startRename("pages/about.html"));
    act(() => result.current.setRenameDraft("contact.html"));
    act(() => result.current.commitRename());

    act(() => result.current.cancelPageRenameWarning());

    expect(result.current.pageRenameWarning).toBeNull();
    expect(renameSpy).not.toHaveBeenCalled();
  });
});

describe("useThemeExplore — copyFile failure", () => {
  it("surfaces an Error rejection as error", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    port.copyThemeFile = () => Promise.reject(new Error("copy failed"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    await act(async () => {
      await result.current.copyFile("pages/about.html");
    });

    expect(result.current.error).toBe("copy failed");
    expect(result.current.copyingPath).toBeNull();
  });

  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    port.copyThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    await act(async () => {
      await result.current.copyFile("pages/about.html");
    });

    expect(result.current.error).toBe("The site did not confirm copying the file. No details were returned. Check your connection to the site.");
  });
});

describe("useThemeExplore — confirmDelete no-target guard, and the empty-theme fallback", () => {
  it("is a no-op when nothing is pending delete", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    const deleteSpy = vi.spyOn(port, "deleteThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("falls back to null selection when deleting the theme's last remaining file", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/only.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/only.html": "<h1>Only</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("pages/only.html"));

    act(() => result.current.openDeleteConfirm("pages/only.html"));
    await act(async () => {
      await result.current.confirmDelete();
    });

    // No index page, no other page, no other file left at all — the fallback bottoms out at null
    // rather than pointing at a path that no longer exists.
    expect(result.current.files).toEqual([]);
    expect(result.current.selected).toBeNull();
  });
});

describe("useThemeExplore — confirmDelete failure, non-Error rejection", () => {
  it("falls back to a generic message when the rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    port.deleteThemeFile = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    act(() => result.current.openDeleteConfirm("pages/about.html"));
    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(result.current.error).toBe("The site did not confirm deleting the file. No details were returned. Check your connection to the site.");
  });
});

describe("useThemeExplore — select on a path this theme doesn't have", () => {
  it("still updates selected, but skips the address-bar write (nothing valid to link to)", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("pages/index.html"));
    const searchBefore = window.location.search;

    act(() => result.current.select("pages/ghost.html"));

    expect(result.current.selected).toBe("pages/ghost.html");
    expect(window.location.search).toBe(searchBefore);
  });
});

describe("useThemeExplore — setPagePublished, the remaining notice/error branches", () => {
  it("reports the Published notice on the true (publish) direction", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "render/pages/pricing.html", group: "page", readable: true, editable: true, resettable: true, published: false }],
      contents: { "render/pages/pricing.html": "<h1>Pricing</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("render/pages/pricing.html"));

    await act(async () => {
      await result.current.setPagePublished(true);
    });

    expect(result.current.notice).toBe("Published pricing");
  });

  it("falls back to a generic message when a setPagePublished rejection is not an Error instance", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "render/pages/pricing.html", group: "page", readable: true, editable: true, resettable: true, published: true }],
      contents: { "render/pages/pricing.html": "<h1>Pricing</h1>" },
    });
    port.setPagePublished = () => Promise.reject("nope");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.selected).toBe("render/pages/pricing.html"));

    await act(async () => {
      await result.current.setPagePublished(false);
    });

    expect(result.current.error).toBe("The site did not confirm the publishing change. No details were returned. Check your connection to the site.");
  });
});

/**
 * The ⌘S / Ctrl+S save shortcut — bound to `window`, not the textarea, so it works from anywhere on
 * the screen. No existing suite dispatches a `keydown` at all.
 */
describe("useThemeExplore — onKeyDown save shortcut", () => {
  function dispatchKey(init: KeyboardEventInit) {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  }

  it("ignores a key that isn't s, even with a modifier held", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    act(() => dispatchKey({ key: "a", metaKey: true }));

    expect(putSpy).not.toHaveBeenCalled();
  });

  it("ignores s with no modifier at all", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    act(() => dispatchKey({ key: "s" }));

    expect(putSpy).not.toHaveBeenCalled();
  });

  it("swallows the browser's Save-Page-As dialog (preventDefault) even when there is nothing to save", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const putSpy = vi.spyOn(port, "putThemeFile");
    renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));

    const event = new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(event, "preventDefault");
    act(() => {
      window.dispatchEvent(event);
    });

    expect(preventDefaultSpy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    // Not dirty yet — swallowed, but nothing was actually saved.
    expect(putSpy).not.toHaveBeenCalled();
  });

  it("triggers save on Cmd+S when dirty", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    await act(async () => {
      expect(dispatchKey({ key: "s", metaKey: true }).defaultPrevented).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.dirty).toBe(false));
    expect(result.current.notice).toBe("Saved pages/index.html");
  });

  it("triggers save on Ctrl+S too", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    await act(async () => {
      expect(dispatchKey({ key: "S", ctrlKey: true }).defaultPrevented).toBe(true); // uppercase must normalize
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.dirty).toBe(false));
  });

  it("does not save again while a save is already in flight", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    port.putThemeFile = vi.fn(() => new Promise<never>(() => {}));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setSource("<h1>Changed</h1>"));

    act(() => {
      dispatchKey({ key: "s", metaKey: true });
    });
    await waitFor(() => expect(result.current.saving).toBe(true));

    act(() => {
      dispatchKey({ key: "s", metaKey: true });
    });

    expect(port.putThemeFile).toHaveBeenCalledTimes(1);
  });

  it("does not save when nothing is selected", async () => {
    const port = createFakeThemeExplorePort({ files: [] });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "empty", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    expect(result.current.selected).toBeNull();

    act(() => dispatchKey({ key: "s", metaKey: true }));

    expect(putSpy).not.toHaveBeenCalled();
  });
});

describe("useThemeExplore — trivial dismiss/open/close closures", () => {
  it("dismissError clears a standing error", async () => {
    const port = createFakeThemeExplorePort();
    port.getThemeDetail = () => Promise.reject(new Error("boom"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "ghost", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.error).toBe("boom"));

    act(() => result.current.dismissError());
    expect(result.current.error).toBeNull();
  });

  it("dismissNotice clears a standing notice", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.notice).not.toBeNull();

    act(() => result.current.dismissNotice());
    expect(result.current.notice).toBeNull();
  });

  it("openResetConfirm/closeResetConfirm toggle resetConfirmOpen with no server call", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    const resetSpy = vi.spyOn(port, "resetThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    act(() => result.current.openResetConfirm());
    expect(result.current.resetConfirmOpen).toBe(true);

    act(() => result.current.closeResetConfirm());
    expect(result.current.resetConfirmOpen).toBe(false);
    expect(resetSpy).not.toHaveBeenCalled();
  });
});

/**
 * `startRename`/`openDeleteConfirm`'s client-side lock check for a required file that ISN'T
 * `pages/index.html` itself (`theme.json`/`tokens.json`) — every existing lock test above only ever
 * exercises the INDEX page's own dedicated message. Also exercises `lockedIdentityChangeReason`'s
 * `kind ?? "config"` fallback: `theme.json` is intentionally left OUT of the `files` fixture below
 * (the lock is a path-based check, independent of whether the file even appears in the listing), so
 * `files.find(...)?.kind` is `undefined` here.
 */
describe("useThemeExplore — locked-identity message for a non-index required file", () => {
  it("startRename reports the FILE-worded message (not the index page's own wording) for theme.json", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    act(() => result.current.startRename("theme.json"));

    expect(result.current.renamingPath).toBeNull();
    expect(result.current.error).toBe(
      "theme.json can't be renamed — every theme requires this exact file to load at all."
    );
  });

  it("openDeleteConfirm reports the same FILE-worded message for tokens.json", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    const { result } = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.files.length).toBe(1));

    act(() => result.current.openDeleteConfirm("tokens.json"));

    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.error).toBe(
      "tokens.json can't be deleted — every theme requires this exact file to load at all."
    );
  });
});

describe("useWiredThemeExplore", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wires the real api-backed port and a themes-i18n-bound translator", async () => {
    vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("es");
    const getDetailSpy = vi.spyOn(themesApi, "getThemeDetail").mockResolvedValue({
      id: "basic",
      name: "Basic",
      tier: "declarative",
      status: "active",
      errors: [],
      pages: [],
      partials: [],
      hasOriginal: true,
      files: [],
    } as never);

    const { result } = renderHook(() => useWiredThemeExplore({ themeId: "basic" }));

    expect(result.current.t("Themes")).toBe("Themes");
    await waitFor(() => expect(result.current.t("Themes")).toBe("Temas"));

    await waitFor(() => expect(result.current.detail?.name).toBe("Basic"));
    expect(getDetailSpy).toHaveBeenCalledTimes(1);
  });
});

// The publish and read-only view rules used to be
// top-level functions inline in `ThemeExplore.tsx`, reachable only through a full component render
// (`ThemeExplore.unit.test.tsx` drives a full-controller fake, never these directly). Moved here
// (2026-09-03 relocation pass, moving derived-logic computations out of `.tsx` files and into their
// hooks) alongside this hook's other pure per-file derivations (`fileLabel`, `mapDetailFiles`).
const t = (key: string) => key;

function file(overrides: Partial<ThemeExploreFile> = {}): ThemeExploreFile {
  return {
    path: "pages/about.html",
    label: "about",
    kind: "page",
    readable: true,
    editable: true,
    resettable: true,
    modified: false,
    published: null,
    collidingContent: null,
    ...overrides,
  };
}

describe("canResetThemeFile", () => {
  it("is false when nothing is selected", () => {
    expect(canResetThemeFile({ file: undefined })).toBe(false);
  });

  it("is true only for a resettable file that is modified", () => {
    expect(canResetThemeFile({ file: file({ resettable: true, modified: true }) })).toBe(true);
  });

  it("is false for a resettable file whose bytes still match its original", () => {
    expect(canResetThemeFile({ file: file({ resettable: true, modified: false }) })).toBe(false);
  });

  it("is false for a file with no original, where modified is null", () => {
    expect(canResetThemeFile({ file: file({ resettable: false, modified: null }) })).toBe(false);
  });
});

describe("isThemeFileModified", () => {
  it("is true for modified: true", () => {
    expect(isThemeFileModified(file({ modified: true }))).toBe(true);
  });

  it("is false for modified: false", () => {
    expect(isThemeFileModified(file({ modified: false }))).toBe(false);
  });

  it("is false for modified: null — no original means nothing to be modified from", () => {
    expect(isThemeFileModified(file({ resettable: false, modified: null }))).toBe(false);
  });
});

describe("withServerModifiedState", () => {
  it("takes resettable and modified from the server's entry at the same path", () => {
    const index = file({ path: "pages/index.html", label: "index", resettable: true, modified: false });
    const style = file({ path: "css/a.css", label: "a.css", kind: "style", resettable: true, modified: true });
    const server = [
      file({ path: "pages/index.html", label: "index", resettable: true, modified: true }),
      file({ path: "css/a.css", label: "a.css", kind: "style", resettable: false, modified: null }),
    ];

    expect(withServerModifiedState({ files: [index, style], serverFiles: server })).toEqual([
      { ...index, resettable: true, modified: true },
      { ...style, resettable: false, modified: null },
    ]);
  });

  it("keeps an entry the server's list lacks as the same object, and adds none the local list lacks", () => {
    const renamed = file({ path: "css/b.css", label: "b.css", kind: "style", resettable: false, modified: null });
    const server = [file({ path: "css/a.css", label: "a.css", kind: "style", resettable: true, modified: true })];

    const next = withServerModifiedState({ files: [renamed], serverFiles: server });

    expect(next).toHaveLength(1);
    expect(next[0]).toBe(renamed);
  });
});

describe("lockedPublishReason", () => {
  it("reports index as the ON home fallback", () => {
    expect(lockedPublishReason({ pageId: "index", t })).toEqual({ on: true, reason: "Home page fallback — shown at / until one of your pages is set as the home page" });
  });

  it("reports 404 as always-on", () => {
    expect(lockedPublishReason({ pageId: "404", t })).toEqual({ on: true, reason: "Always published — error page" });
  });

  it("reports any other page label as a locked-off template shell", () => {
    expect(lockedPublishReason({ pageId: "blog-post", t })).toEqual({
      on: false,
      reason: "Not a standalone page — used as a content template",
    });
  });
});

describe("selectedFilePublishState", () => {
  it("returns null when no file is selected", () => {
    expect(selectedFilePublishState({ file: undefined, t })).toBeNull();
  });

  it("returns a toggle state for a real candidate page", () => {
    expect(selectedFilePublishState({ file: file({ published: true }), t })).toEqual({ kind: "toggle", published: true });
  });

  it("returns null for a non-page file with no publish state", () => {
    expect(selectedFilePublishState({ file: file({ kind: "style", published: null }), t })).toBeNull();
  });

  it("returns index locked OFF, naming the page, once a content Page is the home page", () => {
    const home = { id: "page-home", slug: "/", title: "Home", kind: "page" as const };
    expect(selectedFilePublishState({ file: file({ label: "index", published: null, collidingContent: home }), t })).toEqual({
      kind: "locked",
      on: false,
      reason: "Not shown — Home is your home page",
    });
  });

  it("returns a locked state for index/404/a declared template shell", () => {
    expect(selectedFilePublishState({ file: file({ label: "index", published: null }), t })).toEqual({
      kind: "locked",
      on: true,
      reason: "Home page fallback — shown at / until one of your pages is set as the home page",
    });
  });
});

describe("publishToggleTipLabel", () => {
  it("gives a locked switch's ⓘ its own reason — the reason is no longer visible text (owner, 2026-10-11)", () => {
    expect(publishToggleTipLabel({ state: { kind: "locked", on: false, reason: "Not shown — Home is your home page" }, t })).toBe(
      "Not shown — Home is your home page"
    );
  });

  it("gives a live switch's ⓘ the general what-publishing-does explanation, whatever its position", () => {
    const general =
      "Whether this page has its own live URL on your site. Theme pages start off, because a theme ships generic placeholder content rather than yours. Turn one on once you've made it your own.";
    expect(publishToggleTipLabel({ state: { kind: "toggle", published: true }, t })).toBe(general);
    expect(publishToggleTipLabel({ state: { kind: "toggle", published: false }, t })).toBe(general);
  });
});

describe("themeExploreHtmlMode", () => {
  function file(overrides: Partial<ThemeExploreFile>): ThemeExploreFile {
    return {
      path: "pages/index.html",
      label: "index",
      kind: "page",
      readable: true,
      editable: true,
      resettable: true,
      modified: false,
      published: null,
      collidingContent: null,
      ...overrides,
    };
  }

  it("is editable when no file is selected", () => {
    expect(themeExploreHtmlMode({ file: undefined, sourceLoaded: false })).toBe("editable");
  });

  it("is binary for a file that is not readable, loaded or not", () => {
    expect(themeExploreHtmlMode({ file: file({ readable: false, editable: false }), sourceLoaded: false })).toBe("binary");
    expect(themeExploreHtmlMode({ file: file({ readable: false, editable: false }), sourceLoaded: true })).toBe("binary");
  });

  it("is unloaded for a readable file whose source is not loaded, editable or not", () => {
    expect(themeExploreHtmlMode({ file: file({}), sourceLoaded: false })).toBe("unloaded");
    expect(themeExploreHtmlMode({ file: file({ editable: false }), sourceLoaded: false })).toBe("unloaded");
  });

  it("is readonly for a loaded file that is readable but not editable", () => {
    expect(themeExploreHtmlMode({ file: file({ editable: false }), sourceLoaded: true })).toBe("readonly");
  });

  it("is editable for a loaded file that is readable and editable", () => {
    expect(themeExploreHtmlMode({ file: file({}), sourceLoaded: true })).toBe("editable");
  });
});

/**
 * 2026-09-14 owner bug: "Theme editor goes blank and read-only briefly on every file load." In the HTML
 * view, `select` committed the new `selected` before that file's text was read, so `sourceLoaded` went
 * false and the tab rendered the empty read-only "unloaded" source until the read landed. Reproduced
 * live on every switch: 2-10ms unthrottled, and the whole read under a 400ms delay. The switch now
 * waits for the incoming file's text and lands in one render, while the file list's highlight moves at
 * once. 12232a2b's guarantee is unchanged: no buffer is written over a file it was not read from.
 */
describe("useThemeExplore — switching files in the HTML view never shows the editor unloaded", () => {
  const TWO_PAGES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "pages/about.html", group: "page" as const, readable: true, editable: true, resettable: true },
  ];
  const TWO_CONTENTS = { "pages/index.html": "<h1>Home</h1>", "pages/about.html": "<h1>About</h1>" };

  /** Holds every read of `path` open until `release()`; other reads go straight to the fake server. */
  function holdReads(port: ThemeExplorePort, path: string): { release: () => void } {
    const serverRead = port.getThemeFile;
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    port.getThemeFile = async ({ themeId, path: requested }: { themeId: string; path: string }) => {
      if (requested === path) await gate;
      return serverRead({ themeId, path: requested });
    };
    return { release: () => open() };
  }

  /** The HTML tab's mode for the controller's open file. */
  function modeOf(controller: ThemeExploreController): string {
    return themeExploreHtmlMode({ file: controller.files.find((f) => f.path === controller.selected), sourceLoaded: controller.sourceLoaded }
    );
  }

  it("never renders the unloaded mode on any render across a switch", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    const about = holdReads(port, "pages/about.html");
    const modes: string[] = [];
    const { result } = renderHook(() => {
      const controller = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } });
      modes.push(modeOf(controller));
      return controller;
    });
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));
    modes.length = 0;

    act(() => result.current.select("pages/about.html"));
    about.release();
    await waitFor(() => expect(result.current.source).toBe("<h1>About</h1>"));

    expect(modes).not.toContain("unloaded");
    expect(result.current.selected).toBe("pages/about.html");
    expect(modeOf(result.current)).toBe("editable");
  });

  it("keeps the open file's text editable, and moves only the list highlight, while the next file's text is in flight", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    holdReads(port, "pages/about.html");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));

    act(() => result.current.select("pages/about.html"));

    expect(modeOf(result.current)).toBe("editable");
    expect(result.current.selected).toBe("pages/index.html");
    expect(result.current.source).toBe("<h1>Home</h1>");
    expect(result.current.highlightedPath).toBe("pages/about.html");
  });

  it.each(["write", "refresh"] as const)("ignores a delete %s that lands in another theme", async phase => {
    const rose = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    const iris = createFakeThemeExplorePort({
      detail: { id: "iris", name: "Iris", tier: "static", status: "valid", errors: [], hasOriginal: false },
      files: TWO_PAGES, contents: TWO_CONTENTS,
    });
    let release = () => {};
    let started = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    let deleting = false;
    const port: ThemeExplorePort = {
      ...rose,
      async deleteThemeFile(input) {
        deleting = true;
        if (phase === "write") {
          started();
          await gate;
        }
        return rose.deleteThemeFile(input);
      },
      async getThemeDetail(input) {
        if (input.themeId === "iris") return iris.getThemeDetail(input);
        if (deleting && phase === "refresh") {
          started();
          await gate;
        }
        return rose.getThemeDetail(input);
      },
    };
    const { result, rerender } = renderHook(({ themeId }) =>
      useThemeExplore({ themeId, dependencies: { port, t: key => key } }), { initialProps: { themeId: "basic" } });
    await waitFor(() => expect(result.current.sourceLoaded).toBe(true));
    act(() => result.current.openDeleteConfirm("pages/about.html"));
    expect(result.current.deleteTarget).toBe("pages/about.html");
    let pending = Promise.resolve();
    await act(async () => {
      pending = result.current.confirmDelete();
      await entered;
    });
    rerender({ themeId: "iris" });
    await waitFor(() => expect(result.current.detail?.id).toBe("iris"));
    await act(async () => {
      release();
      await pending;
    });
    expect(result.current.detail?.id).toBe("iris");
    expect(result.current.deleteTarget).toBeNull();
    expect(result.current.files.map(file => file.path)).toContain("pages/about.html");
  });

  it("keeps edits made after a file switch starts when the read lands", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    const about = holdReads(port, "pages/about.html");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));
    act(() => result.current.select("pages/about.html"));
    act(() => result.current.setSource("new draft"));
    await act(async () => { about.release(); });
    await waitFor(() => expect(result.current.highlightedPath).toBe("pages/index.html"));
    expect(result.current.selected).toBe("pages/index.html");
    expect(result.current.source).toBe("new draft");
    expect(result.current.dirty).toBe(true);
  });

  it("saves the file still open, never the incoming one, when Save lands while the next file's text is in flight", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    holdReads(port, "pages/about.html");
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));
    act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));

    act(() => result.current.select("pages/about.html"));
    await act(async () => {
      await result.current.save();
    });

    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(putSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html", content: "<h1>Home</h1><p>typed</p>" }, {});
  });

  it("still lands a file whose read failed unloaded, with Save refused", async () => {
    const tooLarge = "file 'pages/big.html' exceeds the 1000000-byte readable limit";
    const port = createFakeThemeExplorePort({
      files: [TWO_PAGES[0]!, { path: "pages/big.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/index.html": "<h1>Home</h1>" },
    });
    const serverRead = port.getThemeFile;
    port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) =>
      path === "pages/big.html" ? Promise.reject(new Error(tooLarge)) : serverRead({ themeId, path });
    const putSpy = vi.spyOn(port, "putThemeFile");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));

    act(() => result.current.select("pages/big.html"));
    await waitFor(() => expect(result.current.error).toBe(tooLarge));
    act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
    await act(async () => {
      await result.current.save();
    });

    expect(result.current.selected).toBe("pages/big.html");
    expect(result.current.highlightedPath).toBe("pages/big.html");
    expect(modeOf(result.current)).toBe("unloaded");
    expect(putSpy).not.toHaveBeenCalled();
  });

  it("cancels a switch when the open file is clicked again mid-flight, without re-reading it over typed edits", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    const about = holdReads(port, "pages/about.html");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));
    act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
    const readSpy = vi.spyOn(port, "getThemeFile");
    vi.spyOn(window, "confirm").mockReturnValue(true);

    act(() => result.current.select("pages/about.html"));
    await waitFor(() => expect(readSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/about.html" }));
    const heldRead = readSpy.mock.results[0]!.value;
    act(() => result.current.select("pages/index.html"));
    await act(async () => { about.release(); await heldRead; });

    expect(result.current.highlightedPath).toBe("pages/index.html");
    expect(result.current.selected).toBe("pages/index.html");
    expect(readSpy.mock.calls.filter(([{ path }]) => path === "pages/index.html")).toHaveLength(0);
    expect(result.current.source).toBe("<h1>Home</h1><p>typed</p>");
    expect(result.current.dirty).toBe(true);
  });

  it("lets a copy that settles mid-switch own the selection, and ignores the late read", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    const about = holdReads(port, "pages/about.html");
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));

    act(() => result.current.select("pages/about.html"));
    await act(async () => {
      await result.current.copyFile("pages/index.html");
    });
    await waitFor(() => expect(result.current.sourceLoaded).toBe(true));
    about.release();
    await act(async () => {});

    expect(result.current.selected).toBe("pages/index-1.html");
    expect(result.current.highlightedPath).toBe("pages/index-1.html");
    expect(result.current.source).toBe("<h1>Home</h1>");
  });

  it("never reads a switch started in one theme against the next theme", async () => {
    const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
    holdReads(port, "pages/about.html");
    const { result, rerender } = renderHook(
      ({ themeId }: { themeId: string }) => useThemeExplore({ themeId, dependencies: { port, t: (k) => k } }),
      { initialProps: { themeId: "a" } }
    );
    await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
    act(() => result.current.setView("html"));
    const readSpy = vi.spyOn(port, "getThemeFile");

    act(() => result.current.select("pages/about.html"));
    rerender({ themeId: "b" });
    await waitFor(() => expect(result.current.sourceLoaded).toBe(true));

    expect(readSpy).not.toHaveBeenCalledWith({ themeId: "b", path: "pages/about.html" });
    expect(result.current.selected).toBe("pages/index.html");
    expect(result.current.highlightedPath).toBe("pages/index.html");
  });

  /**
   * T91: a `?file=`/`?page=` change on the MOUNTED screen — Back/Forward, an in-app link, or the
   * URL catching up after a click — must hold like a click (`select` above), not flash unloaded.
   * See `requestedSelectionMove`.
   */
  describe("a ?file=/?page= change on the mounted screen", () => {
    const THREE_PAGES = [
      ...TWO_PAGES,
      { path: "pages/contact.html", group: "page" as const, readable: true, editable: true, resettable: true },
    ];
    const THREE_CONTENTS = { ...TWO_CONTENTS, "pages/contact.html": "<h1>Contact</h1>" };

    /** Same shape as this file's other `renderHook` calls, but with `fileId`/`pageId` props so a
     *  `rerender` can simulate a `?file=`/`?page=` change on the mounted screen, plus `modes`/
     *  `sources` arrays recording every render's HTML-tab mode and source text. */
    function mountForNav(port: ThemeExplorePort) {
      const modes: string[] = [];
      const sources: string[] = [];
      const rendered = renderHook(
        ({ fileId, pageId }: { fileId?: string; pageId?: string }) => {
          const c = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId, pageId });
          modes.push(modeOf(c));
          sources.push(c.source);
          return c;
        },
        { initialProps: {} as { fileId?: string; pageId?: string } }
      );
      return { ...rendered, modes, sources };
    }

    /** Holds `port.getThemeDetail` open until `releaseDetail()`. Installed AFTER a load has already
     *  landed, so only a LATER listing is held — the theme's own first load must not be gated. */
    function installDetailGate(port: ThemeExplorePort): { releaseDetail: () => void } {
      const serverDetail = port.getThemeDetail;
      let releaseDetail: () => void = () => {};
      const detailGate = new Promise<void>((resolve) => {
        releaseDetail = resolve;
      });
      port.getThemeDetail = async ({ themeId: id }: { themeId: string }) => {
        await detailGate;
        return serverDetail({ themeId: id });
      };
      return { releaseDetail };
    }

    it("U1: never renders the unloaded mode on any render when ?file= moves between two loaded files", async () => {
      const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
      const about = holdReads(port, "pages/about.html");
      const { result, rerender, modes } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      modes.length = 0;

      rerender({ fileId: "pages/about.html" });
      await waitFor(() => expect(result.current.highlightedPath).toBe("pages/about.html"));
      about.release();
      await waitFor(() => expect(result.current.source).toBe("<h1>About</h1>"));

      expect(modes).not.toContain("unloaded");
      expect(result.current.selected).toBe("pages/about.html");
      expect(modeOf(result.current)).toBe("editable");
    });

    it("U2: keeps the open file editable, moving only the highlight, while a ?page= navigation's text is in flight", async () => {
      const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
      holdReads(port, "pages/about.html");
      const { result, rerender } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));

      rerender({ pageId: "about" });
      await waitFor(() => expect(result.current.highlightedPath).toBe("pages/about.html"));

      expect(result.current.selected).toBe("pages/index.html");
      expect(result.current.source).toBe("<h1>Home</h1>");
      expect(modeOf(result.current)).toBe("editable");
      expect(result.current.sourceLoaded).toBe(true);
    });

    it("U3: still lands a ?file= target whose read failed unloaded, with its error and Save refused", async () => {
      const tooLarge = "file 'pages/big.html' exceeds the 1000000-byte readable limit";
      const port = createFakeThemeExplorePort({
        files: [TWO_PAGES[0]!, { path: "pages/big.html", group: "page", readable: true, editable: true, resettable: true }],
        contents: { "pages/index.html": "<h1>Home</h1>" },
      });
      const serverRead = port.getThemeFile;
      port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) => (path === "pages/big.html" ? Promise.reject(new Error(tooLarge)) : serverRead({ themeId, path }));
      const putSpy = vi.spyOn(port, "putThemeFile");
      const { result, rerender } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));

      rerender({ fileId: "pages/big.html" });
      await waitFor(() => expect(result.current.error).toBe(tooLarge));
      act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
      await act(async () => {
        await result.current.save();
      });

      expect(result.current.selected).toBe("pages/big.html");
      expect(result.current.highlightedPath).toBe("pages/big.html");
      expect(modeOf(result.current)).toBe("unloaded");
      expect(putSpy).not.toHaveBeenCalled();
    });

    it("U4: a second navigation while the first one's text is in flight wins, and the first read's late text is never written", async () => {
      const port = createFakeThemeExplorePort({ files: THREE_PAGES, contents: THREE_CONTENTS });
      const about = holdReads(port, "pages/about.html");
      const { result, rerender, modes, sources } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      modes.length = 0;

      rerender({ fileId: "pages/about.html" });
      await waitFor(() => expect(result.current.highlightedPath).toBe("pages/about.html"));
      rerender({ fileId: "pages/contact.html" });
      await waitFor(() => expect(result.current.source).toBe("<h1>Contact</h1>"));
      about.release();
      await act(async () => {});

      expect(result.current.selected).toBe("pages/contact.html");
      expect(result.current.source).toBe("<h1>Contact</h1>");
      expect(sources).not.toContain("<h1>About</h1>");
      expect(modes).not.toContain("unloaded");
    });

    it("U5: a navigation back to the open file cancels the held switch without re-reading over typed edits", async () => {
      const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
      const about = holdReads(port, "pages/about.html");
      const { result, rerender, modes, sources } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
      const readSpy = vi.spyOn(port, "getThemeFile");
      modes.length = 0;

      rerender({ fileId: "pages/about.html" });
      await waitFor(() => expect(result.current.highlightedPath).toBe("pages/about.html"));
      // Held, not opened: the typed file is still the open one while about's text is out.
      expect(result.current.selected).toBe("pages/index.html");
      await waitFor(() => expect(readSpy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/about.html" }));
      const heldRead = readSpy.mock.results[0]!.value;
      rerender({ fileId: "pages/index.html" });
      await waitFor(() => expect(result.current.highlightedPath).toBe("pages/index.html"));
      await act(async () => { about.release(); await heldRead; });

      expect(modes).not.toContain("unloaded");
      expect(result.current.highlightedPath).toBe("pages/index.html");
      expect(result.current.selected).toBe("pages/index.html");
      expect(readSpy.mock.calls.filter(([{ path }]) => path === "pages/index.html")).toHaveLength(0);
      expect(result.current.source).toBe("<h1>Home</h1><p>typed</p>");
      expect(result.current.dirty).toBe(true);
      expect(sources).not.toContain("<h1>About</h1>");
    });

    it("U6: a click after a navigation started owns the selection when that navigation's listing lands late", async () => {
      const port = createFakeThemeExplorePort({ files: THREE_PAGES, contents: THREE_CONTENTS });
      const { result, rerender } = mountForNav(port);
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      const { releaseDetail } = installDetailGate(port);
      const readSpy = vi.spyOn(port, "getThemeFile");

      rerender({ fileId: "pages/about.html" });
      act(() => result.current.select("pages/contact.html"));
      await waitFor(() => expect(result.current.source).toBe("<h1>Contact</h1>"));
      await act(async () => {
        releaseDetail();
      });
      await act(async () => {});

      expect(result.current.selected).toBe("pages/contact.html");
      expect(result.current.highlightedPath).toBe("pages/contact.html");
      expect(result.current.source).toBe("<h1>Contact</h1>");
      expect(readSpy.mock.calls.some(([{ path }]) => path === "pages/about.html")).toBe(false);
    });

    it("U7: a click on the old theme's list during a theme switch does not stop the new theme opening", async () => {
      const port = createFakeThemeExplorePort({ files: TWO_PAGES, contents: TWO_CONTENTS });
      const { result, rerender } = renderHook(
        ({ themeId }: { themeId: string }) => useThemeExplore({ themeId, dependencies: { port, t: (k) => k } }),
        { initialProps: { themeId: "a" } }
      );
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      const { releaseDetail } = installDetailGate(port);

      rerender({ themeId: "b" });
      act(() => result.current.select("pages/about.html"));
      releaseDetail();
      await waitFor(() => expect(result.current.selected).toBe("pages/index.html"));
      await waitFor(() => expect(result.current.sourceLoaded).toBe(true));

      expect(result.current.source).toBe("<h1>Home</h1>");
    });
  });

  /**
   * T91: renaming the open file must keep its text loaded (and its unsaved edits) instead of
   * re-reading and silently discarding them. See `loadedFileAfterRename`.
   */
  describe("renaming a file", () => {
    const STYLE_FILES = [
      { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
      { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
      { path: "css/c.css", group: "style" as const, readable: true, editable: true, resettable: true },
    ];
    const STYLE_CONTENTS = { "pages/index.html": "<h1>Home</h1>", "css/a.css": "body{}", "css/c.css": "p{}" };

    /** `startRename` + `setRenameDraft` + `commitRename`, then wait for the rename's own notice.
     *  Style files (`kind !== "page"`) skip the page-rename confirm dialog, so `commitRename` alone
     *  dispatches the rename. */
    async function renameOpenFile(
      result: { current: ThemeExploreController },
      path: string,
      name: string,
      renamedTo: string
    ): Promise<void> {
      act(() => result.current.startRename(path));
      act(() => result.current.setRenameDraft(name));
      await act(async () => {
        result.current.commitRename();
      });
      await waitFor(() => expect(result.current.notice).toBe(`Renamed to ${renamedTo}`));
      await act(async () => {});
    }

    it("R1: never renders the unloaded mode on any render when the open file is renamed, and does not re-read it", async () => {
      const port = createFakeThemeExplorePort({ files: STYLE_FILES, contents: STYLE_CONTENTS });
      const modes: string[] = [];
      const { result } = renderHook(() => {
        const c = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "css/a.css" });
        modes.push(modeOf(c));
        return c;
      });
      await waitFor(() => expect(result.current.source).toBe("body{}"));
      act(() => result.current.setView("html"));
      modes.length = 0;
      const readSpy = vi.spyOn(port, "getThemeFile");

      await renameOpenFile(result, "css/a.css", "b.css", "css/b.css");

      expect(modes).not.toContain("unloaded");
      expect(result.current.selected).toBe("css/b.css");
      expect(result.current.highlightedPath).toBe("css/b.css");
      expect(result.current.sourceLoaded).toBe(true);
      expect(result.current.source).toBe("body{}");
      expect(readSpy).not.toHaveBeenCalled();
    });

    it("R2: keeps unsaved edits, still unsaved, across a rename of the open file, and saves them to the new path", async () => {
      const port = createFakeThemeExplorePort({ files: STYLE_FILES, contents: STYLE_CONTENTS });
      const putSpy = vi.spyOn(port, "putThemeFile");
      const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "css/a.css" }));
      await waitFor(() => expect(result.current.source).toBe("body{}"));
      act(() => result.current.setView("html"));
      act(() => result.current.setSource("body{color:red}"));

      await renameOpenFile(result, "css/a.css", "b.css", "css/b.css");

      expect(result.current.source).toBe("body{color:red}");
      expect(result.current.dirty).toBe(true);

      await act(async () => {
        await result.current.save();
      });
      expect(putSpy).toHaveBeenCalledWith({ themeId: "basic", path: "css/b.css", content: "body{color:red}" }, {});
    });

    it("R3: a rename that settles after the operator opened another file does not pull the selection back", async () => {
      const port = createFakeThemeExplorePort({ files: STYLE_FILES, contents: STYLE_CONTENTS });
      const serverRename = port.renameThemeFile;
      let finish: () => void = () => {};
      port.renameThemeFile = ({ themeId: id, path: p, name: n }: { themeId: string; path: string; name: string }) =>
        new Promise((res) => {
          finish = () => res(serverRename({ themeId: id, path: p, name: n }));
        });
      const modes: string[] = [];
      const { result } = renderHook(() => {
        const c = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } });
        modes.push(modeOf(c));
        return c;
      });
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));

      act(() => result.current.startRename("css/a.css"));
      act(() => result.current.setRenameDraft("b.css"));
      act(() => result.current.commitRename());

      act(() => result.current.select("css/c.css"));
      await waitFor(() => expect(result.current.source).toBe("p{}"));
      modes.length = 0;

      await act(async () => {
        finish();
      });
      await waitFor(() => expect(result.current.notice).toBe("Renamed to css/b.css"));

      expect(result.current.selected).toBe("css/c.css");
      expect(result.current.highlightedPath).toBe("css/c.css");
      expect(result.current.source).toBe("p{}");
      expect(modes).not.toContain("unloaded");
    });

    it("R4: renaming the open file whose read failed still lands unloaded with the read's error, and Save stays refused", async () => {
      const port = createFakeThemeExplorePort({ files: STYLE_FILES, contents: STYLE_CONTENTS });
      const serverRead = port.getThemeFile;
      port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) =>
        path === "css/a.css" || path === "css/b.css" ? Promise.reject(new Error("too large")) : serverRead({ themeId, path });
      const putSpy = vi.spyOn(port, "putThemeFile");
      const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }, { fileId: "css/a.css" }));
      await waitFor(() => expect(result.current.error).toBe("too large"));
      act(() => result.current.setView("html"));

      await renameOpenFile(result, "css/a.css", "b.css", "css/b.css");
      await waitFor(() => expect(result.current.error).toBe("too large"));

      expect(result.current.selected).toBe("css/b.css");
      expect(result.current.sourceLoaded).toBe(false);
      expect(modeOf(result.current)).toBe("unloaded");
      act(() => result.current.setSource("x"));
      await act(async () => {
        await result.current.save();
      });
      expect(putSpy).not.toHaveBeenCalled();
    });

    it("R5: renaming a file that is not open leaves the open file, its text and its unsaved edits alone, with no re-read", async () => {
      const port = createFakeThemeExplorePort({ files: STYLE_FILES, contents: STYLE_CONTENTS });
      const modes: string[] = [];
      const { result } = renderHook(() => {
        const c = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } });
        modes.push(modeOf(c));
        return c;
      });
      await waitFor(() => expect(result.current.source).toBe("<h1>Home</h1>"));
      act(() => result.current.setView("html"));
      act(() => result.current.setSource("<h1>Home</h1><p>typed</p>"));
      const readSpy = vi.spyOn(port, "getThemeFile");
      modes.length = 0;

      await renameOpenFile(result, "css/a.css", "b.css", "css/b.css");

      expect(result.current.selected).toBe("pages/index.html");
      expect(result.current.source).toBe("<h1>Home</h1><p>typed</p>");
      expect(result.current.dirty).toBe(true);
      expect(readSpy).not.toHaveBeenCalled();
      expect(modes).not.toContain("unloaded");
    });
  });
});

describe("shouldAwaitFileText", () => {
  const readable: ThemeExploreFile = {
    path: "pages/about.html",
    label: "about",
    kind: "page",
    readable: true,
    editable: true,
    resettable: true,
    modified: false,
    published: null,
    collidingContent: null,
  };
  const base = { view: "html" as const, file: readable, path: "pages/about.html", selected: "pages/index.html", sourceLoaded: true };

  it("holds a click on another readable file in the HTML view while the open file's text is loaded", () => {
    expect(shouldAwaitFileText(base)).toBe(true);
  });

  it.each([
    ["the Preview view", { view: "preview" as const }],
    ["a file that is not readable", { file: { ...readable, readable: false } }],
    ["a path with no file entry", { file: undefined }],
    ["the file already open", { path: "pages/index.html" }],
    ["an open file whose text is not loaded", { sourceLoaded: false }],
  ])("opens at once for %s", (_case, override) => {
    expect(shouldAwaitFileText({ ...base, ...override })).toBe(false);
  });
});

describe("requestedSelectionMove", () => {
  function file(path: string, readable: boolean): ThemeExploreFile {
    return {
      path,
      label: path.slice(path.lastIndexOf("/") + 1).replace(/\.html$/, ""),
      kind: "page",
      readable,
      editable: true,
      resettable: true,
      modified: false,
      published: null,
      collidingContent: null,
    };
  }
  const index = file("pages/index.html", true);
  const about = file("pages/about.html", true);
  const img: ThemeExploreFile = { ...file("img/logo.png", false), kind: "asset", label: "logo.png" };
  const files = [index, about, img];
  const open: SelectionHoldSnapshot = {
    themeId: "basic",
    selected: "pages/index.html",
    source: "x",
    savedSource: "x",
    loadedFile: { themeId: "basic", path: "pages/index.html" },
    view: "html",
  };
  const base = { themeId: "basic", path: "pages/about.html", files, open, clickedSinceLoad: false, listedThemeId: "basic" };

  it("holds a readable target while the open file's text is loaded and still listed as readable", () => {
    expect(requestedSelectionMove(base)).toEqual({ kind: "hold", path: "pages/about.html" });
  });

  const opensAtOnceCases: Array<[string, Record<string, unknown>, RequestedSelectionMove]> = [
    ["the Preview view", { open: { ...open, view: "preview" as const } }, { kind: "open", path: "pages/about.html" }],
    ["the open file's text not loaded", { open: { ...open, loadedFile: null } }, { kind: "open", path: "pages/about.html" }],
    [
      "the open file loaded under another theme",
      { open: { ...open, loadedFile: { themeId: "other", path: "pages/index.html" } } },
      { kind: "open", path: "pages/about.html" },
    ],
    ["the target already the open file", { path: "pages/index.html" }, { kind: "open", path: "pages/index.html" }],
    ["a target that is not readable", { path: "img/logo.png" }, { kind: "open", path: "img/logo.png" }],
    ["a target not listed", { path: "pages/gone.html" }, { kind: "open", path: "pages/gone.html" }],
    ["the open file missing from the new listing", { files: [about, img] }, { kind: "open", path: "pages/about.html" }],
    [
      "the open file listed but not readable",
      { files: [{ ...index, readable: false }, about, img] },
      { kind: "open", path: "pages/about.html" },
    ],
    ["path: null", { path: null }, { kind: "open", path: null }],
    [
      "a first load",
      { open: { ...open, selected: null, loadedFile: null }, listedThemeId: null },
      { kind: "open", path: "pages/about.html" },
    ],
  ];

  it.each(opensAtOnceCases)("opens at once for %s", (_case, override, expected) => {
    expect(requestedSelectionMove({ ...base, ...override })).toEqual(expected);
  });

  it("skips when a click landed after this load started, on this same theme's listing", () => {
    expect(requestedSelectionMove({ ...base, clickedSinceLoad: true })).toEqual({ kind: "skip" });
  });

  it("does not skip a click on the OLD theme's listing during a theme switch — it still holds", () => {
    expect(requestedSelectionMove({ ...base, clickedSinceLoad: true, listedThemeId: "other" })).toEqual({
      kind: "hold",
      path: "pages/about.html",
    });
  });
});

describe("loadedFileAfterRename", () => {
  const renamed: ThemeExploreFile = {
    path: "css/b.css",
    label: "b.css",
    kind: "style",
    readable: true,
    editable: true,
    resettable: true,
    modified: false,
    published: null,
    collidingContent: null,
  };
  const loaded = { themeId: "basic", path: "css/a.css" };

  it("moves the marker to the renamed path", () => {
    expect(loadedFileAfterRename({ loaded, rename: { themeId: "basic", from: "css/a.css", to: "css/b.css", renamed } })).toEqual({
      themeId: "basic",
      path: "css/b.css",
    });
  });

  const keepsMarkerCases: Array<
    [string, { themeId: string; path: string } | null, { themeId: string; from: string; to: string; renamed: ThemeExploreFile | undefined }]
  > = [
    ["a buffer from another file", loaded, { themeId: "basic", from: "css/c.css", to: "css/b.css", renamed }],
    ["no buffer", null, { themeId: "basic", from: "css/a.css", to: "css/b.css", renamed }],
    ["another theme's buffer", loaded, { themeId: "other", from: "css/a.css", to: "css/b.css", renamed }],
    ["no listing entry", loaded, { themeId: "basic", from: "css/a.css", to: "css/b.css", renamed: undefined }],
    ["not readable", loaded, { themeId: "basic", from: "css/a.css", to: "css/b.css", renamed: { ...renamed, readable: false } }],
    ["readable but not editable", loaded, { themeId: "basic", from: "css/a.css", to: "css/b.css", renamed: { ...renamed, editable: false } }],
  ];

  it.each(keepsMarkerCases)("keeps the marker for %s", (_case, input, args) => {
    expect(loadedFileAfterRename({ loaded: input, rename: args })).toBe(input);
  });
});

/**
 * F2 (o24 review, S1): an assistant run writes a theme file while Explore is open. The run's
 * `publishContentRefresh()` is the only signal this screen gets, so without a subscription the
 * modified dot and Reset stay stale until a reload.
 */
describe("useThemeExplore — content refresh bus (agent writes while Explore is open)", () => {
  const PATH = "css/theme.css";
  const ORIGINAL = "body{}";

  afterEach(() => resetContentRefreshBus());

  /**
   * One live file compared against its original the way `describeThemeFile` does. Setting
   * `state.live` is an agent tool writing the file server-side, with no call through this screen.
   */
  function agentWritablePort() {
    const state = { live: ORIGINAL };
    const port = createFakeThemeExplorePort({ files: [], contents: {} });
    port.getThemeDetail = async () => ({
      id: "basic",
      name: "Basic",
      tier: "static",
      apiVersion: 2,
      status: "active",
      errors: [],
      hasOriginal: true,
      files: [
        { path: PATH, group: "style", readable: true, editable: true, resettable: true, modified: state.live !== ORIGINAL },
      ],
    });
    port.getThemeFile = async () => ({ content: state.live });
    port.putThemeFile = async ({ themeId: _themeId, path, content }: { themeId: string; path: string; content: string }) => {
      state.live = content;
      return { path, bytes: content.length };
    };
    return { port, state };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("marks the file modified and offers Reset once a refresh follows an agent write", async () => {
    const { port, state } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    expect(canResetThemeFile({ file: result.current.files[0] })).toBe(false);

    state.live = "body{color:red}";
    act(() => publishContentRefresh());

    await waitFor(() => expect(canResetThemeFile({ file: result.current.files[0] })).toBe(true));
    expect(isThemeFileModified(result.current.files[0]!)).toBe(true);
  });

  it("refreshes on a notification naming theme files, and ignores one naming only other resources", async () => {
    const { port, state } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));

    state.live = "body{color:red}";
    act(() => publishContentRefresh({ resources: ["posts"] }));
    await settle();
    expect(result.current.files[0]?.modified).toBe(false);

    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(result.current.files[0]?.modified).toBe(true));
  });

  it("adopts the agent's text for the open file when nothing is unsaved, with no unloaded render in between", async () => {
    const { port, state } = agentWritablePort();
    const sourceLoadedPerRender: boolean[] = [];
    const { result } = renderHook(() => {
      const controller = useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } });
      sourceLoadedPerRender.push(controller.sourceLoaded);
      return controller;
    });
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    sourceLoadedPerRender.length = 0;

    state.live = "body{color:red}";
    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.source).toBe("body{color:red}"));
    expect(result.current.dirty).toBe(false);
    // c14a6b63's blank flash is an unloaded render; a background refresh must never produce one.
    expect(sourceLoadedPerRender.length).toBeGreaterThan(0);
    expect(sourceLoadedPerRender.every(Boolean)).toBe(true);
  });

  it("keeps unsaved edits: a dirty buffer is never read over", async () => {
    const { port, state } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    act(() => result.current.setSource("body{typed}"));
    const readSpy = vi.spyOn(port, "getThemeFile");

    state.live = "body{agent}";
    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.files[0]?.modified).toBe(true));
    await settle();
    expect(result.current.source).toBe("body{typed}");
    expect(result.current.dirty).toBe(true);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("drops a refreshed read that a Save overtook while it was in flight", async () => {
    const { port, state } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    let releaseRead: (() => void) | undefined;
    port.getThemeFile = () =>
      new Promise((resolve) => {
        releaseRead = () => resolve({ content: "body{agent}" });
      });

    act(() => publishContentRefresh());
    await waitFor(() => expect(releaseRead).toBeDefined());
    act(() => result.current.setSource("body{saved}"));
    await act(async () => {
      await result.current.save();
    });
    expect(state.live).toBe("body{saved}");

    await act(async () => {
      releaseRead!();
      await settle();
    });

    expect(result.current.source).toBe("body{saved}");
    expect(result.current.dirty).toBe(false);
  });

  it("a refresh for the previous theme settling after a theme switch leaves the new theme's files alone", async () => {
    const { port, state } = agentWritablePort();
    const { result, rerender } = renderHook(({ id }) => useThemeExplore({ themeId: id, dependencies: { port, t: (k) => k } }), {
      initialProps: { id: "basic" },
    });
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    const serverDetail = port.getThemeDetail;
    let releaseOld: (() => void) | undefined;
    port.getThemeDetail = ({ themeId }: { themeId: string }) => {
      if (themeId !== "basic") return serverDetail({ themeId });
      const answer = serverDetail({ themeId });
      return new Promise((resolve) => {
        releaseOld = () => resolve(answer);
      });
    };

    state.live = "body{color:red}";
    act(() => publishContentRefresh());
    await waitFor(() => expect(releaseOld).toBeDefined());
    state.live = ORIGINAL;
    rerender({ id: "other" });
    await waitFor(() => expect(result.current.files[0]?.modified).toBe(false));

    await act(async () => {
      releaseOld!();
      await settle();
    });

    expect(result.current.files[0]?.modified).toBe(false);
  });

  it("two overlapping refreshes of the open file adopt its new text once", async () => {
    const { port, state } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    let releaseRead: (() => void) | undefined;
    const reads = vi.fn(({ themeId: _themeId, path: _path }: { themeId: string; path: string }) =>
      new Promise<{ content: string }>((resolve) => {
        releaseRead = () => resolve({ content: state.live });
      }));
    port.getThemeFile = reads;
    const detailReads = vi.spyOn(port, "getThemeDetail");

    state.live = "body{color:red}";
    act(() => publishContentRefresh());
    await waitFor(() => expect(releaseRead).toBeDefined());
    act(() => publishContentRefresh());
    await waitFor(() => expect(detailReads).toHaveBeenCalledTimes(2));
    await settle();
    await act(async () => {
      releaseRead!();
      await settle();
    });

    expect(result.current.source).toBe("body{color:red}");
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("reports a refresh read that fails while its file is still open, keeping the text on screen", async () => {
    const { port } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    port.getThemeFile = () => Promise.reject(new Error("read timed out"));

    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.error).toBe("read timed out"));
    expect(result.current.source).toBe(ORIGINAL);
  });

  it("reports the generic read failure when a refresh read rejects with a non-Error", async () => {
    const { port } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    port.getThemeFile = () => Promise.reject("nope");

    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.error).toBe("The file did not open. No details were returned. Check your connection to the site."));
  });

  it("reports a failed read shared by two overlapping refreshes", async () => {
    const { port } = agentWritablePort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    let failRead: (() => void) | undefined;
    port.getThemeFile = () =>
      new Promise((_resolve, reject) => {
        failRead = () => reject(new Error("read timed out"));
      });
    const detailReads = vi.spyOn(port, "getThemeDetail");

    act(() => publishContentRefresh());
    await waitFor(() => expect(failRead).toBeDefined());
    act(() => publishContentRefresh());
    await waitFor(() => expect(detailReads).toHaveBeenCalledTimes(2));
    await settle();
    await act(async () => {
      failRead!();
      await settle();
    });

    expect(result.current.error).toBe("read timed out");
    expect(result.current.source).toBe(ORIGINAL);
  });

  it("a failed refresh for the previous theme settling after a theme switch reports nothing", async () => {
    const { port } = agentWritablePort();
    const { result, rerender } = renderHook(({ id }) => useThemeExplore({ themeId: id, dependencies: { port, t: (k) => k } }), {
      initialProps: { id: "basic" },
    });
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));
    const serverDetail = port.getThemeDetail;
    let failOld: (() => void) | undefined;
    port.getThemeDetail = ({ themeId }: { themeId: string }) => themeId !== "basic"
      ? serverDetail({ themeId })
      : new Promise((_resolve, reject) => {
        failOld = () => reject(new Error("detail read failed"));
      });

    act(() => publishContentRefresh());
    await waitFor(() => expect(failOld).toBeDefined());
    rerender({ id: "other" });
    await waitFor(() => expect(result.current.sourceLoaded).toBe(true));
    await act(async () => {
      failOld!();
      await settle();
    });

    expect(result.current.error).toBeNull();
  });

  it("stops refreshing once unmounted", async () => {
    const { port } = agentWritablePort();
    const detailSpy = vi.spyOn(port, "getThemeDetail");
    const { result, unmount } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.source).toBe(ORIGINAL));

    const callsWhileMounted = detailSpy.mock.calls.length;
    unmount();
    act(() => publishContentRefresh());
    await settle();

    expect(detailSpy).toHaveBeenCalledTimes(callsWhileMounted);
  });
});

describe("shouldAdoptRefreshedText", () => {
  const loaded = { themeId: "basic", path: "css/theme.css" };
  const started = { themeId: "basic", selected: "css/theme.css", source: "a", savedSource: "a", loadedFile: loaded };

  it("adopts new text for the same loaded, unedited file", () => {
    expect(shouldAdoptRefreshedText({ started, current: started, content: "b" })).toBe(true);
  });

  it.each([
    ["the text did not change", {}, "a"],
    ["another theme opened", { themeId: "other" }, "b"],
    ["another file opened", { selected: "css/other.css" }, "b"],
    ["the file is no longer loaded", { loadedFile: null }, "b"],
    ["the buffer has unsaved edits", { source: "typed" }, "b"],
    ["a save or reset landed since the read started", { source: "saved", savedSource: "saved" }, "b"],
  ])("drops the read when %s", (_case, override, content) => {
    expect(shouldAdoptRefreshedText({ started, current: { ...started, ...override }, content })).toBe(false);
  });
});

/**
 * F4 (o24 review, B3): every toast this hook sets, notice or error, goes through `t()`, and the reset
 * route's 409 codes get their own translated copy. `marked` wraps each key, so a string that skipped
 * `t()` shows up unwrapped.
 */
describe("useThemeExplore — toasts go through t()", () => {
  const marked: Translate = (key) => `«${key}»`;
  const INDEX = "render/pages/index.html";
  const ABOUT = "render/pages/about.html";
  const CSS = "css/theme.css";
  const SCRIPT = "js/theme.js";

  function toastPort() {
    return createFakeThemeExplorePort({
      detail: { id: "basic", name: "Basic", tier: "static", apiVersion: 2, status: "active", errors: [], hasOriginal: true },
      files: [
        { path: ABOUT, group: "page", readable: true, editable: true, resettable: true, modified: true, published: true },
        { path: CSS, group: "style", readable: true, editable: true, resettable: true, modified: true },
        { path: SCRIPT, group: "script", readable: true, editable: true, resettable: true, modified: false },
      ],
      contents: { [ABOUT]: "<h1>About</h1>", [CSS]: "body{}", [SCRIPT]: "" },
    });
  }

  async function mount(port: ThemeExplorePort = toastPort()) {
    const hook = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: marked } }));
    await waitFor(() => expect(hook.result.current.sourceLoaded).toBe(true));
    return hook;
  }

  it("translates the Save, Reset, Publish, Copy, Rename and Delete notices", async () => {
    const { result } = await mount();

    await act(async () => {
      await result.current.save();
    });
    expect(result.current.notice).toBe("«Saved render/pages/about.html»");
    await act(async () => {
      await result.current.reset();
    });
    expect(result.current.notice).toBe("«Reset render/pages/about.html to the original»");
    await act(async () => {
      await result.current.setPagePublished(false);
    });
    expect(result.current.notice).toBe("«Unpublished about»");
    await act(async () => {
      await result.current.setPagePublished(true);
    });
    expect(result.current.notice).toBe("«Published about»");
    await act(async () => {
      await result.current.copyFile(CSS);
    });
    expect(result.current.notice).toBe("«Copied to css/theme-1.css»");

    act(() => result.current.startRename(CSS));
    act(() => result.current.setRenameDraft("site.css"));
    act(() => result.current.commitRename());
    await waitFor(() => expect(result.current.notice).toBe("«Renamed to css/site.css»"));

    act(() => result.current.openDeleteConfirm("css/site.css"));
    await act(async () => {
      await result.current.confirmDelete();
    });
    expect(result.current.notice).toBe("«Deleted css/site.css»");
  });

  it("fills a file name containing a replacement pattern literally", async () => {
    const port = toastPort();
    port.putThemeFile = async ({ themeId: _themeId, path, content }: { themeId: string; path: string; content: string }) => ({ path, bytes: content.length });
    port.getThemeDetail = async () => ({
      id: "basic",
      name: "Basic",
      tier: "static",
      apiVersion: 2,
      status: "active",
      errors: [],
      hasOriginal: true,
      files: [{ path: "css/$&.css", group: "style", readable: true, editable: true, resettable: true, modified: false }],
    });
    port.getThemeFile = async () => ({ content: "" });
    const { result } = await mount(port);

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.notice).toBe("«Saved css/$&.css»");
  });

  it.each([
    ["ORIGINAL_LAYOUT_MISMATCH", "«This theme's saved original doesn't match its current layout, so its files can't be reset.»"],
    ["NOT_IN_ORIGINAL", "«render/pages/about.html isn't in this theme's original, so there's nothing to reset it to.»"],
    ["NO_ORIGINAL", "«This theme has no stored original, so nothing can be reset.»"],
  ])("maps the reset route's 409 %s to its own translated copy", async (code, expected) => {
    const port = toastPort();
    port.resetThemeFile = () => Promise.reject(new ApiError({ message: "server English", status: 409 }, { code }));
    const { result } = await mount(port);

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe(expected);
  });

  it("keeps the server's own message for a reset refusal it has no copy for", async () => {
    const port = toastPort();
    port.resetThemeFile = () => Promise.reject(new ApiError({ message: "'x' is generated output and cannot be reset here", status: 409 }, { code: "READ_ONLY_FILE" }));
    const { result } = await mount(port);

    await act(async () => {
      await result.current.reset();
    });

    expect(result.current.error).toBe("'x' is generated output and cannot be reset here");
  });

  it.each([
    ["an empty name", "   ", "«Name cannot be empty»"],
    ["a path separator", "a/b.css", "«Name cannot contain a path separator»"],
  ])("translates the rename refusal for %s", async (_case, draft, expected) => {
    const { result } = await mount();
    act(() => result.current.startRename(CSS));
    act(() => result.current.setRenameDraft(draft));
    act(() => result.current.commitRename());
    expect(result.current.error).toBe(expected);
  });

  it("translates a NAME_TAKEN conflict, naming the taken name", async () => {
    const port = toastPort();
    port.renameThemeFile = () => Promise.reject(new ApiError({ message: "taken", status: 409 }, { code: "NAME_TAKEN" }));
    const { result } = await mount(port);
    act(() => result.current.startRename(CSS));
    act(() => result.current.setRenameDraft("site.css"));
    act(() => result.current.commitRename());
    await waitFor(() => expect(result.current.error).toBe("«'site.css' already exists in this theme»"));
  });

  it.each([
    ["renamed", INDEX, "«render/pages/index.html can't be renamed — every theme requires this exact page to load at all.»"],
    ["deleted", INDEX, "«render/pages/index.html can't be deleted — every theme requires this exact page to load at all.»"],
    ["renamed", "theme.json", "«theme.json can't be renamed — every theme requires this exact file to load at all.»"],
    ["deleted", "theme.json", "«theme.json can't be deleted — every theme requires this exact file to load at all.»"],
    [
      "renamed",
      SCRIPT,
      "«js/theme.js can't be renamed — this file type is read-only in Explore, and renaming it could break a page or script that still refers to it by this name.»",
    ],
    [
      "deleted",
      SCRIPT,
      "«js/theme.js can't be deleted — this file type is read-only in Explore, and deleting it could break a page or script that still refers to it by this name.»",
    ],
  ])("translates the refusal when a locked file can't be %s (%s)", async (action, path, expected) => {
    const { result } = await mount();
    act(() => (action === "renamed" ? result.current.startRename(path) : result.current.openDeleteConfirm(path)));
    expect(result.current.error).toBe(expected);
  });

  it("translates the not-found toast for a ?page= that names nothing", async () => {
    const port = toastPort();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: marked } }, { pageId: "nope" }));
    await waitFor(() => expect(result.current.error).toBe("«\"nope\" isn't a page or file in this theme.»"));
  });

  it.each<[string, (port: ThemeExplorePort) => void, (controller: ThemeExploreController) => Promise<void>, string]>([
    [
      "save",
      (p) => {
        p.putThemeFile = () => Promise.reject("nope");
      },
      (c) => c.save(),
      "«failed to save file». «No details were returned. Check your connection to the site.»",
    ],
    [
      "reset",
      (p) => {
        p.resetThemeFile = () => Promise.reject("nope");
      },
      (c) => c.reset(),
      "«failed to reset file». «No details were returned. Check your connection to the site.»",
    ],
    [
      "copy",
      (p) => {
        p.copyThemeFile = () => Promise.reject("nope");
      },
      (c) => c.copyFile(CSS),
      "«failed to copy file». «No details were returned. Check your connection to the site.»",
    ],
    [
      "publish",
      (p) => {
        p.setPagePublished = () => Promise.reject("nope");
      },
      (c) => c.setPagePublished(false),
      "«failed to update publish state». «No details were returned. Check your connection to the site.»",
    ],
    [
      "post-save refresh",
      (p) => {
        p.getThemeDetail = () => Promise.reject("nope");
      },
      (c) => c.save(),
      "«failed to refresh file list». «No details were returned. Check your connection to the site.»",
    ],
  ])("translates the generic %s failure", async (_name, arrange, run, expected) => {
    const port = toastPort();
    const { result } = await mount(port);
    arrange(port);

    await act(async () => {
      await run(result.current);
    });

    await waitFor(() => expect(result.current.error).toBe(expected));
  });

  it("translates the generic rename and delete failures", async () => {
    const port = toastPort();
    port.renameThemeFile = () => Promise.reject("nope");
    port.deleteThemeFile = () => Promise.reject("nope");
    const { result } = await mount(port);

    act(() => result.current.startRename(CSS));
    act(() => result.current.setRenameDraft("site.css"));
    act(() => result.current.commitRename());
    await waitFor(() => expect(result.current.error).toBe("«failed to rename file». «No details were returned. Check your connection to the site.»"));

    act(() => result.current.openDeleteConfirm(CSS));
    await act(async () => {
      await result.current.confirmDelete();
    });
    expect(result.current.error).toBe("«failed to delete file». «No details were returned. Check your connection to the site.»");
  });

  it("translates the generic load and read failures", async () => {
    const loadPort = toastPort();
    loadPort.getThemeDetail = () => Promise.reject("nope");
    const load = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port: loadPort, t: marked } }));
    await waitFor(() => expect(load.result.current.error).toBe("«failed to load theme». «No details were returned. Check your connection to the site.»"));

    const readPort = toastPort();
    readPort.getThemeFile = () => Promise.reject("nope");
    const read = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port: readPort, t: marked } }));
    await waitFor(() => expect(read.result.current.error).toBe("«failed to read file». «No details were returned. Check your connection to the site.»"));
  });
});

describe("themes-i18n — Theme Explore toast keys", () => {
  const LOCALES = ["es", "id", "de", "zh-CN", "zh-TW", "pt-BR", "ru", "fa", "ar", "ja", "ko", "pl", "hu", "fr", "uk", "tr", "th", "it", "hi", "ur", "bn"];
  const KEYS = [
    "Saved {file}",
    "Reset {file} to the original",
    "Renamed to {file}",
    "Copied to {file}",
    "Deleted {file}",
    "Published {page}",
    "Unpublished {page}",
    "{file} can't be renamed — every theme requires this exact page to load at all.",
    "{file} can't be deleted — every theme requires this exact page to load at all.",
    "{file} can't be renamed — every theme requires this exact file to load at all.",
    "{file} can't be deleted — every theme requires this exact file to load at all.",
    "{file} can't be renamed — this file type is read-only in Explore, and renaming it could break a page or script that still refers to it by this name.",
    "{file} can't be deleted — this file type is read-only in Explore, and deleting it could break a page or script that still refers to it by this name.",
    "Name cannot be empty",
    "Name cannot contain a path separator",
    "'{name}' already exists in this theme",
    "failed to rename file",
    "\"{name}\" isn't a page or file in this theme.",
    "failed to load theme",
    "failed to read file",
    "failed to refresh file list",
    "failed to save file",
    "failed to reset file",
    "failed to copy file",
    "failed to delete file",
    "failed to update publish state",
    "This theme's saved original doesn't match its current layout, so its files can't be reset.",
    "{file} isn't in this theme's original, so there's nothing to reset it to.",
    "This theme has no stored original, so nothing can be reset.",
  ];

  it.each(KEYS)("translates %s in every locale", (key) => {
    expect(LOCALES.filter((locale) => translateThemes({ locale: locale, key: key }) === key)).toEqual([]);
  });
});

describe("useThemeExplore — save as original (owner 2026-10-08)", () => {
  const noOriginal = { id: "rose", name: "Rose", tier: "static", status: "valid", errors: [], hasOriginal: false };

  it("saves through the port once, then re-reads the detail: hasOriginal flips and files become resettable", async () => {
    const port = createFakeThemeExplorePort({
      detail: noOriginal,
      files: [{ path: "pages/index.html", group: "page", readable: true, editable: true, resettable: false }],
    });
    const spy = vi.spyOn(port, "saveThemeOriginal");
    const { result } = renderHook(() => useThemeExplore({ themeId: "rose", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail?.hasOriginal).toBe(false));

    await act(async () => {
      const first = result.current.saveOriginal();
      void result.current.saveOriginal();
      await first;
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ themeId: "rose" });
    expect(result.current.detail?.hasOriginal).toBe(true);
    expect(result.current.files.every((f) => f.resettable)).toBe(true);
    expect(result.current.notice).toBe("Saved as this theme's original");
    expect(result.current.savingOriginal).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps the new theme's listing when a save-original response arrives after switching themes", async () => {
    const rose = createFakeThemeExplorePort({ detail: noOriginal });
    const iris = createFakeThemeExplorePort({ detail: { ...noOriginal, id: "iris", name: "Iris" } });
    let releaseSave!: () => void;
    const waitForRelease = new Promise<void>((resolve) => { releaseSave = resolve; });
    const port: ThemeExplorePort = {
      ...rose,
      getThemeDetail: (input) => (input.themeId === "rose" ? rose : iris).getThemeDetail(input),
      saveThemeOriginal: async (input) => {
        await waitForRelease;
        return rose.saveThemeOriginal(input);
      },
    };
    const { result, rerender } = renderHook(({ themeId }) =>
      useThemeExplore({ themeId, dependencies: { port, t: (key) => key } }), { initialProps: { themeId: "rose" } });
    await waitFor(() => expect(result.current.detail?.id).toBe("rose"));

    let save!: Promise<void>;
    act(() => { save = result.current.saveOriginal(); });
    rerender({ themeId: "iris" });
    await waitFor(() => expect(result.current.detail?.id).toBe("iris"));

    await act(async () => {
      releaseSave();
      await save;
    });

    expect(result.current.detail).toMatchObject({ id: "iris", hasOriginal: false });
    expect(result.current.notice).toBeNull();
  });

  it("shows the server's refusal and keeps the banner state", async () => {
    const port = createFakeThemeExplorePort({ detail: noOriginal });
    port.saveThemeOriginal = async () => {
      throw new Error("theme 'rose' already has a stored original");
    };
    const { result } = renderHook(() => useThemeExplore({ themeId: "rose", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());

    await act(async () => {
      await result.current.saveOriginal();
    });

    expect(result.current.error).toBe("theme 'rose' already has a stored original");
    expect(result.current.detail?.hasOriginal).toBe(false);
    expect(result.current.savingOriginal).toBe(false);
  });

  it("falls back to its own message for a non-Error refusal", async () => {
    const port = createFakeThemeExplorePort({ detail: noOriginal });
    port.saveThemeOriginal = async () => {
      throw "boom";
    };
    const { result } = renderHook(() => useThemeExplore({ themeId: "rose", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    await act(async () => {
      await result.current.saveOriginal();
    });
    expect(result.current.error).toBe("The site did not confirm saving the original. No details were returned. Check your connection to the site.");
  });

  it("reports a failed re-read without calling the save a failure", async () => {
    const port = createFakeThemeExplorePort({ detail: noOriginal });
    const { result } = renderHook(() => useThemeExplore({ themeId: "rose", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    port.getThemeDetail = async () => {
      throw new Error("network down");
    };

    await act(async () => {
      await result.current.saveOriginal();
    });

    expect(result.current.notice).toBe("Saved as this theme's original");
    expect(result.current.error).toBe("network down");
  });
});

describe("useThemeExplore — external file list changes (todos 323)", () => {
  const INDEX = "pages/index.html";
  const ABOUT = "pages/about.html";
  const STYLE = "css/theme.css";
  const file = (path: string, group: "page" | "style") => ({ path, group, readable: true, editable: true, resettable: true });
  const fixture = () => createFakeThemeExplorePort({
    files: [file(INDEX, "page"), file(ABOUT, "page"), file(STYLE, "style")],
    contents: { [INDEX]: "Home", [ABOUT]: "About", [STYLE]: "body{}" },
  });
  afterEach(() => { resetContentRefreshBus(); resetThemePreviewRefresh(); });

  it("adds and removes externally changed files without moving an existing selection", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    await port.copyThemeFile({ themeId: "basic", path: ABOUT });
    await port.deleteThemeFile({ themeId: "basic", path: STYLE });
    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(result.current.files.map(entry => entry.path)).toEqual([INDEX, ABOUT, "pages/about-1.html"]));
    expect(result.current.selected).toBe(INDEX);
    expect(result.current.source).toBe("Home");
  });

  it("uses the same refresh path for the existing durable theme feed", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    await port.copyThemeFile({ themeId: "basic", path: ABOUT });
    act(() => publishThemePreviewRefresh({ revision: "external-theme-file-change" }));
    await waitFor(() => expect(result.current.files.some(entry => entry.path === "pages/about-1.html")).toBe(true));
  });

  it("opens the default file when an external writer removes the clean open file", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.select(STYLE));
    await waitFor(() => expect(result.current.source).toBe("body{}"));
    await port.deleteThemeFile({ themeId: "basic", path: STYLE });
    const reads = vi.spyOn(port, "getThemeFile");
    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    expect(result.current.selected).toBe(INDEX);
    expect(result.current.error).toBeNull();
    expect(reads.mock.calls.every(([{ path }]) => path !== STYLE)).toBe(true);
  });

  it("keeps a removed file's unsaved buffer and refuses to recreate it through Save", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.select(STYLE));
    await waitFor(() => expect(result.current.source).toBe("body{}"));
    act(() => result.current.setSource("body{color:red}"));
    await port.deleteThemeFile({ themeId: "basic", path: STYLE });
    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(result.current.files.some(entry => entry.path === STYLE)).toBe(false));
    expect(result.current.source).toBe("body{color:red}");
    expect(result.current.selected).toBe(STYLE);
    expect(result.current.dirty).toBe(true);
    const writes = vi.spyOn(port, "putThemeFile");
    await act(async () => { await result.current.save(); });
    expect(writes).not.toHaveBeenCalled();
  });

  it("does not let a stale notification undo a local copy", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    const read = port.getThemeDetail;
    let releaseOld: (() => void) | undefined;
    let held = false;
    port.getThemeDetail = async ({ themeId: id }: { themeId: string }) => {
      const snapshot = await read({ themeId: id });
      if (held) return snapshot;
      held = true;
      return new Promise(resolve => { releaseOld = () => resolve(snapshot); });
    };
    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(releaseOld).toBeDefined());
    await act(async () => { await result.current.copyFile(ABOUT); });
    expect(result.current.files.some(entry => entry.path === "pages/about-1.html")).toBe(true);
    await act(async () => { releaseOld!(); });
    expect(result.current.files.some(entry => entry.path === "pages/about-1.html")).toBe(true);
    expect(result.current.selected).toBe("pages/about-1.html");
  });

  it("clears the selection, without touching the address bar, when an external writer removes every file", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    for (const path of [INDEX, ABOUT, STYLE]) await port.deleteThemeFile({ themeId: "basic", path: path });
    const searchBefore = window.location.search;

    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));

    await waitFor(() => expect(result.current.files).toEqual([]));
    expect(result.current.selected).toBeNull();
    expect(result.current.source).toBe("");
    expect(result.current.error).toBeNull();
    expect(window.location.search).toBe(searchBefore);
  });

  it("does not re-read the open file's text on a refresh when its earlier read failed", async () => {
    const port = fixture();
    port.getThemeFile = () => Promise.reject(new Error("disk busy"));
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.error).toBe("disk busy"));
    expect(result.current.sourceLoaded).toBe(false);
    const reads = vi.spyOn(port, "getThemeFile");
    await port.copyThemeFile({ themeId: "basic", path: ABOUT });

    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));

    await waitFor(() => expect(result.current.files.some(entry => entry.path === "pages/about-1.html")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).not.toHaveBeenCalled();
    expect(result.current.selected).toBe(INDEX);
  });

  it("stays silent when a refresh read fails after the operator opened another file", async () => {
    const port = fixture();
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    const serverRead = port.getThemeFile.bind(port);
    let failRead: (() => void) | undefined;
    port.getThemeFile = ({ themeId, path }: { themeId: string; path: string }) => path === INDEX
      ? new Promise((_resolve, reject) => { failRead = () => reject(new Error("read timed out")); })
      : serverRead({ themeId, path });

    act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
    await waitFor(() => expect(failRead).toBeDefined());
    act(() => result.current.select(ABOUT));
    await waitFor(() => expect(result.current.source).toBe("About"));
    await act(async () => {
      failRead!();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.error).toBeNull();
    expect(result.current.selected).toBe(ABOUT);
  });

  it("unsubscribes from the theme feed on unmount", async () => {
    const port = fixture();
    const { result, unmount } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    const reads = vi.spyOn(port, "getThemeDetail");
    unmount();
    act(() => publishThemePreviewRefresh({ revision: "after-explore-unmount" }));
    expect(reads).not.toHaveBeenCalled();
  });
});

describe("dispatchPublishToggle", () => {
  it("a live toggle asks for the opposite of its published state", () => {
    const setPagePublished = vi.fn(async () => {});
    dispatchPublishToggle({ state: { kind: "toggle", published: true }, setPagePublished });
    dispatchPublishToggle({ state: { kind: "toggle", published: false }, setPagePublished });
    expect(setPagePublished.mock.calls).toEqual([[false], [true]]);
  });

  it("a locked switch dispatches nothing, whatever position it shows", () => {
    const setPagePublished = vi.fn(async () => {});
    dispatchPublishToggle({ state: { kind: "locked", on: true, reason: "index is always live" }, setPagePublished });
    dispatchPublishToggle({ state: { kind: "locked", on: false, reason: "a template shell has no route" }, setPagePublished });
    expect(setPagePublished).not.toHaveBeenCalled();
  });
});

describe("useThemeExplore — rename while a clicked file is still loading", () => {
  const FILES = [
    { path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true },
    { path: "css/a.css", group: "style" as const, readable: true, editable: true, resettable: true },
    { path: "css/b.css", group: "style" as const, readable: true, editable: true, resettable: true },
  ];

  /** A port whose read of `css/b.css` stays in flight until the test releases it. */
  async function clickBWhileItsReadIsInFlight() {
    // Every read of b.css, so a release cannot miss one the cache started again.
    const releases: Array<() => void> = [];
    const port = createFakeThemeExplorePort({
      files: FILES,
      contents: { "pages/index.html": "<html></html>", "css/b.css": ".b {}" },
    });
    const readNow = port.getThemeFile.bind(port);
    port.getThemeFile = vi.fn((input: { themeId: string; path: string }) =>
      input.path === "css/b.css"
        ? new Promise<{ content: string }>((resolve) => {
            releases.push(() => resolve({ content: ".b {}" }));
          })
        : readNow(input)
    );
    const rendered = renderHook(() => useThemeExplore({ themeId: "t", dependencies: { port, t: (k) => k } }));
    await waitFor(() => expect(rendered.result.current.source).toBe("<html></html>"));
    act(() => rendered.result.current.select("css/b.css"));
    await waitFor(() => expect(releases.length).toBeGreaterThan(0));
    return { ...rendered, releases };
  }

  it("still opens the clicked file when another file's rename lands first", async () => {
    const { result, releases } = await clickBWhileItsReadIsInFlight();

    act(() => result.current.startRename("css/a.css"));
    act(() => result.current.setRenameDraft("a2.css"));
    act(() => result.current.commitRename());
    await waitFor(() => expect(result.current.notice).toBe("Renamed to css/a2.css"));

    await act(async () => releases.forEach((release) => release()));

    await waitFor(() => expect(result.current.selected).toBe("css/b.css"));
    expect(result.current.source).toBe(".b {}");
  });

  it("opens the clicked file under its new name when it is the one renamed", async () => {
    const { result } = await clickBWhileItsReadIsInFlight();

    act(() => result.current.startRename("css/b.css"));
    act(() => result.current.setRenameDraft("b2.css"));
    act(() => result.current.commitRename());

    await waitFor(() => expect(result.current.selected).toBe("css/b2.css"));
    expect(result.current.source).toBe(".b {}");
  });
});
