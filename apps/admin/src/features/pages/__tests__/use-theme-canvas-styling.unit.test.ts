import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ThemeServerResponseError } from "../hooks/theme-canvas-dependencies.hooks";
import { createFakeThemeCanvasPort } from "@/features/pages/__tests__/support/theme-canvas-fake-port";
import {
  resolveCanvasTemplateChoice,
  templateMarkupUrl,
  themeLightTokensUrl,
  themeStylesheetUrl,
  themeTokensUrl,
  tokensToCanvasCss,
  useThemeCanvasStyling,
} from "../hooks/use-theme-canvas-styling.hooks";

/**
 * @file The Interactive tab used to edit every page against browser defaults — Times on white —
 * because its GrapesJS canvas loaded no stylesheet at all. This covers what now resolves the CSS it
 * renders against: the active theme's own stylesheet URL, plus the `:root` token block that
 * stylesheet's `var(--x)` references need to mean anything.
 */

const DARK = { "--bg": "oklch(9% 0.004 250)", "--fg": "oklch(96% 0.003 250)" };
const LIGHT = { "--bg": "#f6f9f8", "--fg": "#09140f" };

it("treats only a typed light-token 404 as an expected missing variant", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const error of [new ThemeServerResponseError({ status: 404 }), new Error("the theme server responded with 404")]) {
      const port = {
        ...createFakeThemeCanvasPort(),
        fetchThemeTokens: async ({ url }: { url: string }) => {
          if (url.endsWith("tokens.light.json")) throw error;
          return DARK;
        },
      };
      const hook = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));
      await waitFor(() => expect(hook.result.current.status).toBe("ready"));
      hook.unmount();
    }
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[theme-canvas] Could not load light theme tokens", "Error");
  } finally {
    log.mockRestore();
  }
});

