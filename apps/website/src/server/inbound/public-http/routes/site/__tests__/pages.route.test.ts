import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";

import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { createSeoPostPort } from "#src/features/seo/index";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import type { DiscoveredTheme } from "#src/features/theme/index";
import { loadTheme } from "#src/features/theme/index";
import {
  OriginNotVerifiedError,
  type OriginRegistryPort,
} from "@jini-ai/core/contracts/server/verified-origin";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { resolveMarketingPageOrOverride } from "../pages/handlers/marketing.js";
import { registerResolvePhase } from "#src/platform/routing/adapter";
import type { PageHeadHook } from "@jini-ai/cms/seo";
import { assertVisitorFailureHtml } from "#src/server/__tests__/helpers/assert-visitor-failure";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertDefaultConsentPage } from "#src/server/__tests__/helpers/default-consent-page";
import { unwrapRouteHandle } from "#src/server/__tests__/helpers/unwrap-route-handle";

/**
 * @file Regression coverage for the "brand-new workspace, no seeded content" 500 on the public
 * site routes (`registerSiteRoutes`, `pages.ts`) — real HTTP requests via `createApp`, with
 * in-memory repos overridden to reproduce a workspace that has a row in `workspaces` but NO
 * `presentation_settings` row yet (a freshly created workspace via SPEC-044's `CREATE_WORKSPACE`
 * admin route, or a `content.db` mid-seed) and no published posts.
 *
 * `getPresentationSettings` (`@jini-ai/cms/presentation`) throws `PresentationSettingsNotFoundError`
 * when `findByWorkspaceId` returns no row — both `pages.ts` route handlers previously let that
 * escape their own `Promise.all` uncaught, so it fell into a blind catch-all (a literal empty
 * `catch {}` on `GET /` and an untyped `catch (err)` fallback on `GET /:slug`) that turned it into
 * a bare 500, indistinguishable from a genuine server fault.
 */

async function startServer(
  overrides: Partial<ReturnType<typeof createRouteDeps>>,
  options: Parameters<typeof createApp>[1] = {},
) {
  const deps = { ...createRouteDeps(), ...overrides };
  // Rebind the derived SEO reader as well: both paths must see the same fixture posts.
  deps.seoDeps = { ...deps.seoDeps, postRepo: createSeoPostPort({ postRepo: deps.postRepo }, {}) };
  const server = createServer(createApp(deps, options));
  server.listen(0);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

for (const tier of ["static", "templated"] as const) {
  test(`publishes both token palettes on the home and secondary ${tier} routes`, async (t) => {
    const themeDir = mkdtempSync(path.join(tmpdir(), "tovu-token-routes-"));
    t.after(() => rmSync(themeDir, { recursive: true, force: true }));
    const id = `token-${tier}`;
    writeFileSync(path.join(themeDir, "theme.json"), JSON.stringify({
      id, name: "Token routes", version: "1", tier, engine: 1, modes: ["dark", "light"],
      defaultMode: "light", ...(tier === "static" ? { publishedPages: ["secondary"] } : {}),
    }));
    writeFileSync(path.join(themeDir, "tokens.json"), JSON.stringify({ "--color-probe": "#100100" }));
    writeFileSync(path.join(themeDir, "tokens.light.json"), JSON.stringify({ "--color-probe": "#eeeeaa" }));
    if (tier === "static") {
      mkdirSync(path.join(themeDir, "pages"));
      writeFileSync(path.join(themeDir, "pages", "index.html"), '<html><head><link rel="stylesheet" href="../css/styles.css" /></head><body>Home</body></html>');
      writeFileSync(path.join(themeDir, "pages", "secondary.html"), "<html><head><title>Secondary</title></head><body>Secondary</body></html>");
    } else {
      mkdirSync(path.join(themeDir, "templates"));
      writeFileSync(path.join(themeDir, "templates", "home.liquid"), "<main>Home</main>");
      writeFileSync(path.join(themeDir, "templates", "entry.liquid"), "<main>{{ post.title }}</main>");
    }
    const theme = loadTheme({ themeDir, id, source: "site" });
    assert.equal(theme.status, "valid", theme.errors.join(" "));
    const { workspaceId } = createRouteDeps();
    const post: PostRecord = {
      id: "secondary", workspaceId, slug: "secondary", title: "Secondary", kind: "post",
      status: "published", publishAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-01T00:00:00.000Z", version: 1,
      bodyFormat: "doc", bodyHtml: null, bodyJson: { type: "doc", content: [] },
    };
    const { server, baseUrl } = await startServer({
      themes: [theme],
      postRepo: new InMemoryPostRepo({}, { initialRows: tier === "templated" ? [post] : [] }),
    });
    t.after(() => closeServer(server));

    for (const route of ["/secondary", "/"]) {
      const response = await fetch(baseUrl + route);
      assert.equal(response.status, 200, route);
      const html = await response.text();
      assert.ok(html.includes("</head>"), route);
      if (tier === "templated") assert.ok(html.includes(route === "/" ? "<main>Home</main>" : "<main>Secondary</main>"), route);
      const head = html.slice(0, html.indexOf("</head>"));
      assert.match(head, /:root\s*\{[^}]*--color-probe: #100100;/, route);
      assert.match(head, /:root\[data-theme="light"\]\s*\{[^}]*--color-probe: #eeeeaa;/, route);
      assert.match(head, /<html\b[^>]*\bdata-theme="light"/, route);
    }
  });
}

test("GET /welcome: a missing presentation-settings row — not the empty post list — is what must not 500", async (t) => {
  // Both arms below share the identical "no posts seeded yet" condition (WORKSPACE_ID has zero
  // rows in postRepo either way), so the ONLY variable that differs between them is whether the
  // workspace's `presentation_settings` row exists. If both arms 404 the same way, the fix is
  // proven attributable to the missing-settings case specifically — not to some other shared
  // setup detail (an empty post list alone is already known-safe: `getPublishedPostBySlug`
  // throwing `PostNotFoundError` for an unseeded slug is the pre-existing, correct 404 path this
  // file's outer catch already handles).
  //
  // This also rules out the other candidate causes of a bare 500 the brief calls out: a genuinely
  // missing workspace (impossible here — `deps.workspaceId` is always the hardcoded boot-time id,
  // and both arms use the real, present `seededWorkspace` row via `postRepo`/`presentationRepo`
  // only, never `workspaceRepo`), an auth failure (these are public, unauthenticated routes), and
  // a DB connection error (everything here is an in-memory fake — no real DB is touched at all).

  // Baseline arm: presentation settings ARE seeded; no posts. Known-good today.
  const baseline = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(baseline.server));
  const baselineRes = await fetch(`${baseline.baseUrl}/welcome`);
  assert.equal(
    baselineRes.status,
    404,
    "control: settings present + no posts must already 404 (proves the empty post list alone is not the fault)"
  );

  // Treatment arm: remove ONLY the presentation-settings row — the brand-new/unseeded-workspace
  // condition — keeping the empty post list identical to the baseline.
  const treatment = await startServer({
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [] }),
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(treatment.server));
  const treatmentRes = await fetch(`${treatment.baseUrl}/welcome`);
  assert.equal(
    treatmentRes.status,
    404,
    "a brand-new workspace with no presentation-settings row must 404 the same as any other unseeded slug, not 500"
  );
});

test("GET /: a brand-new workspace with no presentation-settings row renders the empty-state home page instead of 500ing", async (t) => {
  const { server, baseUrl } = await startServer({
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [] }),
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200, "home route must render the default-theme empty state, not 500, when settings aren't seeded yet");
});

