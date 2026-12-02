import assert from "node:assert/strict";
import test from "node:test";

import { resolveStaticTierPageShellFallback } from "../static-page-shell.js";
import { resolveTemplateBranchChoice } from "../static-template-choice.js";
import type { DiscoveredTheme } from "../theme.js";
import type { ThemeTier } from "../render-contract.js";

/**
 * @file Unit coverage for {@link resolveStaticTierPageShellFallback} — the 2026-09-02 fix that gives
 * an untemplated `html`-format Page a `static` theme's own document shell instead of Tovu's generic
 * `pageShell()` chrome.
 *
 * Until this file existed the function had NO unit test anywhere: `server/__tests__/routes/post-
 * template-site-serving.test.ts` covered it only through the HTTP boundary (and its own comment
 * deferred unit coverage to a `static-render.test.ts` that was never written). The HTTP tests prove
 * the WIRING; these prove the RESOLUTION RULE, including every arm that must return `undefined` —
 * the asymmetries that keep the `terms-of-service` regression closed (`isEligibleForTemplateBranch`'s
 * own doc records that bug: a Post-shaped template applied to a Page that never asked for one).
 *
 * Naming follows this directory's established `static-render-<topic>.test.ts` convention
 * (`static-render-token-sentinel`, `static-render-api-version`, `static-render-asset-quotes`).
 */

const CONTENT_SLOT = `<div data-embed-config='{"type":"content"}'></div>`;

/** A `page-shell.html` shaped like the real one `themes/static/basic` ships — a complete document
 *  whose one content slot is what the fallback's `markersOfType(html, "content")` check looks for. */
const PAGE_SHELL_HTML = `<html data-theme="dark"><body><main>${CONTENT_SLOT}</main></body></html>`;

interface ThemeOptions {
  tier?: ThemeTier;
  pages?: Record<string, string>;
  /** Overridden per warn test: the one-time miss diagnostic dedupes on its own message text (which
   *  embeds the theme id), so two tests sharing an id would silence the second one's warning. */
  id?: string;
}

function makeTheme(options: ThemeOptions = {}): DiscoveredTheme {
  return {
    manifest: {
      id: options.id ?? "page-shell-fallback-test",
      name: "Page Shell Fallback Test",
      version: "1.0.0",
      tier: options.tier ?? "static",
      engine: 1,
      // Deliberately present and non-empty: the fallback must NOT consult `templates` or its
      // ordering (that is exactly the "array position 0 carries no meaning" trap it exists to
      // avoid), so a theme listing an unrelated template must not change any answer below.
      templates: ["blog-post.html"],
    },
    dir: "/fake",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: options.pages ?? { "page-shell": PAGE_SHELL_HTML },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  };
}

test("a static-tier html Page resolves the theme's own page-shell.html (legacy name, no pages-default.html present)", () => {
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme: makeTheme(), post: post }),
    "page-shell.html"
  );
});

// 2026-09-03 posts-*/pages-* rename: `basic` renamed `page-shell.html` -> `pages-default.html`;
// Installed legacy themes may still use the old name. Prefer the new name when both exist.
test("prefers the new pages-default.html over the legacy page-shell.html when a theme ships both", () => {
  const theme = makeTheme({
    pages: {
      "pages-default": PAGE_SHELL_HTML,
      "page-shell": "<html><body><main>legacy copy, must not be picked when the new one exists</main></body></html>",
    },
  });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    "pages-default.html"
  );
});

test("a theme shipping only the renamed pages-default.html (the live basic theme's shape) resolves it", () => {
  const theme = makeTheme({ pages: { "pages-default": PAGE_SHELL_HTML } });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    "pages-default.html"
  );
});

test("falls back to the legacy page-shell.html when the new pages-default.html is absent (an installed legacy theme)", () => {
  const theme = makeTheme({ pages: { "page-shell": PAGE_SHELL_HTML } });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    "page-shell.html"
  );
});

test("a slotless pages-default.html loses to a usable legacy page-shell.html later in the candidate order", () => {
  const theme = makeTheme({
    pages: {
      "pages-default": "<html><body><main>no slot here</main></body></html>",
      "page-shell": PAGE_SHELL_HTML,
    },
  });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    "page-shell.html"
  );
});

test("a static theme that does not ship page-shell.html resolves nothing", () => {
  // The live majority case: only 2 of the 5 static themes installed under `sites/tovu-com/themes/
  // static/` ship this file, so this arm — not the one above — is what a tailark theme hits.
  const theme = makeTheme({ pages: { index: PAGE_SHELL_HTML, about: PAGE_SHELL_HTML } });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    undefined
  );
});

test("a page-shell.html carrying no content slot resolves nothing", () => {
  // Same contract `resolveTemplate`'s own `resolveAgainstTheme` enforces: a shell with nowhere to
  // put the body is not a usable shell, and is indistinguishable from not having one.
  const theme = makeTheme({ pages: { "page-shell": "<html><body><main>no slot here</main></body></html>" } });
  const post = { kind: "page", bodyFormat: "html" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme, post: post }),
    undefined
  );
});