describe("a theme asset that cannot be loaded", () => {
  const tokensByUrl = { "/theme-assets/basic/tokens.json": DARK };

  async function settle({ port, templateChoice = null }: { port: ReturnType<typeof createFakeThemeCanvasPort>; templateChoice?: string | null }) {
    const hook = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice }));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    return hook.result.current;
  }

  it("marks and logs a failed token file", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await settle({ port: createFakeThemeCanvasPort() })).toMatchObject({ failed: true });
      expect(log).toHaveBeenCalledWith("[theme-canvas] Could not load the theme styles", expect.any(String));
    } finally {
      log.mockRestore();
    }
  });

  it("marks and logs a chosen template that no request can read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const state = await settle({ port: createFakeThemeCanvasPort({ tokensByUrl }), templateChoice: "blog-post.html" });
      expect(state).toMatchObject({ failed: true });
      expect(log).toHaveBeenCalledWith("[theme-canvas] Could not load the page template", expect.any(String));
    } finally {
      log.mockRestore();
    }
  });

  it("stays quiet when the theme simply ships no page shell", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const templateChoice = resolveCanvasTemplateChoice({ templateChoice: null, bodyFormat: "html" });
      const state = await settle({ port: createFakeThemeCanvasPort({ tokensByUrl }), templateChoice });
      expect(state).not.toHaveProperty("failed");
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe("themeStylesheetUrl", () => {
  it("points at the v2 stylesheet for an apiVersion: 2 theme", () => {
    expect(themeStylesheetUrl({ themeId: "basic", apiVersion: 2 })).toBe("/theme-assets/basic/css/theme.css");
  });

  it("points at the v1 stylesheet when the theme's apiVersion is unknown", () => {
    expect(themeStylesheetUrl({ themeId: "basic", apiVersion: undefined })).toBe("/theme-assets/basic/css/styles.css");
  });

  it("encodes the theme id, but not the path separators inside the layout's own path", () => {
    expect(themeStylesheetUrl({ themeId: "my theme", apiVersion: 2 })).toBe("/theme-assets/my%20theme/css/theme.css");
  });
});

describe("themeTokensUrl / themeLightTokensUrl", () => {
  it("builds the two token-file URLs the static-asset mount serves", () => {
    expect(themeTokensUrl({ themeId: "basic" })).toBe("/theme-assets/basic/tokens.json");
    expect(themeLightTokensUrl({ themeId: "basic" })).toBe("/theme-assets/basic/tokens.light.json");
  });
});

describe("templateMarkupUrl", () => {
  it("points at the v2 render/pages folder for an apiVersion: 2 theme", () => {
    expect(templateMarkupUrl({ themeId: "basic", apiVersion: 2, templateChoice: "blog-post.html" })).toBe("/theme-assets/basic/render/pages/blog-post.html");
  });

  it("points at the v1 pages folder when apiVersion is unknown", () => {
    expect(templateMarkupUrl({ themeId: "basic", apiVersion: undefined, templateChoice: "blog-post.html" })).toBe("/theme-assets/basic/pages/blog-post.html");
  });

  it("encodes the template filename, unlike pagesDir's own real / separator", () => {
    expect(templateMarkupUrl({ themeId: "basic", apiVersion: 2, templateChoice: "my template.html" })).toBe("/theme-assets/basic/render/pages/my%20template.html");
  });
});

describe("tokensToCanvasCss", () => {
  it("puts default-mode tokens on :root and light-mode tokens behind [data-theme=\"light\"]", () => {
    expect(tokensToCanvasCss({ tokens: DARK, lightTokens: LIGHT })).toBe(
      ':root{--bg:oklch(9% 0.004 250);--fg:oklch(96% 0.003 250);}:root[data-theme="light"]{--bg:#f6f9f8;--fg:#09140f;}',
    );
  });

  it("emits only the :root block for a theme that ships no light variant", () => {
    expect(tokensToCanvasCss({ tokens: DARK, lightTokens: undefined })).toBe(":root{--bg:oklch(9% 0.004 250);--fg:oklch(96% 0.003 250);}");
  });

  it("returns nothing at all when the theme has no usable tokens", () => {
    expect(tokensToCanvasCss({ tokens: {}, lightTokens: LIGHT })).toBe("");
  });

  // GrapesJS injects this CSS by concatenating it into a `<style>…</style>` string and parsing that
  // as HTML, so a token value carrying `</style>` would escape into markup — and themes are
  // downloadable from a marketplace, so token files are not fully trusted input.
  it("drops a token whose value could break out of the <style> element", () => {
    const css = tokensToCanvasCss({ tokens: { ...DARK, "--evil": "red</style><script>alert(1)</script>" }, lightTokens: undefined });
    expect(css).not.toContain("<script>");
    expect(css).not.toContain("</style>");
    expect(css).toContain("--bg:oklch(9% 0.004 250);");
  });

  it("drops a token whose value could close the rule and start a new one", () => {
    expect(tokensToCanvasCss({ tokens: { ...DARK, "--evil": "red}body{display:none" }, lightTokens: undefined })).not.toContain("display:none");
  });

  it("drops a key that is not a plain custom property name", () => {
    expect(tokensToCanvasCss({ tokens: { ...DARK, "body { color": "red" }, lightTokens: undefined })).not.toContain("body {");
  });

  it("drops non-string values from a third-party token document while preserving valid tokens", () => {
    expect(tokensToCanvasCss({ tokens: JSON.parse('{"--invalid":42,"--color":"blue"}'), lightTokens: undefined }))
      .toBe(":root{--color:blue;}");
  });
});

describe("useThemeCanvasStyling", () => {
  it("settles ready without styling when every default token is unusable", async () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: {
      "/theme-assets/basic/tokens.json": { "--unsafe": "red;display:none" },
      "/theme-assets/basic/tokens.light.json": LIGHT,
    } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));
    await waitFor(() => expect(result.current).toEqual({ status: "ready", styling: {} }));
  });

  it.each(["resolves", "rejects"] as const)("keeps the new theme when an obsolete request %s", async outcome => {
    let resolveOld!: (tokens: typeof DARK) => void;
    let rejectOld!: (reason: Error) => void;
    const oldTokens = new Promise<typeof DARK>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const base = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const port = { ...base, fetchThemeTokens: ({ url }: { url: string }) => {
      if (url === "/theme-assets/old/tokens.json") return oldTokens;
      return base.fetchThemeTokens({ url });
    } };
    const { result, rerender } = renderHook(({ theme }) => useThemeCanvasStyling({ themeId: theme, apiVersion: 2, port }), {
      initialProps: { theme: "old" },
    });
    rerender({ theme: "basic" });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", styling: {
      stylesheets: ["/theme-assets/basic/css/theme.css"],
      css: ":root{--bg:oklch(9% 0.004 250);--fg:oklch(96% 0.003 250);}",
      contentWrapper: undefined,
    } }));
    const current = result.current;
    await act(async () => {
      if (outcome === "resolves") resolveOld({ "--bg": "red", "--fg": "blue" });
      else rejectOld(new Error("obsolete fetch failed"));
    });
    expect(result.current).toBe(current);
  });

  it("stays pending until the active theme id is known", () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: null, apiVersion: 2, port }));
    expect(result.current).toEqual({ status: "pending" });
  });

  it("resolves to the theme's stylesheet plus its token CSS", async () => {
    const port = createFakeThemeCanvasPort({
      tokensByUrl: {
        "/theme-assets/basic/tokens.json": DARK,
        "/theme-assets/basic/tokens.light.json": LIGHT,
      },
    });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({
      status: "ready",
      styling: {
        stylesheets: ["/theme-assets/basic/css/theme.css"],
        css: tokensToCanvasCss({ tokens: DARK, lightTokens: LIGHT }),
      },
    });
  });

  it("still resolves for a theme that ships no light token file", async () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({
      status: "ready",
      styling: { stylesheets: ["/theme-assets/basic/css/theme.css"], css: tokensToCanvasCss({ tokens: DARK, lightTokens: undefined }) },
    });
  });

  // Deliberately NOT "ship the stylesheet anyway": a v2 theme's stylesheet reads `var(--x)`
  // exclusively, so without tokens it styles nothing while still displacing GrapesJS's own white
  // canvas background. Falling all the way back is the only outcome that reproduces exactly what the
  // tab did before canvas styling existed.
  it("falls back to no canvas styling at all when the required token file cannot be read", async () => {
    const port = createFakeThemeCanvasPort();
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({ status: "ready", styling: {}, failed: true });
  });

  it("reads the tokens through the injected port, never through fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
      const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

      await waitFor(() => expect(result.current.status).toBe("ready"));
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Bug B, Slice B1 (pages-redo plan): every Interactive mount re-links the theme stylesheet fresh
  // (served `cache-control: public, max-age=0`), so this hook fires a best-effort warm-up request for
  // the SAME URL in parallel with its own token fetches, ahead of `InteractiveHtmlEditor` linking it.
  it("warms the theme's stylesheet URL in parallel with the token fetches (Bug B, Slice B1)", async () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    let release!: (tokens: typeof DARK) => void;
    const tokens = new Promise<typeof DARK>((resolve) => { release = resolve; });
    vi.spyOn(port, "fetchThemeTokens").mockReturnValue(tokens);
    const warmSpy = vi.spyOn(port, "warmStylesheet");
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    try {
      expect(result.current.status).toBe("pending");
      expect(warmSpy).toHaveBeenCalledWith({ url: "/theme-assets/basic/css/theme.css" });
    } finally {
      await act(async () => { release(DARK); });
    }
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(warmSpy).toHaveBeenCalledWith({ url: "/theme-assets/basic/css/theme.css" });
  });

  it("still resolves ready styling when the stylesheet warm-up request rejects — it is fire-and-forget, never fatal", async () => {
    const port = {
      ...createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } }),
      warmStylesheet: async () => {
        throw new Error("warm-up network failure");
      },
    };
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({
      status: "ready",
      styling: { stylesheets: ["/theme-assets/basic/css/theme.css"], css: tokensToCanvasCss({ tokens: DARK, lightTokens: undefined }) },
    });
  });
});