test("GET / 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [] });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("GET /:slug 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [] });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/anything`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

/** `/:slug`'s `String(req.params.slug ?? "")` is unreachable through any real HTTP request —
 *  `:slug` is a required route segment, so Express's own router can never dispatch to this
 *  handler with it `undefined`. Reaching into the router stack and calling the registered
 *  handler directly with a hand-built `req` genuinely executes the fallback (same technique
 *  `products.route.test.ts` uses for its own identical `?? ""` param guard). */
interface ExpressHandlerLayer {
  route?: { path: string; stack: { handle: (req: unknown, res: unknown, next: unknown) => unknown }[] };
}
interface ExpressAppWithRouter {
  _router: { stack: ExpressHandlerLayer[] };
}

function extractSlugHandler(app: ReturnType<typeof createApp>): (req: unknown, res: unknown, next: unknown) => unknown {
  const stack = (app as unknown as ExpressAppWithRouter)._router.stack;
  const layer = stack.find((l) => l.route?.path === "/:slug");
  if (!layer?.route) throw new Error(`route '/:slug' was not found in the router stack`);
  return unwrapRouteHandle(layer.route.stack[0].handle);
}

test("GET /:slug -- `req.params.slug ?? \"\"` fallback, forced via a direct handler call with slug omitted -- falls through to next(), not a crash", async () => {
  const app = createApp(createRouteDeps());
  const handler = extractSlugHandler(app);
  let nextCalled = false;
  const res = {
    status() {
      return res;
    },
    type() {
      return res;
    },
    send() {
      return res;
    },
  };

  await handler({ params: {} }, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true, "an empty-string slug fails the `[a-z0-9-]+` match, so this must fall through via next(), never respond itself");
});

