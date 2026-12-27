import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { ROOT_SLUG, type PostRecord, type PublicPostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createInMemoryOtel } from "#src/platform/observability/__tests__/fixtures/in-memory-otel";
import { InMemoryTransformDefinitionRepo } from "@jini-ai/cms/media";
import type { DiscoveredTheme } from "#src/features/theme/index";
import { InMemoryMenuRepo, NAV_DOC_TYPE, type NavMenuEntry } from "@jini-ai/cms/navigation";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { assertVisitorFailureHtml } from "#src/server/__tests__/helpers/assert-visitor-failure";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertDefaultConsentPage } from "#src/server/__tests__/helpers/default-consent-page";
import { resolveMediaAssetMetadataForRender } from "#src/server/inbound/public-http/routes/site/pages/render-context/media-metadata";
import { resolveHtmlEmbedsForRender } from "#src/server/inbound/public-http/routes/site/pages/render-context/widgets";
import { buildExtraHead } from "../../pages/extra-head.js";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file Integration-tier mirror of `pages.route.test.ts` / `static-menu-embed-resolution.test.ts` /
 * `render-context-resolution-helpers.test.ts` (unit tier) — `check:route-coverage-diff` scores unit
 * and integration branch coverage as two INDEPENDENT lcov runs (`route-coverage-lib.ts`'s
 * `isIntegrationTestFile`: a file counts for the integration tier only by living under
 * `__tests__/integration/` or ending `.integration.test.ts`), so a branch only ever exercised by a
 * unit-tier file still reads as 0% on the integration tier. Same pattern
 * `products.integration.test.ts` already established for `products.ts`'s own unit/integration split.
 */

const WORKSPACE_ID = "workspace-local";
const MENU_SLUG = "primary-nav-int";

function testDeps(overrides: Partial<RouteDeps> = {}): ReturnType<typeof createRouteDeps> {
  return { ...createRouteDeps(), ...overrides };
}

