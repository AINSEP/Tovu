import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { get } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_COOKIE } from "@jini-ai/cookie-consent";

import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { DiscoveredTheme } from "#src/features/theme/index";
import type { AssignedTermView, EntryTermReadPort } from "@jini-ai/cms/taxonomy";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { assertDefaultConsentPage } from "#src/server/__tests__/helpers/default-consent-page";
import { createCommentsProviderRegistry } from "@jini-ai/capability-providers/comments";
import { consentFixture } from "#src/features/consent/__tests__/fixture";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file Regression coverage for the taxonomy render-surface gap fix (2026-09-02): categories/tags
 * had a complete WRITE path (`assign-terms.ts` -> `entry_terms`) and no READ path — a term assigned
 * to a page/post rendered nowhere on the public site. Mirrors `pages-branch-coverage.integration
 * .test.ts`'s own `testDeps`/fixture-builder pattern (real HTTP round trip via `startTestServer`,
 * asserting the actual response body — not an internal render variable).
 *
 * The first two tests below cover the `static`-tier "no explicit templateChoice" page-shell-fallback
 * branch (`resolveStaticTierPageShellFallback` -> `renderViaTemplate`) — the SAME branch the live
 * proof page (`/testing-page`, an `html`-format Page with no `templateChoice`) renders through.
 *
 * 2026-09-03 follow-up — the `declarative`/`templated`/`handlebars` tiers' own render paths
 * (`render.ts`'s `renderPostBody`, shared by `buildTemplateRenderData`'s `post.content`, the
 * declarative `"content"` slot, and the tierless `entryContent` fallback) were a disclosed gap this
 * fix did not originally close; the three tests after the "no terms assigned" one below close it,
 * one per tier, each rendering through `renderGenericPostPage` (never `renderViaTemplate` — none of
 * these three tiers can ever satisfy `isEligibleForTemplateBranch`'s `tier === "static"` gate).
 */

// This suite verifies template semantics, while worker-sandbox tests pin termination budgets.
// Loaded CI can spend more than 5s starting a TS worker; keep the production default bounded.
const priorRenderTimeout = process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
before(() => { process.env.TOVU_THEME_RENDER_TIMEOUT_MS = "60000"; });
after(() => {
  if (priorRenderTimeout === undefined) delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
  else process.env.TOVU_THEME_RENDER_TIMEOUT_MS = priorRenderTimeout;
});
const WORKSPACE_ID = "workspace-local";

function testDeps(overrides: Partial<RouteDeps> = {}): ReturnType<typeof createRouteDeps> {
  return { ...createRouteDeps(), ...overrides };
}

/** A minimal static-tier theme shipping only `page-shell.html` — the same canonical, content-slot-
 *  bearing document `resolveStaticTierPageShellFallback` looks up by convention (no `templates`
 *  array entry needed; that gate is bypassed on this fallback branch, see this function's own doc). */
function pageShellTheme(pageShell = `<html><body><article><div data-embed-config='{"type":"content"}'></div></article></body></html>`): DiscoveredTheme {
  return {
    manifest: {
      id: "page-shell-terms-integration-theme",
      name: "Page Shell Terms Integration Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/page-shell-terms-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      "page-shell": pageShell,
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function htmlPageWithNoTemplateChoice(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "page-with-terms-int",
    workspaceId: WORKSPACE_ID,
    title: "Page With Terms",
    slug: "page-with-terms-int",
    bodyJson: null,
    bodyFormat: "html",
    bodyHtml: "<p>Hello from a taxonomy-tagged page.</p>",
    status: "published",
    kind: "page",
    templateChoice: undefined,
    updatedAt: "2026-09-02T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as unknown as PostRecord;
}

/** Returns the fixed two-row assignment (`QA` Category, `e2e` Tag) for exactly
 *  `(expectedContentType, expectedContentId)`, and nothing for any other pair — mirrors the real
 *  `entry_terms` rows already live on `/testing-page` in the dev DB (`content_type='page'`), the proof
 *  case this fix targets. `expectedContentType` defaults to `"page"` (every pre-existing caller of
 *  this helper renders a Page) — the declarative/templated/handlebars-tier tests below pass
 *  `"post"` explicitly, since they render a `kind: "post"` row and Pages/Posts are different things
 *  in this codebase (same `content_type` column, different `PostRecord.kind` values). */
function stubEntryTermReadRepo(expectedContentId: string, expectedContentType: "page" | "post" = "page"): EntryTermReadPort {
  const rows: readonly AssignedTermView[] = [
    { termId: "term-qa", termName: "QA", taxonomyName: "Category" },
    { termId: "term-e2e", termName: "e2e", taxonomyName: "Tag" },
  ];
  return {
    async listForContent(params) {
      return params.contentType === expectedContentType && params.contentId === expectedContentId ? rows : [];
    },
  };
}

test("integration: GET /:slug renders a Page's assigned category/tag terms as plain labels (no term-archive route exists)", async (t) => {
  const post = htmlPageWithNoTemplateChoice();
  const app = createApp(
    testDeps({
      themes: [pageShellTheme()],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
      entryTermReadRepo: stubEntryTermReadRepo(post.id),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/page-with-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes(">QA<"), "expected the assigned Category term 'QA' to render in the page HTML");
  assert.ok(html.includes(">e2e<"), "expected the assigned Tag term 'e2e' to render in the page HTML");
  // Plain labels only — never a link, since no term-archive route exists anywhere in this codebase
  // (`@jini-ai/cms/routing`'s `TermRefTarget` doc: `urlFor` resolves every `termRef` to `null`).
  assert.ok(!/<a[^>]*>QA<\/a>/.test(html), "a term must render as a plain label, not a link, until an archive route exists");
});

// Owner report (2026-10-11, plannie): "for some of the blogs you put the tags under the footer". The
// terms block was appended to the WHOLE resolved template, so it landed after `</html>`, below the
// footer. It now sits right after the entry's own content element, inside the article.
test("integration: GET /:slug places the terms block right after the entry's content, inside the article and before the footer", async (t) => {
  const post = htmlPageWithNoTemplateChoice();
  const app = createApp(
    testDeps({
      themes: [pageShellTheme(`<html><body><main><article><div data-embed-config='{"type":"content"}'></div></article></main><footer>Site footer</footer></body></html>`)],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
      entryTermReadRepo: stubEntryTermReadRepo(post.id),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/page-with-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();

  const { contentHtml } = assertDefaultConsentPage({ html });
  assert.ok(
    contentHtml.includes(`<article><div><p>Hello from a taxonomy-tagged page.</p></div><div class="entry-terms"><span class="entry-terms__group"><span class="entry-terms__taxonomy">Category:</span> <span class="entry-terms__term">QA</span></span> <span class="entry-terms__group"><span class="entry-terms__taxonomy">Tag:</span> <span class="entry-terms__term">e2e</span></span></div></article></main><footer>Site footer</footer>`),
    html
  );
  assert.equal(html.split('class="entry-terms"').length - 1, 1, "exactly one terms block");
});

test("integration: GET /:slug renders no terms block when nothing is assigned (byte-identical to before this feature)", async (t) => {
  const post = htmlPageWithNoTemplateChoice({ id: "page-without-terms-int", slug: "page-without-terms-int" });
  const tagged = htmlPageWithNoTemplateChoice({ id: "positive-control-terms", slug: "positive-control-terms" });
  const app = createApp(
    testDeps({
      themes: [pageShellTheme()],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post, tagged] }),
      entryTermReadRepo: stubEntryTermReadRepo(tagged.id),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/page-without-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const control = await fetch(`${baseUrl}/positive-control-terms`);
  assert.equal(control.status, 200);
  const positiveHtml = await control.text();
  assert.match(positiveHtml, />QA</);
  assert.match(positiveHtml, />e2e</);
  assert.match(positiveHtml, /class="entry-terms"/);
  assert.ok(!html.includes("entry-terms"), "no assigned terms should mean no entry-terms block at all");
  assert.doesNotMatch(html, />QA<|>e2e<|class="entry-terms"/);
});

/** A `doc`-format Post, rendered through `renderGenericPostPage` (never `renderViaTemplate`) by every
 *  non-`static` tier theme — none of them can ever satisfy `isEligibleForTemplateBranch`'s
 *  `tier === "static"` gate, regardless of `templateChoice`. */
function docFormatPostWithTerms(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "post-with-terms-int",
    workspaceId: WORKSPACE_ID,
    title: "Post With Terms",
    slug: "post-with-terms-int",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello from a taxonomy-tagged post." }] }] },
    bodyFormat: "doc",
    status: "published",
    kind: "post",
    templateChoice: undefined,
    updatedAt: "2026-09-03T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as unknown as PostRecord;
}

/** Declarative tier: a `templates.post` block tree whose only content is the `"content"` slot
 *  (`render.ts`'s `renderSlot("content")` -> `renderPostBody`) — the same slot shape a real
 *  declarative-tier theme's `post`/`entry` template authors. */
function declarativeTierTheme(): DiscoveredTheme {
  return {
    manifest: {
      id: "declarative-terms-integration-theme",
      name: "Declarative Terms Integration Theme",
      version: "1.0.0",
      tier: "declarative",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/declarative-terms-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: { post: { type: "doc", content: [{ type: "slot", name: "content" }] } },
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {},
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

/** Templated (LiquidJS) tier: a `liquidTemplates.post` source reading `post.content` — the same
 *  `buildTemplateRenderData` field `render.ts`'s `renderPostBody` populates. */
function templatedTierTheme(): DiscoveredTheme {
  return {
    manifest: {
      id: "templated-terms-integration-theme",
      name: "Templated Terms Integration Theme",
      version: "1.0.0",
      tier: "templated",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/templated-terms-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: { post: '<article id="liquid-owner-template">{{ post.content | raw }}</article>' },
    handlebarsTemplates: {},
    pages: {},
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

/** Handlebars tier: a `handlebarsTemplates.post` source reading `post.content` — same
 *  `buildTemplateRenderData` field as the templated (Liquid) tier above, different sandbox. */
function handlebarsTierTheme(): DiscoveredTheme {
  return {
    manifest: {
      id: "handlebars-terms-integration-theme",
      name: "Handlebars Terms Integration Theme",
      version: "1.0.0",
      tier: "handlebars",
      engine: 1,
      templates: [],
    },
    dir: "/nonexistent/handlebars-terms-integration-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: { post: '<article id="handlebars-owner-template">{{{post.content}}}</article>' },
    pages: {},
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("integration: GET /:slug renders assigned terms through the DECLARATIVE tier's own 'content' slot (renderGenericPostPage, not renderViaTemplate)", async (t) => {
  const post = docFormatPostWithTerms({ id: "post-declarative-terms-int", slug: "post-declarative-terms-int" });
  const app = createApp(
    testDeps({
      themes: [declarativeTierTheme()],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
      entryTermReadRepo: stubEntryTermReadRepo(post.id, "post"),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/post-declarative-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes(">QA<"), "declarative tier: expected the assigned Category term 'QA' to render in the page HTML");
  assert.ok(html.includes(">e2e<"), "declarative tier: expected the assigned Tag term 'e2e' to render in the page HTML");
});

test("integration: GET /:slug renders assigned terms through the TEMPLATED (Liquid) tier's own post.content field (renderGenericPostPage, not renderViaTemplate)", async (t) => {
  const post = docFormatPostWithTerms({ id: "post-templated-terms-int", slug: "post-templated-terms-int" });
  const app = createApp(
    testDeps({
      themes: [templatedTierTheme()],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
      entryTermReadRepo: stubEntryTermReadRepo(post.id, "post"),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/post-templated-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<article id="liquid-owner-template">[\s\S]*>QA<[\s\S]*>e2e<[\s\S]*<\/article>/);
  assert.doesNotMatch(html, /theme render error/);
  assert.ok(html.includes(">QA<"), "templated tier: expected the assigned Category term 'QA' to render in the page HTML");
  assert.ok(html.includes(">e2e<"), "templated tier: expected the assigned Tag term 'e2e' to render in the page HTML");
});

test("integration: GET /:slug renders assigned terms through the HANDLEBARS tier's own post.content field (renderGenericPostPage, not renderViaTemplate)", async (t) => {
  const post = docFormatPostWithTerms({ id: "post-handlebars-terms-int", slug: "post-handlebars-terms-int" });
  const app = createApp(
    testDeps({
      themes: [handlebarsTierTheme()],
      postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
      entryTermReadRepo: stubEntryTermReadRepo(post.id, "post"),
    })
  );
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/post-handlebars-terms-int`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<article id="handlebars-owner-template">[\s\S]*>QA<[\s\S]*>e2e<[\s\S]*<\/article>/);
  assert.doesNotMatch(html, /theme render error/);
  assert.ok(html.includes(">QA<"), "handlebars tier: expected the assigned Category term 'QA' to render in the page HTML");
  assert.ok(html.includes(">e2e<"), "handlebars tier: expected the assigned Tag term 'e2e' to render in the page HTML");
});

test("static pages keep region fallback and hide raw external resources until the visitor accepts", async (t) => {
  const f = consentFixture({ t });
  const saved = await f.service.saveDraft({ principalId: "owner", config: f.config, expectedDraftId: null });
  await f.service.publish({ principalId: "owner", draftId: saved.revision.id, expectedPublishedId: null });

  const fixture = pageShellTheme();
  fixture.manifest.regions = ["footer"];
  fixture.manifest.publishedPages = ["about"];
  fixture.pages.about = `<html><head><base href="./"></head><body>
    <main>Raw script fixture</main><footer data-embed-config='{"type":"region","key":"footer"}'>Fallback footer</footer>
    <script src="/assets/local.js"></script><script src="//remote.example/external.js"></script>
    <svg><script href="//remote.example/href.js"></script><script xlink:href="//remote.example/xlink.js"></script></svg>
    <iframe src="https://remote.example/frame"></iframe></body></html>`;
  const dir = await mkdtemp(join(tmpdir(), "raw-script-consent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const deps = testDeps({
    themes: [fixture], cookieConsent: { regionResolvers: async () => [] },
    consentStore: f.store, siteConsentReady: Promise.resolve(), widgetBindingRepo: undefined,
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
  });
  deps.siteBinding = { ...deps.siteBinding, dir };
  const base = await startTestServer(createApp(deps), t);

  const url = `${base}/about`;
  const before = await fetch(url);
  assert.equal(before.status, 200);
  assert.equal(before.headers.get("cache-control"), "private, no-store");
  const initial = await before.text();
  assert.match(initial, /Fallback footer/);
  assert.match(initial, /assets\/local\.js/);
  assert.doesNotMatch(initial, /remote\.example\/(external\.js|href\.js|xlink\.js|frame)/);

  const policy = `${f.config.policyVersion}:${saved.revision.id}`;
  const choice = await fetch(`${base}/_consent`, {
    method: "POST", headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ action: "accept", policy }),
  });
  assert.equal(choice.status, 201);
  const { id } = await choice.json() as { id: string };
  assert.match(id, /^[\w-]{16,128}$/);
  // The browser persists its choice after the server returns the durable receipt.
  const cookie = `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify({
    v: 1, p: policy, t: deps.clock.nowMs(), a: "accept", r: id,
    c: { functional: true, analytics: true, marketing: true },
  }))}`;
  const consented = await fetch(url, { headers: { cookie } });
  assert.equal(consented.headers.get("cache-control"), "private, no-store");
  const allowed = await consented.text();
  for (const path of ["external.js", "href.js", "xlink.js", "frame"]) assert.ok(allowed.includes(`remote.example/${path}`), path);

  const exported = await fetch(url, { headers: { cookie, "x-tovu-static-export": "1" } });
  assert.equal(exported.status, 200);
  assert.doesNotMatch(await exported.text(), /remote\.example\/(external\.js|href\.js|xlink\.js|frame)/);

  // An invalid authority cannot supply a base origin. Relative scripts remain local, while
  // explicitly external scripts still require consent.
  const invalidAuthority = await new Promise<string>((resolve, reject) => {
    get(url, { headers: { host: "example.test:invalid-port" } }, async response => {
      try {
        assert.equal(response.statusCode, 200);
        response.setEncoding("utf8");
        let html = "";
        for await (const chunk of response) html += chunk;
        resolve(html);
      } catch (error) { reject(error); }
    }).on("error", reject);
  });
  assert.match(invalidAuthority, /assets\/local\.js/);
  assert.doesNotMatch(invalidAuthority, /remote\.example\/(external\.js|href\.js|xlink\.js|frame)/);
});

test("the public post passes the requested comment cursor to its provider", async (t) => {
  const post = htmlPageWithNoTemplateChoice({
    kind: "post", bodyHtml: `<p>Post body</p><div data-embed-config='{"type":"comments"}'>Comments fallback</div>`,
  });
  const cursors: (string | undefined)[] = [];
  const providers = createCommentsProviderRegistry({
    selections: { read: async () => ({ providerId: "fixture", revision: 1 }), compareAndSet: async () => false },
  });
  providers.register({
    definition: { id: "fixture", label: "Comments", kind: "embedded", consentCategory: "marketing",
      csp: { scriptSrc: [], frameSrc: [], connectSrc: [], styleSrc: [] }, settingsSchema: [], implementation: "adapter" },
    resolve: async () => ({ kind: "embedded", dashboardUrl: "/admin/comments", renderer: {
      renderThread: async (_thread, options) => {
        cursors.push(options?.cursor);
        return { html: "<p>Approved comment</p>" };
      },
    } }),
  });
  const deps = testDeps({ themes: [declarativeTierTheme()], commentsProviders: providers, postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) });
  const base = await startTestServer(createApp(deps), t);

  const response = await fetch(`${base}/${post.slug}?commentCursor=next-thread-page`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Approved comment/);
  assert.deepEqual(cursors, ["next-thread-page"]);
});