test("GET /:slug -- slug === \"admin\", forced via a direct handler call -- falls through to next(), not a crash", async () => {
  // A real GET /admin never reaches this handler at all in the composed app (an earlier-mounted
  // admin route already claims it) -- this direct-handler-call technique is the only way to
  // exercise `slug === "admin"` specifically, the same reasoning the params-omitted test above
  // already established for this same OR-chain's first arm.
  const app = createApp(createRouteDeps());
  const handler = extractSlugHandler(app);
  let nextCalled = false;
  const res = {
    status() {
      return res;
    },
    type() {
      return res;
    },
    send() {
      return res;
    },
  };

  await handler({ params: { slug: "admin" } }, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true, "the literal slug \"admin\" must fall through via next(), never render as a site page");
});

test("GET /api -- a real request, not a direct handler call -- reaches Express's own default 404 (no handler ever responds), proving next() really was called for slug === \"api\"", async (t) => {
  const { server, baseUrl } = await startServer({});
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/api`);
  assert.equal(res.status, 404);
  const body = await res.text();
  assert.match(body, /Cannot GET \/api/, "Express's own bare 404 (not pages.ts's themed/bare 404) proves no handler, including pages.ts's own catch-all, ever claimed this request");
});

test("GET /index: a static theme's own index page is never treated as a marketing page at the /index URL -- it falls through to the ordinary (and here, missing) post lookup", async (t) => {
  const theme = staticThemeWithThemed404();
  const { server, baseUrl } = await startServer({
    themes: [theme],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/index`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(
    html.includes("Themed not found"),
    "must fall through to the ordinary 404 path (themed, since this fixture has one) -- NOT theme.pages.index's own 'home' content, which isMarketingPageSlug's `slug !== \"index\"` check exists specifically to prevent"
  );
});