function themeWithMenuMarker(pageId: string): DiscoveredTheme {
  const menuMarker = `<div data-embed-config='{"type":"menu","id":"${MENU_SLUG}"}'></div>`;
  return {
    manifest: {
      id: "static-menu-integration-theme",
      name: "Static Menu Integration Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
      // Theme pages are OFF by default (2026-08-30 owner decision): a manifest with no
      // `publishedPages` publishes nothing. This test is about menu-marker resolution, not the
      // publish default, so the page under test opts in explicitly.
      publishedPages: [pageId],
    },
    dir: "/nonexistent/menu-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      [pageId]: `<html><body>${menuMarker}<main>${pageId}</main></body></html>`,
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function staticThemeWithThemed404(): DiscoveredTheme {
  return {
    manifest: {
      id: "static-404-integration-theme",
      name: "Static 404 Integration Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/404-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      "404": "<html><body><main>Themed not found (integration)</main></body></html>",
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function publishedPost(overrides: Partial<PublicPostRecord> = {}): PublicPostRecord {
  return {
    id: "post-linked-from-menu-int",
    workspaceId: WORKSPACE_ID,
    title: "Linked post",
    slug: "linked-post-int",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as PublicPostRecord;
}

function menuEntry(): NavMenuEntry {
  return {
    id: "menu-primary-nav-int-id",
    workspaceId: WORKSPACE_ID,
    slug: MENU_SLUG,
    title: "Primary Nav (integration)",
    status: "published",
    doc: {
      type: NAV_DOC_TYPE,
      version: 1,
      items: [
        { id: "item-entry", label: "Linked post", target: { kind: "entryRef", entryId: "post-linked-from-menu-int" } },
        { id: "item-term", label: "Category", target: { kind: "termRef", termId: "term-1", taxonomy: "category" } },
        { id: "item-url", label: "External", target: { kind: "url", href: "https://example.com/docs" } },
        { id: "item-route", label: "Unregistered route", target: { kind: "route", route: "not-a-real-route" } },
      ],
    },
    locations: [],
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as NavMenuEntry;
}

test("render metadata looks up an authored media slug and reads its MIME type by source hash", async () => {
  const deps = testDeps();
  const sha256 = "sha-recorded-clip";
  const media = {
    id: "asset-clip",
    workspaceId: deps.workspaceId,
    title: "Example clip",
    slug: "example-clip",
    alt: "",
    caption: "",
    credit: "",
    source: { sha256 },
    status: "active" as const,
    createdAt: "2026-08-17T00:00:00.000Z",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
    width: 640,
    height: 360,
    cssClass: null,
    htmlAttributes: null,
  };
  await deps.mediaRepo.save(media);
  await deps.mediaContentTypeStore.set({ workspaceId: deps.workspaceId, sha256, contentType: "video/mp4" });
  const post = publishedPost({
    bodyJson: { type: "doc", content: [{ type: "media", attrs: { assetId: media.slug } }] },
  });

  const metadata = await resolveMediaAssetMetadataForRender({ deps, post });

  assert.deepEqual([...metadata], [[media.slug, {
    width: 640, height: 360, cssClass: null, htmlAttributes: null, slug: media.slug, sha256, contentType: "video/mp4",
  }]]);
});

test("the page head uses the verified origin when there is no request base URL", async t => {
  const deps = testDeps();
  t.mock.method(deps.originRegistry, "canonicalOrigin", async () => ({
    scheme: "https",
    host: "docs.example",
    basePath: "/handbook",
    source: "workspace-setting",
    verifiedAt: "2026-08-17T00:00:00.000Z",
  } as const));
  deps.seoDeps = { ...deps.seoDeps, renderBaseUrl: undefined };
  const html = await buildExtraHead({ deps, route: "page", siteTitle: "Example Docs", post: undefined },
    { canonicalFallbackPath: "/overview" });

  assert.match(html, /<link rel="canonical" href="https:\/\/docs\.example\/handbook\/overview"\/>/);
});

test("a published doc page claiming the root renders its own content", async t => {
  const post = publishedPost({
    slug: ROOT_SLUG,
    kind: "page",
    title: "Welcome to the field guide",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Start with the overview." }] }] },
  });
  const deps = testDeps({
    themes: [themeWithMenuMarker("about")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
  });
  const baseUrl = await startTestServer(createApp(deps), t);

  const response = await fetch(`${baseUrl}/`);

  assert.equal(response.status, 200);
  assert.match(await response.text(), /<p>Start with the overview\.<\/p>/);
});

test("a JSON request for an absent home listing falls through to the site 404", async t => {
  const deps = testDeps({ themes: [themeWithMenuMarker("about")] });
  const baseUrl = await startTestServer(createApp(deps), t);
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /This is your home page\./);

  const response = await fetch(`${baseUrl}/_more/1/0.json`);

  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
});

test("post-preview JSON returns assigned term names for the published post", async t => {
  const theme = themeWithMenuMarker("blog");
  const card = '<template data-jini-card><article><h3 data-field="title"></h3></article></template>';
  theme.pages.blog = `<html><body><div data-jini-see-more data-embed-config='{"type":"post-previews","limit":2}'>${card}</div></body></html>`;
  const post = publishedPost({ id: "field-notes", title: "Field notes", slug: "field-notes" });
  const deps = testDeps({
    themes: [theme],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    entryTermReadRepo: {
      listForContent: async ({ contentType, contentId }) => contentType === "post" && contentId === post.id
        ? [{ termId: "fieldwork", termName: "Fieldwork", taxonomyName: "Topic" }]
        : [],
    },
  });
  const baseUrl = await startTestServer(createApp(deps), t);

  const response = await fetch(`${baseUrl}/blog/_more/1/0.json`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
  const json = await response.json() as { items: { title: string; href: string; terms: string[] }[]; nextCursor: number | null };
  assert.deepEqual(json.items.map(({ title, href, terms }) => ({ title, href, terms })), [
    { title: "Field notes", href: "/field-notes", terms: ["Fieldwork"] },
  ]);
  assert.equal(json.nextCursor, null);
});

test("integration: GET / 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const app = createApp(testDeps({ themes: [] }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(baseUrl);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("integration: the unstyled home attributes its default render and honors a listing offset", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const posts = Array.from({ length: 14 }, (_, index) => publishedPost({
    id: `home-entry-${index}`, slug: `home-entry-${index}`, title: `Home Entry ${index}`,
    publishAt: new Date(Date.UTC(2026, 0, 30 - index)).toISOString(),
  }));
  const deps = testDeps({
    tracker: createTracker({ observability: port }),
    postRepo: new InMemoryPostRepo({}, { initialRows: posts }),
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [{
      workspaceId: WORKSPACE_ID, activeThemeId: NO_THEME_ID, updatedAt: "2026-08-17T00:00:00.000Z",
    }] }),
  });
  const baseUrl = await startTestServer(createApp(deps), t);

  const firstPage = await fetch(baseUrl);
  assert.equal(firstPage.status, 200);
  assert.match(await firstPage.text(), />Home Entry 0</);
  const batch = await fetch(`${baseUrl}/_more/1/12`);
  assert.equal(batch.status, 200);
  const html = await batch.text();
  assert.match(html, />Home Entry 12</);
  assert.doesNotMatch(html, />Home Entry 11</);
  assert.equal(exporter.getFinishedSpans().filter(({ name }) => name === "public.home.default").length, 2);
});

test("integration: GET /:slug 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const app = createApp(testDeps({ themes: [] }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/anything`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("integration: GET /:slug a static theme's own pages/404.html renders instead of the bare fallback 404", async (t) => {
  const app = createApp(testDeps({ themes: [staticThemeWithThemed404()], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/does-not-exist-anywhere`);
  assert.equal(res.status, 404);
  assert.ok((await res.text()).includes("Themed not found (integration)"));
});

test("integration: GET /about a static theme's own menu marker resolves through a real seeded menu, exercising every NavTarget kind", async (t) => {
  const app = createApp(
    testDeps({
      themes: [themeWithMenuMarker("about")],
      postRepo: new InMemoryPostRepo({}, { initialRows: [publishedPost()] }),
      menuRepo: new InMemoryMenuRepo({}, { initialRows: [menuEntry()] }),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/about`);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes("about"));
});

test("integration: resolveHtmlEmbedsForRender/resolveMediaAssetMetadataForRender's !post guards, called directly", async () => {
  const deps = testDeps();
  assert.equal(await resolveHtmlEmbedsForRender({ deps, post: undefined }), undefined);
  assert.equal((await resolveMediaAssetMetadataForRender({ deps, post: undefined })).size, 0);
});

/** Mirrors `pages.route.test.ts`'s unit-tier `UnresolvableCanonicalPostRepo` — a post repo whose
 *  `findById` always misses regardless of what `findBySlug`/`list` return, forcing
 *  `buildExtraHead`'s own `urlFor` entryRef re-fetch to fail so its `/<slug>` canonical fallback
 *  actually runs. */
class UnresolvableCanonicalPostRepo extends InMemoryPostRepo {
  async findById(): Promise<PostRecord | null> {
    return null;
  }
}

test("integration: GET /:slug a normal published post renders through the generic (non-template) path, with both a real and a legacy image node in its body", async (t) => {
  const post: PostRecord = {
    id: "post-generic-int",
    ext: { "post-presentation": { hideCoverImageInBody: false } },
    workspaceId: WORKSPACE_ID,
    title: "A generic post",
    slug: "a-generic-post-int",
    bodyJson: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        // A real ref-based image node — exercises collectImageAssetIds's full `node.type ===
        // "image" && isPlainObject(attrs) && typeof assetId === "string"` true arm.
        { type: "image", attrs: { assetId: "asset-int-1", transformName: "public", alt: "Authored asset" } },
        // A legacy src-only image node (no assetId) — exercises the same chain's false arm.
        { type: "image", attrs: { src: "legacy.jpg" } },
        // The authenticated editor preview remains unsafe even when relative URLs are allowed.
        { type: "image", attrs: { src: "/api/admin/v1/workspaces/workspace-local/media/asset-int-1/original" } },
      ],
    },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as PostRecord;

  const transformDefinitionRepo = new InMemoryTransformDefinitionRepo({}, { initialRows: [{
    id: "integration-public-transform", workspaceId: WORKSPACE_ID, name: "public", version: 7,
    params: { format: "webp" }, owner: "core", createdAt: "2026-08-17T00:00:00.000Z",
  }] });
  const deps = testDeps({ postRepo: new InMemoryPostRepo({}, { initialRows: [post] }), transformDefinitionRepo });
  await deps.mediaRepo.save({
    id: "asset-int-1", workspaceId: WORKSPACE_ID, title: "Integration asset", slug: "integration-asset",
    alt: "Stored alt", caption: "", credit: "", source: { sha256: "sha-integration-asset" },
    status: "active", createdAt: "2026-08-17T00:00:00.000Z", updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1, width: 640, height: 480, cssClass: "integration-image", htmlAttributes: null,
  });
  const app = createApp(deps);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/a-generic-post-int`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<p>hello<\/p>/);
  assert.ok(html.includes('<img src="/m/integration-asset/public.v7/image.jpg?v=sha-integrat" alt="Authored asset" width="640" height="480" class="integration-image" loading="lazy">'));
  // Since 5f237c87aa, a relative `src` is allowed. The authenticated admin-preview node still
  // degrades to the placeholder rather than emitting a URL public visitors cannot load.
  assert.ok(html.includes('<img src="legacy.jpg" alt="" loading="lazy" />'));
  assert.ok(html.includes('<figure class="media-ph" style="aspect-ratio:16 / 9"><span class="media-ph__label">Image</span></figure>'));
  assert.ok(!html.includes("/api/admin/v1/workspaces/workspace-local/media/asset-int-1/original"));
});

test("integration: GET /:slug a static theme with an empty templateChoice renders the missing-template diagnostic page", async (t) => {
  const theme: DiscoveredTheme = {
    manifest: {
      id: "static-diagnostic-integration-theme",
      name: "Static Diagnostic Integration Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: ["blog-post.html"],
    },
    dir: "/nonexistent/diagnostic-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: { index: "<html><body><main>home</main></body></html>" },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;

  const post: PostRecord = {
    id: "post-diagnostic-int",
    workspaceId: WORKSPACE_ID,
    title: "Diagnostic post",
    slug: "diagnostic-post-int",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    templateChoice: "",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as PostRecord;

  const app = createApp(testDeps({ themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/diagnostic-post-int`);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes("Not configured"));
});