describe("useThemeCanvasStyling — bounded pending state (Bug B, Slice B2)", () => {
  it("keeps the timed-out state when the required token request later rejects", async () => {
    vi.useFakeTimers();
    try {
      let rejectTokens!: (reason: Error) => void;
      const pending = new Promise<never>((_resolve, reject) => { rejectTokens = reject; });
      const port = { ...createFakeThemeCanvasPort(), fetchThemeTokens: () => pending };
      const { result, unmount } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));
      await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
      expect(result.current).toEqual({ status: "ready", styling: {}, failed: true });
      const timedOut = result.current;
      await act(async () => { rejectTokens(new Error("late network failure")); });
      expect(result.current).toBe(timedOut);
      unmount();
    } finally { vi.useRealTimers(); }
  });

  // Repro 2 in the pages-redo plan: `/theme-assets/*/tokens.json` hanging (API restarting behind the
  // Vite proxy) left the tab on "Loading the theme's styles…" forever, because the `Promise.all` this
  // hook races had no timeout. This bounds it — a hung fetch degrades to the same "no canvas styling"
  // outcome a fetch REJECTION already produced, just after a fixed wait instead of never.
  it("resolves to no canvas styling after the 8s timeout when the token fetch never settles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const port = {
        ...createFakeThemeCanvasPort(),
        // Never resolves or rejects — simulates the API hanging behind the dev proxy.
        fetchThemeTokens: () => new Promise<never>(() => {}),
      };
      const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));
      expect(result.current).toEqual({ status: "pending" });

      // Just under the bound: still pending, so the timeout isn't firing early.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7999);
      });
      expect(result.current).toEqual({ status: "pending" });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current).toEqual({ status: "ready", styling: {}, failed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a token fetch that resolves right after the timeout override the timed-out state — the timeout is final for that mount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let resolveTokens: (tokens: typeof DARK) => void = () => {};
      const pending = new Promise<typeof DARK>(resolve => { resolveTokens = resolve; });
      const port = {
        ...createFakeThemeCanvasPort(),
        fetchThemeTokens: () => pending,
      };
      const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      expect(result.current).toEqual({ status: "ready", styling: {}, failed: true });

      await act(async () => {
        resolveTokens(DARK);
        await Promise.resolve();
      });
      expect(result.current).toEqual({ status: "ready", styling: {}, failed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves immediately to ready with no styling when themeId is "" — a loaded presentation with no theme configured, not "still loading"', () => {
    const port = createFakeThemeCanvasPort();
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "", apiVersion: 2, port }));
    expect(result.current).toEqual({ status: "ready", styling: {} });
  });
});