test("BARE PAGE: an html-format Page with templateChoice \"\" resolves nothing — never hand a bare Page the shell", () => {
  // Owner ruling 2026-09-23: "" means a bare page (no theme chrome at all), and a page shell IS theme
  // chrome. Only "" is bare — null keeps resolving the shell (see the tests below).
  const post = { kind: "page", bodyFormat: "html", templateChoice: "" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({
      theme: makeTheme(),
      post: post,
    }),
    undefined
  );
});

test("BARE PAGE: a doc-format Page with templateChoice \"\" also resolves nothing", () => {
  const post = { kind: "page", bodyFormat: "doc", templateChoice: "" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({
      theme: makeTheme(),
      post: post,
    }),
    undefined
  );
});

test("a Page with templateChoice null still resolves the shell — only \"\" is bare", () => {
  const post = { kind: "page", bodyFormat: "html", templateChoice: null } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({
      theme: makeTheme(),
      post: post,
    }),
    "page-shell.html"
  );
});

test("resolveTemplateBranchChoice: a bare Page (templateChoice \"\") is ineligible, never routed to the page shell", () => {
  // Composed-function guard: even though resolveStaticTierPageShellFallback alone already refuses a
  // bare Page, this proves the caller-facing composition (`renderTemplateBranchIfEligible`'s own
  // dependency) agrees — a bare Page must reach "ineligible", not "page-shell".
  const theme = makeTheme();
  const post = { kind: "page", bodyFormat: "html", templateChoice: "" } as const;
  assert.deepEqual(
    resolveTemplateBranchChoice({ theme, post: post }),
    { kind: "ineligible" }
  );
});

test("resolveTemplateBranchChoice preserves shell fallback and explicit template choices", () => {
  const theme = makeTheme();
  for (const bodyFormat of ["doc", "html"] as const) {
    const post = { kind: "page", bodyFormat, templateChoice: null } as const;
    assert.deepEqual(
      resolveTemplateBranchChoice({ theme, post: post }),
      { kind: "page-shell", templateChoice: "page-shell.html" }
    );
    for (const kind of ["page", "post"] as const) {
      const post = { kind, bodyFormat, templateChoice: "blog-post.html" } as const;
      assert.deepEqual(
        resolveTemplateBranchChoice({ theme, post: post }),
        { kind: "as-chosen" }
      );
    }
  }
});

test("a doc-format Page resolves the shell too — a Page is BORN doc-format and must not need a save first", () => {
  // INVERTED 2026-09-16 (owner: "it shouldnt need to be saved to render correctly"). This test used
  // to assert `undefined` here, on the reasoning that `isPageTemplateChoiceEligible` already owns the
  // doc-format Page rule and a shell here would be a second spelling of it.
  //
  // That reasoning missed which rows are actually in this state. `createPost` forces
  // `(bodyFormat: "doc", bodyHtml: null)` by construction (`features/post/post.ts`'s
  // `resolveBodyFields`) for the agent tool and the admin's "New Page" button alike — so doc-format
  // with no choice is not an exotic legacy shape, it is how EVERY Page begins, and the old scoping
  // silently required a save before a Page could render in its own theme. Measured before the change:
  // such a Page served a 1231-byte Tovu-generic shell with no `data-theme` and no `/theme-assets/`.
  const post = { kind: "page", bodyFormat: "doc" } as const;
  assert.equal(
    resolveStaticTierPageShellFallback({ theme: makeTheme(), post: post }),
    "page-shell.html"
  );
});

test("a Post resolves nothing, in BOTH body formats — the asymmetry that keeps terms-of-service fixed", () => {
  for (const bodyFormat of ["doc", "html"] as const) {
    const post = { kind: "post", bodyFormat } as const;
    assert.equal(
      resolveStaticTierPageShellFallback({ theme: makeTheme(), post: post }),
      undefined,
      `a ${bodyFormat}-format Post must never be handed the page shell`
    );
  }
});

test("a non-static tier resolves nothing even when a page keyed 'page-shell' exists", () => {
  // `pageShell()` IS the only shell the declarative/templated/handlebars tiers have, so the generic
  // path is genuinely correct for them and must stay untouched.
  for (const tier of ["declarative", "templated", "handlebars", "code"] as const) {
    const post = { kind: "page", bodyFormat: "html" } as const;
    assert.equal(
      resolveStaticTierPageShellFallback({ theme: makeTheme({ tier }), post: post }),
      undefined,
      `tier '${tier}' must not resolve a static-tier page shell`
    );
  }
});

/** Runs `fn` with `console.warn` captured, returning every warning it emitted. Same capture shape
 *  `static-render-token-sentinel.test.ts` uses for this module's other `[theme]` warnings. */
function capturingWarnings(fn: () => void): unknown[][] {
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args);
  try {
    fn();
  } finally {
    console.warn = originalWarn;
  }
  return warnings;
}