function staticThemeWithThemed404({ html = "<html><body><main>Themed not found</main></body></html>" }: { html?: string } = {}): DiscoveredTheme {
  return {
    manifest: {
      id: "static-404-test-theme",
      name: "Static 404 Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/404-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      "404": html,
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET /:slug: a static theme's own pages/404.html renders instead of the bare fallback 404", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [staticThemeWithThemed404()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/does-not-exist-anywhere`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(html.includes("Themed not found"), "the theme's own 404 page content must render, not the bare <h1>404</h1> fallback");
});

test("GET /:slug: a themed 404 holds raw remote resources without visitor consent", async (t) => {
  const theme = staticThemeWithThemed404({
    html: `<main>Missing</main>
      <script src="/assets/local.js"></script>
      <script src="https://media.example/optional.js"></script>
      <iframe src="https://media.example/player"></iframe>
      <script>const loaderUrl = "https://www.clarity.ms/tag/example";</script>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [theme],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/missing-page`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.match(html, /<main>Missing<\/main>/);
  assert.match(html, /src="\/assets\/local\.js"/);
  assert.doesNotMatch(html, /media\.example/);
  assert.ok(html.includes('<template data-jini-consent-resource data-category="analytics"><script>const loaderUrl = "https://www.clarity.ms/tag/example";</script></template>'),
    "the shared consent client must receive the inline tracker as inert markup");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});

/** A post repo whose `findById` always misses regardless of what `findBySlug`/`list` return —
 *  models the only way `buildExtraHead`'s own `urlFor({ target: { kind: "entryRef", ... } })`
 *  call can fail for a post that was JUST resolved successfully by `getPublishedPostBySlug`:
 *  `resolveEntryRefTarget` (`routing.ts`) re-fetches by id rather than reusing the already-loaded
 *  record, so a repo that disagrees with itself between the two lookups is the only real trigger
 *  for this fallback outside of an actual data race. */
class UnresolvableCanonicalPostRepo extends InMemoryPostRepo {
  async findById(): Promise<PostRecord | null> {
    return null;
  }
}

test("GET /:slug (post route): buildExtraHead's canonical falls back to /<slug> when urlFor can't resolve the post's own entryRef", async (t) => {
  const deps = createRouteDeps();
  const post: PostRecord = {
    id: "post-broken-canonical",
    workspaceId: deps.workspaceId,
    title: "Broken canonical post",
    slug: "broken-canonical",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as PostRecord;

  const { server, baseUrl } = await startServer({
    postRepo: new UnresolvableCanonicalPostRepo({}, { initialRows: [post] }),
    pageHeadContributors: [canonicalContextProbe()],
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/broken-canonical`);
  assert.equal(res.status, 200, "the page must still render even though its own canonical URL couldn't be resolved");
  const html = await res.text();
  assert.ok(html.includes(`<link rel="canonical" href="${baseUrl}/broken-canonical"/>`));
  assert.ok(html.includes(`<meta property="og:url" content="${baseUrl}/broken-canonical"/>`));
});

// 2026-09-03 absolute-URL fix — reproduced on both production (`curl https://tovu.dev/documentation`)
// and local (`curl -sk https://localhost:3000/docs`) before this fix: every page emitted a RELATIVE
// `<link rel="canonical">`/`<meta property="og:url">`, which breaks Open Graph link previews (the
// protocol requires `og:url` to be absolute). Owner rule (2026-10-31): live serving joins them onto
// the REQUEST origin (`seo-render-context.ts`), never a stored one, so they follow `baseUrl`.

test("GET /:slug (post route): canonical and og:url are absolute, using the serving origin (2026-09-03 fix, 2026-10-31 rule)", async (t) => {
  const deps = createRouteDeps();
  const post: PostRecord = {
    id: "post-absolute-canonical",
    workspaceId: deps.workspaceId,
    title: "Absolute canonical post",
    slug: "absolute-canonical",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as PostRecord;

  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/absolute-canonical`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(
    html.includes(`<link rel="canonical" href="${baseUrl}/absolute-canonical"/>`),
    "canonical must be absolute, not the bare '/absolute-canonical' path this route emitted before the fix"
  );
  assert.ok(
    html.includes(`<meta property="og:url" content="${baseUrl}/absolute-canonical"/>`),
    "og:url must be absolute — the Open Graph protocol requires it, and a relative one breaks link previews"
  );
});

test("GET /: the root page's canonical is absolute with exactly one trailing slash, never '<origin>//' (2026-09-03 fix)", async (t) => {
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes(`<link rel="canonical" href="${baseUrl}/"/>`));
  assert.ok(!html.includes(`${baseUrl}//`), "the root path must never double up into a '//' after the origin");
});

/** A registry that always throws `OriginNotVerifiedError` — simulates a workspace with no verified
 *  origin registered yet, the disclosed degradation `toAbsoluteUrl` falls back to. */
class NoOriginRegistry implements OriginRegistryPort {
  async canonicalOrigin(): Promise<never> {
    throw new OriginNotVerifiedError({ message: "no verified origin registered for this workspace" });
  }
  async isAllowedRedirectTarget(): Promise<boolean> {
    return false;
  }
  async isAllowedEgressTarget(): Promise<boolean> {
    return false;
  }
}

test("GET /: with no verified origin registered, the page renders and canonical still uses the serving origin", async (t) => {
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    originRegistry: new NoOriginRegistry(),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200, "an unverified origin must degrade the canonical, never 500 the whole page");
  const html = await res.text();
  assert.ok(html.includes(`<link rel="canonical" href="${baseUrl}/"/>`));
});

/** A post repo whose `list` throws `PostNotFoundError` outright — not a realistic failure for a
 *  real adapter, but the only way to make the route's own `Promise.all([resolveActiveThemeId,
 *  listPublishedPosts, isPublicAssistantEnabled])` reject with exactly that error type BEFORE
 *  `theme = resolveActiveTheme(...)` ever runs, so `handlePostNotFoundOnSlugRoute`'s own `theme &&
 *  theme.manifest.tier === "static" ...` guard receives `theme === null` — every other test in this
 *  file that reaches that guard does so only after a successful theme resolution, so this is the
 *  only way to exercise the guard's own null-theme short-circuit specifically. */
class ThrowsPostNotFoundOnListPostRepo extends InMemoryPostRepo {
  async list(): Promise<PostRecord[]> {
    throw new PostNotFoundError("simulated: listPublishedPosts failed before theme resolution");
  }
}

test("GET /:slug: a PostNotFoundError thrown before theme resolution completes still 404s through the bare fallback (theme is null in the catch block)", async (t) => {
  const { server, baseUrl } = await startServer({
    postRepo: new ThrowsPostNotFoundOnListPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/anything`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(html.includes("404 — page not found"), "with theme null, handlePostNotFoundOnSlugRoute must fall straight to the bare fallback, never dereference theme.manifest");
});

/** `resolveMarketingPageOrOverride`'s `if (!staticHtml)` (pages.ts) checks FALSY, not merely
 *  `=== null` — so it is NOT provably dead the way the two `renderStaticPage(...) ?? ""` fallbacks
 *  in `renderViaTemplate` are (those only ever guard against `null`, per that function's own
 *  `?? ""` operator). `theme.pages[slug]` being a literal empty string is a real, if unusual,
 *  authoring state (an empty `.html` file on disk) that `isMarketingPageSlug`'s own
 *  `theme.pages[slug] !== undefined` guarantee does NOT rule out — `"" !== undefined` is true. This
 *  is the one real way to force `renderStaticPage({ theme, pageId: slug, menus })` (called with no
 *  `htmlOverride`, so `source = theme.pages[slug]`) to return a falsy, non-null string. */
function staticThemeWithEmptyPage(): DiscoveredTheme {
  return {
    manifest: {
      id: "static-empty-page-test-theme",
      name: "Static Empty Page Test Theme",
      publishedPages: ["empty-page"],
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/empty-page-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      "empty-page": "",
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET /empty-page: a static theme page whose own file is a literal empty string falls through to the ordinary post lookup (and 404s), rather than rendering as an empty 200", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [staticThemeWithEmptyPage()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/empty-page`);
  assert.equal(
    res.status,
    404,
    "renderStaticPage's falsy (empty-string) return must be treated as `{ kind: \"fallthrough\" }`, same as a genuinely missing page -- not silently sent as a 200"
  );
});

/** Force a plain post-store error through the home render failure boundary. */
class ThrowsUnexpectedErrorOnListPostRepo extends InMemoryPostRepo {
  async list(): Promise<PostRecord[]> {
    throw new Error("boom");
  }
}

test("GET / answers an unexpected exception with safe HTML and a recorded reference", async (t) => {
  const incidents = createRouteIncidentReporter();
  const { server, baseUrl } = await startServer({
    postRepo: new ThrowsUnexpectedErrorOnListPostRepo({}, { initialRows: [] }),
  }, { errorReporter: incidents.reporter });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 500);
  const { contentHtml } = assertDefaultConsentPage({ html: await res.text() });
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.home.render", diagnostics: [/boom/] });
  assertVisitorFailureHtml({ html: contentHtml, errorId: errorId! });
  assert.doesNotMatch(contentHtml, /boom/);
});

/**
 * A static theme shaped like every real one that ships a shared blog-post template: `pages` holds
 * BOTH real standalone marketing pages (`about`) and content-embedding template shells
 * (`blog-post`, `page-shell`) keyed identically, with only `manifest.templates` distinguishing the
 * two (`theme.ts`'s `templates?: string[]`). Four real themes on disk are shaped this way today
 * (`basic` and all three `tailark-*`; `portfolite` and `gracious-timing` were shaped this way too
 * before their 2026-08-31 removal).
 */
function staticThemeWithTemplateShells(): DiscoveredTheme {
  return {
    manifest: {
      id: "template-shell-test-theme",
      name: "Template Shell Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: ["blog-post.html", "page-shell.html"],
      // Theme pages are OFF by default (2026-08-30 owner decision): a manifest with no
      // `publishedPages` publishes nothing. The control below needs `about` reachable, so this
      // fixture opts in explicitly — keeping the test about the TEMPLATES exclusion, not the
      // publish default.
      publishedPages: ["about"],
    },
    dir: "/nonexistent/template-shell-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      about: "<html><body><main>About us</main></body></html>",
      "404": "<html><body><main>Themed not found</main></body></html>",
      "blog-post": '<html><body><main>{"type":"content"}</main></body></html>',
      "page-shell": '<html><body><main>{"type":"content"}</main></body></html>',
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET /:slug: a theme.manifest.templates shell is NOT its own reachable page", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [staticThemeWithTemplateShells()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  // Control: a genuine marketing page in the same `pages` record must still serve, so a failure
  // below is attributable to the templates exclusion specifically and not to the fixture being
  // unreachable for some unrelated reason (a broken theme, a slug regex miss, a route ordering bug).
  const control = await fetch(`${baseUrl}/about`);
  assert.equal(control.status, 200, "control: a real marketing page in the same theme must still render");
  assert.ok((await control.text()).includes("About us"), "control: and must render its own content");

  for (const shell of ["blog-post", "page-shell"]) {
    const res = await fetch(`${baseUrl}/${shell}`);
    assert.equal(
      res.status,
      404,
      `/${shell} is a content-embedding shell declared in theme.manifest.templates, not a standalone page -- serving it raw ships a document whose {"type":"content"} marker was never substituted`
    );
    assert.ok(
      !(await res.text()).includes('{"type":"content"}'),
      `/${shell} must not leak the unsubstituted content marker into a public response`
    );
  }
});

test("GET /404: a theme's own error page is not served as a 200 at its own slug", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [staticThemeWithTemplateShells()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/404`);
  assert.equal(
    res.status,
    404,
    "pages/404.html is the error document, not a marketing page -- a 200 here is a soft 404 that search engines index as real content (route-manifest.ts already excludes it; isMarketingPageSlug did not)"
  );
});

/**
 * Mirrors the real `basic` theme's signin/signup auth pair (`content/themes/static/basic/render/
 * pages/{signin,signup}.html`): two structurally identical, fully-built pages -- both real forms,
 * both linking to each other, neither a stub. `publishedPages` here matches
 * `sites/tovu-com/themes/static/basic/theme.json`'s own real, live value exactly (`["about", "blog",
 * "pricing", "signin"]`, `signup` never listed) -- not a synthetic shape invented for this test.
 *
 * Regression source: `nav.html`'s `.nav-actions` "Get started" CTA (the theme's primary marketing
 * call-to-action) has always linked to `signup.html`, but nothing ever added `signup` to
 * `publishedPages`, so the site's own top CTA 404s. `theme.json` is gitignored per-site runtime data
 * (`sites/*` in `.gitignore`, ADR "sites/ holds every SITE's own runtime data"), never committed --
 * so the real fix (adding `signup` to that file) cannot be pinned by a test that reads it from disk;
 * this fixture reproduces its exact `publishedPages` value instead, the same way
 * `staticThemeWithTemplateShells` above does for its own scenario.
 */
function staticThemeWithUnpublishedSignup(): DiscoveredTheme {
  return {
    manifest: {
      id: "basic",
      name: "Basic",
      version: "0.1.0",
      tier: "static",
      engine: 1,
      publishedPages: ["about", "blog", "pricing", "signin", "signup"],
    },
    dir: "/nonexistent/basic-auth-pair-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      about: "<html><body><main>About</main></body></html>",
      signin: "<html><body><main>Welcome back</main></body></html>",
      signup: "<html><body><main>Create your account</main></body></html>",
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET /signup: regression for the 2026-08-31 404 -- the primary nav CTA target must be reachable, matching its already-published signin sibling", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [staticThemeWithUnpublishedSignup()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  // Control: signin must already be reachable -- proves a failure below is attributable to signup
  // specifically, not to the fixture or route being broken in some other way.
  const signinRes = await fetch(`${baseUrl}/signin`);
  assert.equal(signinRes.status, 200, "control: signin must already be reachable");

  const signupRes = await fetch(`${baseUrl}/signup`);
  assert.equal(
    signupRes.status,
    200,
    "signup.html is a real, finished page (same shape as signin.html) and the site's own nav CTA links to it -- publishedPages must carry it, not silently 404 the primary call-to-action"
  );
  assert.ok(
    (await signupRes.text()).includes("Create your account"),
    "must render its own real content, not a fallback"
  );
});

test("the shipped tovu-theme nav CTA reaches its real page after publication and stays unpublished by default", async (t) => {
  const theme = loadTheme({ themeDir: path.resolve("content/themes/static/tovu-theme"), id: "tovu-theme", source: "built-in" });
  assert.equal(theme.status, "valid", JSON.stringify(theme.errors));
  assert.deepEqual(theme.manifest.publishedPages, [], "shipped generic pages require an operator's publication decision");
  assert.ok(theme.pages.download, "the shipped CTA must have a real authored destination");
  const unpublished = await startServer({ themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  t.after(() => closeServer(unpublished.server));
  const home = await fetch(unpublished.baseUrl);
  assert.equal(home.status, 200);
  const nav = /<div\b[^>]*\bclass=["']nav-actions["'][^>]*>[\s\S]*?<\/div>/i.exec(await home.text());
  assert.ok(nav, "the real home page must render its navigation actions");
  const cta = /<a\b(?=[^>]*\bclass=["'][^"']*\bbtn-solid\b)[^>]*\bhref=["']([^"']+)["']/i.exec(nav[0]);
  assert.ok(cta, "the rendered primary nav CTA must carry its destination");
  const target = new URL(cta[1]!, unpublished.baseUrl);
  assert.equal(target.origin, unpublished.baseUrl);
  assert.match(target.pathname, /^\/download(?:\.html)?$/);
  assert.equal((await fetch(target)).status, 404, "generic download is off until explicitly published");

  const publishedTheme: DiscoveredTheme = { ...theme, manifest: { ...theme.manifest, publishedPages: ["download"] } };
  const published = await startServer({ themes: [publishedTheme], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  t.after(() => closeServer(published.server));
  const response = await fetch(new URL(target.pathname, published.baseUrl));
  assert.equal(response.status, 200, "publishing the shipped CTA destination must make that same URL reachable");
  const html = await response.text();
  assert.match(html, /Get the Basic CLI/, "the response must render the authored download page");
  assert.match(html, /class="platform-row"/, "the response must include the authored platform download links");
});

// ---------------------------------------------------------------------------
// Content-owned homepage (SPEC-0XX) — GET / resolves a published Page claiming the reserved "/"
// slug (post.ts's ROOT_SLUG) instead of always falling back to the active theme's own index.html.
// ---------------------------------------------------------------------------

function rootHomePage(workspaceId: string, overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "root-home-page-test",
    workspaceId,
    title: "Home",
    slug: "/",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "UNIQUE_HOMEPAGE_MARKER_9f3a1c2b" }] }] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "page",
    updatedAt: "2026-09-03T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as unknown as PostRecord;
}

test("GET /: a published Page claiming slug '/' with an explicit template renders through the theme's page template, not the theme's own index.html", async (t) => {
  const base = createRouteDeps();
  const page = rootHomePage(base.workspaceId, { templateChoice: "page-shell.html" } as Partial<PostRecord>);
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [page] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("UNIQUE_HOMEPAGE_MARKER_9f3a1c2b"), "the claiming page's own authored content must render");
  assert.ok(html.includes("<title>Home</title>"), "page-shell.html's {{title}} placeholder must be filled with the page's real title");
  assert.ok(!html.includes("shipped in minutes"), "the theme's own index.html hero copy must NOT render -- the page won, not the theme default");
  assert.ok(!html.includes('href="//"'), "no href may ever resolve to the doubled-up '//' a naive `/${slug}` template would produce for this slug");
});

test("GET /: no page claims slug '/' -- falls back to the active theme's own index.html unchanged", async (t) => {
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(
    html.includes('class="wrap post-detail landing-content"'),
    "with no page claiming '/', the theme's own real index.html landing shell must still render, unchanged"
  );
});

test("GET /: a Page claiming '/' with no explicit template still renders its own content (generic fallback), never the theme's index.html", async (t) => {
  const base = createRouteDeps();
  const page = rootHomePage(base.workspaceId);
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [page] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("UNIQUE_HOMEPAGE_MARKER_9f3a1c2b"), "the claiming page's own authored content must render even with no explicit templateChoice");
  assert.ok(!html.includes('class="wrap post-detail landing-content"'), "the theme's own index.html landing shell must NOT render");
});

// ---------------------------------------------------------------------------
// The outer catch's FAULT arm — an unexpected error inside a site render must still produce the
// branded 500 for the visitor, but must never leave the process with no record of what failed.
//
// This is the same defect class this file's own header already describes ("a blind catch-all ...
// turned it into a bare 500, indistinguishable from a genuine server fault"): that earlier fix
// routed ONE known error (a missing presentation-settings row) around the catch, but left the
// catch itself blind, so the NEXT cause of a `<h1>Site error</h1>` was just as undiagnosable.
// `products.ts`'s own file header records what that costs in practice — a public route 500ing on a
// missing row for weeks while the sibling route absorbed it, with nothing in any log to say so.
//
// Asserting on the report rather than on the response body is deliberate: the visitor-facing body
// must stay exactly the opaque `<h1>Site error</h1>` it is today (leaking an internal error message
// or a stack to an anonymous visitor would be a real regression), so the only observable that can
// distinguish "handled" from "swallowed" is the operator-facing one.
// ---------------------------------------------------------------------------

/** A `PostRepoPort` whose `list` fails — a content-database read failure reaching a site route's
 *  outer catch from inside the request, which is the fault arm's real-world shape. */
function postRepoFailingList(error: Error): InMemoryPostRepo {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });
  repo.list = () => Promise.reject(error);
  return repo;
}

test("GET / records the original fault and returns its reference", async (t) => {
  const incidents = createRouteIncidentReporter();
  const record = t.mock.fn(incidents.reporter.record.bind(incidents.reporter));
  const fault = new Error("SENTINEL_HOME_FAULT content.db is unreadable");
  const { server, baseUrl } = await startServer({ postRepo: postRepoFailingList(fault) }, {
    errorReporter: { ...incidents.reporter, record },
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 500);
  const html = await res.text();
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.home.render", diagnostics: [/SENTINEL_HOME_FAULT/] });
  assert.equal(record.mock.calls.length, 1);
  assert.equal(record.mock.calls[0]?.arguments[0].error, fault);
  assertVisitorFailureHtml({ html, errorId: errorId! });
  assert.doesNotMatch(html, /SENTINEL_HOME_FAULT/);
});

test("GET /:slug records the original fault and the route template and returns its reference", async (t) => {
  const incidents = createRouteIncidentReporter();
  const record = t.mock.fn(incidents.reporter.record.bind(incidents.reporter));
  const fault = new Error("SENTINEL_SLUG_FAULT content.db is unreadable");
  const { server, baseUrl } = await startServer({ postRepo: postRepoFailingList(fault) }, {
    errorReporter: { ...incidents.reporter, record },
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/pricing-canary`);
  assert.equal(res.status, 500);
  const html = await res.text();
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.slug.render", diagnostics: [/SENTINEL_SLUG_FAULT/] });
  assert.equal(record.mock.calls.length, 1);
  const [input, options] = record.mock.calls[0]!.arguments;
  assert.equal(input.error, fault);
  assert.equal(options?.attributes?.route, "/:slug");
  assert.doesNotMatch(JSON.stringify({ attributes: options?.attributes, entries: incidents.entries }), /pricing-canary/);
  assertVisitorFailureHtml({ html, errorId: errorId! });
  assert.doesNotMatch(html, /SENTINEL_SLUG_FAULT/);
});

test("GET /:slug: a PostNotFoundError is ordinary 404 control flow and must NOT be reported as a fault", async (t) => {
  const incidents = createRouteIncidentReporter();
  const { server, baseUrl } = await startServer({ postRepo: new InMemoryPostRepo({}, { initialRows: [] }) }, {
    errorReporter: incidents.reporter,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/no-such-page-here`);
  assert.equal(res.status, 404, "an unseeded slug is a 404, produced by the catch's PostNotFoundError arm");
  assert.deepEqual(incidents.entries, [], "a 404 must leave no fault report behind");
  assert.deepEqual(incidents.reports, []);
});


test("a published empty theme page falls through before head or assistant injection", async () => {
  const deps = { ...createRouteDeps(), postRepo: new InMemoryPostRepo({}, { initialRows: [] }) };
  assert.deepEqual(await resolveMarketingPageOrOverride({
    deps, theme: staticThemeWithEmptyPage(), slug: "empty-page", staticMenus: undefined, siteAssistantEnabled: true,
  }), { kind: "fallthrough" });
});


test("GET /:slug: a failure during the not-found recovery completes a safe 500 with its reference", async (t) => {
  const app = createApp({ ...createRouteDeps(), themes: [staticThemeWithThemed404()], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  const fault = new Error("redirect lookup failed during not-found recovery");
  const dispose = registerResolvePhase({ phase: "post_content", resolver: async () => { throw fault; } });
  t.after(dispose);
  const incidents = createRouteIncidentReporter();
  const record = t.mock.fn(incidents.reporter.record.bind(incidents.reporter));
  let status = 200;
  let body: string | undefined;
  const res = {
    locals: { failureReporter: { record } },
    headersSent: false,
    getHeader() { return undefined; },
    status(code: number) { status = code; return res; },
    type() { return res; },
    set() { return res; },
    send(html: string) { body = html; return res; },
  };
  await extractSlugHandler(app)({
    method: "GET", route: { path: "/:slug" },
    params: { slug: "missing" }, path: "/missing", query: {}, headers: {},
    hostname: "localhost", header: () => undefined, get: () => undefined,
  }, res, () => assert.fail("missing page must be handled"));
  assert.equal(status, 500);
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.slug.render", diagnostics: [/redirect lookup failed/] });
  assert.equal(record.mock.calls.length, 1);
  assert.equal(record.mock.calls[0]?.arguments[0].error, fault);
  assert.ok(body);
  assertVisitorFailureHtml({ html: body, errorId: errorId! });
});


test("GET /:slug: the canonical fallback still identifies the post when its entryRef misses", async () => {
  const deps = createRouteDeps();
  const post = rootHomePage(deps.workspaceId, { slug: "broken-canonical", templateChoice: "page-shell.html" });
  const app = createApp({ ...deps, postRepo: new UnresolvableCanonicalPostRepo({}, { initialRows: [post] }), pageHeadContributors: [canonicalContextProbe()] });
  let status = 200;
  let body = "";
  const res = {
    status(code: number) { status = code; return res; },
    type() { return res; }, set() { return res; },
    send(html: string) { body = html; return res; },
  };
  await extractSlugHandler(app)({
    params: { slug: "broken-canonical" }, path: "/broken-canonical", query: {}, headers: {},
    hostname: "localhost", header: () => undefined, get: () => undefined,
  }, res, () => assert.fail("the page must render"));
  assert.equal(status, 200);
  assert.match(body, /<link rel="canonical" href="http:\/\/localhost:3000\/broken-canonical"\/>/);
  assert.match(body, /<meta property="og:url" content="http:\/\/localhost:3000\/broken-canonical"\/>/);
});


/** The deliberately missing id also makes SEO's own independent getEntryMeta lookup throw.
 * Observe buildExtraHead's context via the supported contributor seam, rather than confusing
 * that separate missing-entry policy with the route's canonical fallback. */
function canonicalContextProbe(): PageHeadHook {
  return {
    priority: 200,
    async handle(ctx) {
      return [
        { kind: "link", rel: "canonical", href: ctx.canonicalUrl, priority: 120 },
        { kind: "og", property: "og:url", content: ctx.canonicalUrl, priority: 142 },
      ];
    },
  };
}


test("a marketing page keeps its own canonical through the host head contributor binding", async (t) => {
  const theme = staticThemeWithThemed404();
  const marketingTheme: DiscoveredTheme = { ...theme, manifest: { ...theme.manifest, publishedPages: ["about"] }, pages: { ...theme.pages, about: "<html><head><title>About</title></head><body>About us</body></html>" } };
  const { server, baseUrl } = await startServer({
    themes: [marketingTheme],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    pageHeadContributors: [canonicalContextProbe()],
  });
  t.after(() => closeServer(server));
  const response = await fetch(`${baseUrl}/about`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(`<link rel="canonical" href="${baseUrl}/about"/>`));
  assert.ok(html.includes(`<meta property="og:url" content="${baseUrl}/about"/>`));
  assert.ok(!html.includes(`<link rel="canonical" href="${baseUrl}/"/>`));
});