describe('useThemeCanvasStyling — bare-page short-circuit (templateChoice === "", owner ruling 2026-09-23, S6)', () => {
  it('resolves immediately to ready with no styling for a bare Page ("" templateChoice) on a REAL, loaded theme', () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "" }));
    expect(result.current).toEqual({ status: "ready", styling: {} });
  });

  it("does not fetch tokens, template markup, or warm the stylesheet for a bare Page", () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const tokensSpy = vi.spyOn(port, "fetchThemeTokens");
    const markupSpy = vi.spyOn(port, "fetchTemplateMarkup");
    const warmSpy = vi.spyOn(port, "warmStylesheet");
    renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "" }));
    expect(tokensSpy).not.toHaveBeenCalled();
    expect(markupSpy).not.toHaveBeenCalled();
    expect(warmSpy).not.toHaveBeenCalled();
  });

  it("still resolves to no styling if templateChoice changes to bare AFTER a real theme was already ready", async () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result, rerender } = renderHook(({ templateChoice }: { templateChoice: string | null }) => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice }), {
      initialProps: { templateChoice: "blog-post.html" },
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.styling.stylesheets).toBeDefined();

    rerender({ templateChoice: "" });
    expect(result.current).toEqual({ status: "ready", styling: {} });
  });
});