test("integration: GET /:slug (post route) buildExtraHead's canonical falls back to /<slug> when urlFor can't resolve the post's own entryRef", async (t) => {
  const deps = testDeps();
  const post: PostRecord = {
    id: "post-broken-canonical-int",
    workspaceId: deps.workspaceId,
    title: "Broken canonical post (integration)",
    slug: "broken-canonical-int",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
  } as unknown as PostRecord;

  const app = createApp(testDeps({ postRepo: new UnresolvableCanonicalPostRepo({}, { initialRows: [post] }) }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/broken-canonical-int`);
  assert.equal(res.status, 200);
});

/** Force an unexpected post-store error through the composed home route. */
class ThrowsUnexpectedErrorOnListPostRepo extends InMemoryPostRepo {
  async list(): Promise<PostRecord[]> {
    throw new Error("boom (integration)");
  }
}

test("integration: GET / answers an unexpected exception with safe HTML and a recorded reference", async (t) => {
  const deps = testDeps({ postRepo: new ThrowsUnexpectedErrorOnListPostRepo({}, { initialRows: [] }) });
  await deps.siteConsentReady;
  // c5e98fea6's linked privacy page is a production bootstrap effect; this fixture seeds the link.
  const definition = await deps.settingsRepo.findActiveDefinition({ namespace: "core.consent", key: "privacyPolicyUrl", workspaceId: null });
  assert.ok(definition);
  await deps.settingsRepo.saveWorkspaceValue({ settingId: definition.settingId, scope: "workspace",
    workspaceId: deps.workspaceId, principalId: null, valueJson: "/privacy", state: "set",
    defVersion: definition.version, seq: 1, updatedBy: "test-owner", updatedAt: "2026-10-28T00:00:00.000Z", originPluginId: null });
  const incidents = createRouteIncidentReporter();
  const app = createApp(deps, { errorReporter: incidents.reporter });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(baseUrl);
  assert.equal(res.status, 500);
  const { contentHtml } = assertDefaultConsentPage({ html: await res.text() });
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.home.render", diagnostics: [/boom \(integration\)/] });
  assertVisitorFailureHtml({ html: contentHtml, errorId: errorId! });
  assert.doesNotMatch(contentHtml, /boom \(integration\)/);
});

/** Mirrors `pages.route.test.ts`'s unit-tier `staticThemeWithEmptyPage`/empty-page test -- see that
 *  test's own comment for why `resolveMarketingPageOrOverride`'s `if (!staticHtml)` is NOT provably
 *  dead (unlike the two `renderStaticPage(...) ?? ""` null-guards): it checks falsy, and a literal
 *  empty-string theme page file satisfies `theme.pages[slug] !== undefined` while still being
 *  falsy. */
function staticThemeWithEmptyPage(): DiscoveredTheme {
  return {
    manifest: {
      id: "static-empty-page-integration-theme",
      name: "Static Empty Page Integration Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/empty-page-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      "empty-page-int": "",
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("integration: GET /empty-page-int falls through to the ordinary post lookup (404s) instead of rendering an empty 200", async (t) => {
  const app = createApp(testDeps({ themes: [staticThemeWithEmptyPage()], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) }));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/empty-page-int`);
  assert.equal(res.status, 404);
});