test("a static theme with no page-shell.html warns, so the silent no-op is observable", () => {
  // Without this the miss is invisible: the caller just renders Tovu's generic chrome and returns
  // HTTP 200, so switching the active theme to a tailark theme reopens ed1dd2e9's bug with no log,
  // no error, and no test signal anywhere.
  const theme = makeTheme({ id: "warn-no-shell", pages: { index: PAGE_SHELL_HTML } });

  const warnings = capturingWarnings(() => {
    const post = { kind: "page", bodyFormat: "html" } as const;
    resolveStaticTierPageShellFallback({ theme, post: post });
  });

  assert.deepEqual(warnings, [
    [
      "[theme] static theme 'warn-no-shell' ships none of 'pages-default.html', 'page-shell.html'; untemplated html Pages render in Tovu's generic chrome instead of this theme's own document",
    ],
  ]);
});

test("a page-shell.html with no content slot warns with its own distinct reason", () => {
  const theme = makeTheme({ id: "warn-no-slot", pages: { "page-shell": "<html><body>no slot</body></html>" } });

  const warnings = capturingWarnings(() => {
    const post = { kind: "page", bodyFormat: "html" } as const;
    resolveStaticTierPageShellFallback({ theme, post: post });
  });

  assert.deepEqual(warnings, [
    [
      `[theme] static theme 'warn-no-slot' ships a 'page-shell.html' with no {"type":"content"} slot; untemplated html Pages render in Tovu's generic chrome instead of this theme's own document`,
    ],
  ]);
});

test("the miss warning fires ONCE per theme, not once per request", () => {
  // This path runs on every request to every untemplated html Page, so an unbounded warn would
  // bury its own signal.
  const theme = makeTheme({ id: "warn-once", pages: {} });

  const warnings = capturingWarnings(() => {
    for (let i = 0; i < 3; i += 1) {
      const post = { kind: "page", bodyFormat: "html" } as const;
      resolveStaticTierPageShellFallback({ theme, post: post });
    }
  });

  assert.equal(warnings.length, 1, "three resolutions of the same missing shell must warn exactly once");
});

test("a resolvable page shell, and every arm that never consults the shell at all, warn nothing", () => {
  const warnings = capturingWarnings(() => {
    const htmlPage = { kind: "page", bodyFormat: "html" } as const;
    resolveStaticTierPageShellFallback({ theme: makeTheme({ id: "warn-none-ok" }), post: htmlPage });
    const post = { kind: "post", bodyFormat: "doc" } as const;
    resolveStaticTierPageShellFallback({ theme: makeTheme({ id: "warn-none-post" }), post: post });
    const docPage = { kind: "page", bodyFormat: "doc" } as const;
    resolveStaticTierPageShellFallback({ theme: makeTheme({ id: "warn-none-doc" }), post: docPage });
    const nonStaticPage = { kind: "page", bodyFormat: "html" } as const;
    resolveStaticTierPageShellFallback({
      theme: makeTheme({ id: "warn-none-tier", tier: "declarative", pages: {} }),
      post: nonStaticPage,
    });
  });

  assert.deepEqual(warnings, [], "a non-static tier, a Post, a doc Page, and a successful resolve are all silent");
});

test("two slotless shells diagnose the preferred filename and leave the Page unresolved", () => {
  const theme = makeTheme({ id: "gap-both-slotless", pages: {
    "pages-default": "<main>New shell without a slot</main>",
    "page-shell": "<article>Legacy shell without a slot</article>",
  } });
  const warnings = capturingWarnings(() => {
    assert.equal(resolveStaticTierPageShellFallback({ theme, post: { kind: "page", bodyFormat: "html" } }), undefined);
  });
  assert.deepEqual(warnings, [[
    `[theme] static theme 'gap-both-slotless' ships a 'pages-default.html' with no {"type":"content"} slot; untemplated html Pages render in Tovu's generic chrome instead of this theme's own document`,
  ]]);
});

test("a changed shell miss reason warns again for the same theme and deduplicates each reason", () => {
  const theme = makeTheme({ id: "gap-changed-shell-reason", pages: {} });
  const post = { kind: "page", bodyFormat: "doc" } as const;
  const warnings = capturingWarnings(() => {
    assert.equal(resolveStaticTierPageShellFallback({ theme, post }), undefined);
    theme.pages["pages-default"] = "<main>No content slot</main>";
    assert.equal(resolveStaticTierPageShellFallback({ theme, post }), undefined);
    assert.equal(resolveStaticTierPageShellFallback({ theme, post }), undefined);
  });
  assert.deepEqual(warnings, [
    ["[theme] static theme 'gap-changed-shell-reason' ships none of 'pages-default.html', 'page-shell.html'; untemplated html Pages render in Tovu's generic chrome instead of this theme's own document"],
    [`[theme] static theme 'gap-changed-shell-reason' ships a 'pages-default.html' with no {"type":"content"} slot; untemplated html Pages render in Tovu's generic chrome instead of this theme's own document`],
  ]);
});