describe("resolveCanvasTemplateChoice (Interactive-tab page-shell fallback)", () => {
  // The bug: `/admin/pages/passeios-noroeste-do-pacifico` (kind:page, bodyFormat:html,
  // templateChoice:NULL — the state every Page starts in) rendered the Interactive canvas full-bleed,
  // no container, no card borders, while Preview rendered it correctly through the active theme's own
  // `page-shell.html` (the same fallback `resolveStaticTierPageShellFallback` in
  // `apps/website/src/features/theme/static-render.ts` applies on the real render path).

  it("falls back to the theme's page-shell template for an untemplated html Page (null templateChoice)", () => {
    // New-name-first, 2026-09-03 posts-*/pages-* rename — `page-shell.html` is still tried second,
    // see the "retries the legacy candidate" describe block below.
    expect(resolveCanvasTemplateChoice({ templateChoice: null, bodyFormat: "html" })).toBe("pages-default.html");
  });

  // Bare-page ruling (2026-09-23, S6): `""` and `null` used to be interchangeable here (both fell back
  // to the page shell). They now diverge — `""` is a bare Page (no theme chrome at all), so it must
  // NOT resolve to the shell fallback any more; it passes straight through so
  // `useThemeCanvasStyling`'s own bare short-circuit (below) can read it and skip fetching entirely.
  it('does NOT fall back to the page-shell template for a bare html Page ("" templateChoice) — passes "" straight through', () => {
    expect(resolveCanvasTemplateChoice({ templateChoice: "", bodyFormat: "html" })).toBe("");
  });

  it("leaves an explicit templateChoice alone even on an html Page", () => {
    expect(resolveCanvasTemplateChoice({ templateChoice: "blog-post.html", bodyFormat: "html" })).toBe("blog-post.html");
  });

  // Negative case: a doc-format Page's "never chosen" state must NOT fall back — that shape has its
  // own `isPageTemplateChoiceEligible` handling server-side, and reopening the
  // terms-of-service/blog-post-title regression `isEligibleForTemplateBranch`'s doc records is exactly
  // what this asymmetry exists to prevent.
  it("does not fall back for a doc-format Page — null templateChoice stays null", () => {
    expect(resolveCanvasTemplateChoice({ templateChoice: null, bodyFormat: "doc" })).toBeNull();
  });

  it('does not fall back for a doc-format Page — "" templateChoice stays ""', () => {
    expect(resolveCanvasTemplateChoice({ templateChoice: "", bodyFormat: "doc" })).toBe("");
  });

  it("leaves an explicit templateChoice alone on a doc-format Page too", () => {
    expect(resolveCanvasTemplateChoice({ templateChoice: "blog-post.html", bodyFormat: "doc" })).toBe("blog-post.html");
  });
});

describe("useThemeCanvasStyling — content wrapper (templateChoice)", () => {
  const PAGE_SHELL = `<body>
    <main>
      <article class="post-detail wrap" data-reveal>
        <div data-embed-config='{"type":"content"}'></div>
      </article>
    </main>
  </body>`;

  it("includes the derived content wrapper when a template is chosen and its markup carries a content marker", async () => {
    const port = createFakeThemeCanvasPort({
      tokensByUrl: { "/theme-assets/basic/tokens.json": DARK },
      templatesByUrl: { "/theme-assets/basic/render/pages/page-shell.html": PAGE_SHELL },
    });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "page-shell.html" }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({
      status: "ready",
      styling: {
        stylesheets: ["/theme-assets/basic/css/theme.css"],
        css: tokensToCanvasCss({ tokens: DARK, lightTokens: undefined }),
        contentWrapper: [
          { tagName: "main", attributes: {} },
          { tagName: "article", attributes: { class: "post-detail wrap", "data-reveal": "" } },
          { tagName: "div", attributes: {} },
        ],
      },
    });
  });

  it("has no content wrapper when templateChoice is null — the default, pre-existing call shape", async () => {
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.styling.contentWrapper).toBeUndefined();
  });

  // Bare-page ruling (2026-09-23, S6): `""` used to reach this hook's normal fetch path (via
  // `resolveCanvasTemplateChoice`'s old page-shell fallback) and settle asynchronously with no
  // wrapper. It now short-circuits to `NO_CANVAS_STYLING` synchronously — see the dedicated
  // "bare short-circuit" describe block below for full coverage of that behavior, including the
  // zero-fetches assertion. This case is folded into it; kept here only as a cross-reference.

  it("falls back to no content wrapper when the template markup fetch fails, without failing the whole canvas", async () => {
    // No entry seeded for the template URL — createFakeThemeCanvasPort rejects, same as a real 404.
    const port = createFakeThemeCanvasPort({ tokensByUrl: { "/theme-assets/basic/tokens.json": DARK } });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "missing.html" }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toEqual({
      status: "ready",
      styling: { stylesheets: ["/theme-assets/basic/css/theme.css"], css: tokensToCanvasCss({ tokens: DARK, lightTokens: undefined }) },
    });
  });

  it("falls back to no content wrapper when the template's markup has no content marker", async () => {
    const port = createFakeThemeCanvasPort({
      tokensByUrl: { "/theme-assets/basic/tokens.json": DARK },
      templatesByUrl: { "/theme-assets/basic/render/pages/no-marker.html": "<body><p>static</p></body>" },
    });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "no-marker.html" }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.styling.contentWrapper).toBeUndefined();
  });

  it("reads template markup through the injected port, never through fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const port = createFakeThemeCanvasPort({
        tokensByUrl: { "/theme-assets/basic/tokens.json": DARK },
        templatesByUrl: { "/theme-assets/basic/render/pages/page-shell.html": PAGE_SHELL },
      });
      const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "page-shell.html" }));

      await waitFor(() => expect(result.current.status).toBe("ready"));
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("useThemeCanvasStyling — legacy page-shell candidate fallback (2026-09-03 posts-*/pages-* rename)", () => {
  const PAGE_SHELL = `<body>
    <main>
      <article class="post-detail wrap" data-reveal>
        <div data-embed-config='{"type":"content"}'></div>
      </article>
    </main>
  </body>`;
  const EXPECTED_WRAPPER = [
    { tagName: "main", attributes: {} },
    { tagName: "article", attributes: { class: "post-detail wrap", "data-reveal": "" } },
    { tagName: "div", attributes: {} },
  ];

  it("retries the legacy page-shell.html candidate when the new pages-default.html 404s (an installed legacy theme)", async () => {
    const port = createFakeThemeCanvasPort({
      tokensByUrl: { "/theme-assets/basic/tokens.json": DARK },
      // No entry for `render/pages/pages-default.html` — only the legacy filename is seeded.
      templatesByUrl: { "/theme-assets/basic/render/pages/page-shell.html": PAGE_SHELL },
    });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "pages-default.html" }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.styling.contentWrapper).toEqual(EXPECTED_WRAPPER);
  });

  it("does not retry an explicit, non-shim templateChoice that 404s — only the page-shell shim's primary candidate does", async () => {
    // `blog-post.html` is a real operator choice (or a legacy stored value the render-path alias
    // resolves separately, `resolveTemplate`/`LEGACY_TEMPLATE_FILENAME_ALIASES`, `static-render.ts`) —
    // never this hook's own synthetic fallback, so it must stay a single-shot fetch exactly as before.
    const port = createFakeThemeCanvasPort({
      tokensByUrl: { "/theme-assets/basic/tokens.json": DARK },
      templatesByUrl: { "/theme-assets/basic/render/pages/page-shell.html": PAGE_SHELL },
    });
    const { result } = renderHook(() => useThemeCanvasStyling({ themeId: "basic", apiVersion: 2, port }, { templateChoice: "blog-post.html" }));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.styling.contentWrapper).toBeUndefined();
  });
});
