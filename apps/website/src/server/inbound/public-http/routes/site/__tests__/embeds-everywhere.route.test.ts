import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { buildWidgetAreaFieldsJson } from "@jini-ai/cms/widgets";
import type { EntryRecord } from "@jini-ai/cms/entries";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { DiscoveredTheme } from "#src/features/theme/index";
import { InMemoryMenuRepo, NAV_DOC_TYPE, type NavMenuEntry } from "@jini-ai/cms/navigation";
import { InMemoryContentTypeRepo, type ContentTypeRecord } from "@jini-ai/cms/content-types";
import type { TrashAwareInMemoryEntryRepo } from "@jini-ai/cms/entries";
import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

/**
 * @file E3 (D2, 2026-09-23) — coverage for `finishStaticTierDocument`, the one static-tier document
 * pipeline `renderViaTemplate` and `resolveMarketingPageOrOverride` now both run through. Every
 * marker below sits somewhere the OLD, per-surface code never scanned: a Page/Post's own authored
 * `body_html` (menu, post-previews) or a theme partial (widget) — proving the fix, not just the
 * mechanism already covered by `static-menu-embed-resolution.test.ts`/`static-post-previews-
 * resolution.test.ts` (which this suite leaves untouched and re-runs as a regression check).
 *
 * C5 (collections plan, 2026-09-23) added the block at the bottom of this file: coverage for
 * `resolveCollectionListsForRender`/`resolveOneCollectionMarker` (`pages.ts`), the `collection`
 * marker's own `finishStaticTierDocument` resolution step. Uses a SEPARATE theme fixture
 * (`themeForCollectionMarkers`) rather than `themeWithEmbedsEverywhere()` above, so these new tests
 * cannot perturb that suite's own assertions.
 */

const WORKSPACE_ID = createRouteDeps().workspaceId;
const NOW = "2026-09-23T00:00:00.000Z";
const MENU_SLUG = "footer-nav";
const WIDGET_SLUG = "promo-widget";

/** One theme, reused by every test: a shared post template whose bare `{"type":"content"}` marker
 *  is where the CURRENT post/page's own body lands (`injectCurrentEntityContentId`), a `pricing`
 *  marketing page, and a `nav` partial both of which reference the SAME widget marker — proving the
 *  fix resolves a partial-borne widget on both surfaces, per the same pipeline. Carries no menu
 *  marker anywhere in ITS OWN files, so `scanMenuEmbedIds` (the pre-existing, theme-file-only scan)
 *  never finds `MENU_SLUG` — only a Post's own body does, which is exactly the gap under test. */
function themeWithEmbedsEverywhere(): DiscoveredTheme {
  const widgetMarker = `<div data-embed-config='{"type":"widget","slug":"${WIDGET_SLUG}"}'>fallback widget text</div>`;
  const navPartialMarker = `<div data-embed-config='{"type":"partial","id":"nav"}'></div>`;
  const contentMarker = `<div data-embed-config='{"type":"content"}'></div>`;
  return {
    manifest: {
      id: "embeds-everywhere-test-theme",
      name: "Embeds Everywhere Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: ["post-template.html"],
      // Theme pages are OFF by default (2026-08-30 owner decision) -- opt `pricing` in explicitly.
      publishedPages: ["pricing"],
    },
    dir: "/nonexistent/embeds-everywhere-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      pricing: `<html><body>${navPartialMarker}<main>${widgetMarker}</main></body></html>`,
      "post-template": `<html><body>${navPartialMarker}<main>${contentMarker}</main></body></html>`,
    },
    partials: {
      nav: `<nav>${widgetMarker}</nav>`,
    },
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function templatedPost(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "post-1",
    workspaceId: WORKSPACE_ID,
    title: "A templated post",
    slug: "a-templated-post",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "html",
    bodyHtml: "<p>Welcome</p>",
    status: "published",
    kind: "post",
    templateChoice: null,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  } as PostRecord;
}

// The widget content-type/field-namespace/payload-field literals ("widget", "widget", "payload")
// mirror `widgets/__tests__/integration/resolve-html-page-embeds.integration.test.ts`'s own
// `seedWidget` shape byte-for-byte (`WIDGET_CONTENT_TYPE`/`WIDGET_FIELD_NAMESPACE`/
// `WIDGET_PAYLOAD_FIELD`). Inlined rather than imported: those constants live in `features/widgets/`
// internals with no barrel re-export, and this route-level test must not deep-import across the
// feature boundary just to seed a fixture.
function seedTextWidget(entryRepo: TrashAwareInMemoryEntryRepo, slug: string, body: string): Promise<void> {
  return entryRepo.save({
    id: `widget-${slug}`,
    workspaceId: WORKSPACE_ID,
    type: "widget",
    slug,
    status: "published",
    title: "A widget",
    bodyJson: null,
    fieldsJson: {
      ext: {
        widget: { payload: JSON.stringify({ status: "active", widgetType: "text", config: { body } }) },
      },
    },
    publishedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  } as never);
}

function footerNavMenu(): NavMenuEntry {
  return {
    id: "menu-footer-nav-id",
    workspaceId: WORKSPACE_ID,
    slug: MENU_SLUG,
    title: "Footer Nav",
    status: "published",
    doc: {
      type: NAV_DOC_TYPE,
      version: 1,
      items: [{ id: "item-1", label: "Docs Home Link", target: { kind: "url", href: "https://docs.example.com" } }],
    },
    locations: [],
    updatedAt: NOW,
    version: 1,
  } as unknown as NavMenuEntry;
}

async function startServer(overrides: Partial<ReturnType<typeof createRouteDeps>>) {
  const deps = { ...createRouteDeps(), ...overrides };
  const server = createServer(createApp(deps));
  server.listen(0);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test("GET /:slug (template branch): a menu marker in a Post's OWN body_html -- one the theme's own files never reference -- resolves to real menu links", async (t) => {
  const post = templatedPost({
    bodyHtml: `<p>Welcome</p><div data-embed-config='{"type":"menu","id":"${MENU_SLUG}"}'></div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeWithEmbedsEverywhere()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    menuRepo: new InMemoryMenuRepo({}, { initialRows: [footerNavMenu()] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Docs Home Link/, "a menu marker authored directly in a Page/Post body must resolve to real menu items");
  assert.match(html, /href="https:\/\/docs\.example\.com"/);
});

test("GET /:slug (template branch): a post-previews marker in a Post's OWN body_html renders real post cards", async (t) => {
  const target = templatedPost({
    id: "post-with-marker",
    slug: "post-with-marker",
    bodyHtml: '<p>Welcome</p><div data-embed-config=\'{"type":"post-previews","limit":2}\'></div>',
  });
  const other = templatedPost({ id: "other-post", slug: "other-post", title: "Other Post Title" });
  const { server, baseUrl } = await startServer({
    themes: [themeWithEmbedsEverywhere()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [target, other] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${target.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Other Post Title/, "the post-previews marker inside this post's OWN body must resolve to real post cards -- this file's own live bug (pages.ts previously scanned only the raw, unassembled template)");
});

test("GET /pricing (marketing page): a {\"type\":\"widget\",\"slug\":...} text widget renders the widget's real body", async (t) => {
  const entryRepo = trashAwareEntryRepo();
  await seedTextWidget(entryRepo, WIDGET_SLUG, "Real widget body text");
  const { server, baseUrl } = await startServer({
    themes: [themeWithEmbedsEverywhere()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/pricing`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Real widget body text/, "a widget marker directly on a theme marketing page must resolve -- marketing pages never ran resolveHtmlPageEmbeds before this fix");
  assert.match(html, /fallback widget text[\s\S]*?Real widget body text/, "authored content inside the marker is kept, and the real widget body follows it");
});

test("GET /pricing (marketing page): a widget marker naming a missing widget is removed with its authored content", async (t) => {
  const { server, baseUrl } = await startServer({
    themes: [themeWithEmbedsEverywhere()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    entryRepo: trashAwareEntryRepo(),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/pricing`);
  assert.equal(res.status, 200);
  assert.doesNotMatch(await res.text(), /fallback widget text|"type":"widget"/);
});

test("a widget marker inside a theme partial (nav) resolves on BOTH the marketing page and the template-rendered post", async (t) => {
  const entryRepo = trashAwareEntryRepo();
  await seedTextWidget(entryRepo, WIDGET_SLUG, "Nav widget body text");
  const post = templatedPost();
  const { server, baseUrl } = await startServer({
    themes: [themeWithEmbedsEverywhere()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    entryRepo,
  });
  t.after(() => closeServer(server));

  const marketingRes = await fetch(`${baseUrl}/pricing`);
  assert.equal(marketingRes.status, 200);
  assert.match(await marketingRes.text(), /Nav widget body text/, "the partial-borne widget must resolve on the marketing page");

  const templateRes = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(templateRes.status, 200);
  assert.match(await templateRes.text(), /Nav widget body text/, "the SAME partial-borne widget must also resolve on a template-rendered post");
});

// ---------------------------------------------------------------------------------------------
// C5 (collections plan, 2026-09-23): `{"type":"collection"}` marker resolution.
// ---------------------------------------------------------------------------------------------

const GADGET_TYPE_KEY = "gadget";
/** A content type row registered under a D8 system-type key, to exercise
 *  `parseCollectionListConfig`'s `SYSTEM_CONTENT_TYPES` rejection specifically (as opposed to the
 *  separate "no content type registered at all" miss). */
const SYSTEM_TYPE_KEY = "widget";

/** Isolated from `themeWithEmbedsEverywhere()` above: its own template page carries only the bare
 *  `{"type":"content"}` marker a Post/Page's own body lands in (so a collection marker authored
 *  directly in `bodyHtml` is what these tests exercise), and its `pricing` marketing page carries
 *  the caller-supplied marker directly, for the separate marketing-page surface. */
function themeForCollectionMarkers(pricingMarker: string): DiscoveredTheme {
  return {
    manifest: {
      id: "collection-marker-test-theme",
      name: "Collection Marker Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: ["post-template.html"],
      publishedPages: ["pricing"],
    },
    dir: "/nonexistent/collection-marker-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      pricing: `<html><body><main>${pricingMarker}</main></body></html>`,
      "post-template": `<html><body><main><div data-embed-config='{"type":"content"}'></div></main></body></html>`,
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function gadgetContentType(): ContentTypeRecord {
  return {
    workspaceId: WORKSPACE_ID,
    key: GADGET_TYPE_KEY,
    label: "Gadget",
    fields: [
      { name: "price", kind: "integer", required: false, queryable: true },
      { name: "category", kind: "text", required: false, queryable: true },
    ],
    status: "active",
    version: 1,
  };
}

/** A content type row at the reserved `SYSTEM_TYPE_KEY` — exists purely so a marker naming it
 *  reaches `parseCollectionListConfig`'s own D8 rejection instead of the earlier "unknown content
 *  type" miss. */
function systemContentType(): ContentTypeRecord {
  return {
    workspaceId: WORKSPACE_ID,
    key: SYSTEM_TYPE_KEY,
    label: "Widget",
    fields: [],
    status: "active",
    version: 1,
  };
}

function gadgetEntry(overrides: Partial<EntryRecord> & { id: string; slug: string }): EntryRecord {
  return {
    workspaceId: WORKSPACE_ID,
    type: GADGET_TYPE_KEY,
    status: "published",
    title: "A gadget",
    bodyJson: null,
    fieldsJson: { ext: { site: { price: 0, category: "tools" } } },
    publishedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

async function seededContentTypeRepo(rows: readonly ContentTypeRecord[]): Promise<InMemoryContentTypeRepo> {
  const repo = new InMemoryContentTypeRepo();
  await Promise.all(rows.map((row) => repo.save(row)));
  return repo;
}

/** `InMemoryEntryRepo` (`@jini-ai/cms/entries`) has no `listPublishedForDisplay` -- only this
 *  host-side wrapper implements `EntryDisplayListPort` (so `seedTextWidget` above takes it too),
 *  matching the composition root's own default (`app.ts`'s `createRouteDeps`). */
async function seededEntryRepo(rows: readonly EntryRecord[]): Promise<TrashAwareInMemoryEntryRepo> {
  const repo = trashAwareEntryRepo();
  await Promise.all(rows.map((row) => repo.save(row)));
  return repo;
}

/** Three published gadgets at distinct `publishedAt` timestamps (oldest to newest: Alpha, Beta,
 *  Gamma) plus one DRAFT gadget that must never appear in a resolved collection list. Alpha/Beta
 *  are `category: "tools"`; Gamma is `category: "home"` — the split the `where` filter test below
 *  relies on. */
function threePublishedGadgetsPlusOneDraft(): readonly EntryRecord[] {
  return [
    gadgetEntry({
      id: "gadget-alpha",
      slug: "gadget-alpha",
      title: "Widget Alpha",
      publishedAt: "2026-09-01T00:00:00.000Z",
      fieldsJson: { ext: { site: { price: 10, category: "tools" } } },
    }),
    gadgetEntry({
      id: "gadget-beta",
      slug: "gadget-beta",
      title: "Widget Beta",
      publishedAt: "2026-09-10T00:00:00.000Z",
      fieldsJson: { ext: { site: { price: 20, category: "tools" } } },
    }),
    gadgetEntry({
      id: "gadget-gamma",
      slug: "gadget-gamma",
      title: "Widget Gamma",
      publishedAt: "2026-09-15T00:00:00.000Z",
      fieldsJson: { ext: { site: { price: 30, category: "home" } } },
    }),
    gadgetEntry({
      id: "gadget-draft",
      slug: "gadget-draft",
      title: "Widget Draft",
      status: "draft",
      publishedAt: null,
    }),
  ];
}

test("GET /:slug (template branch): a bare collection marker in a Post's OWN body_html renders 3 published cards, newest first, each title linked to its entry page", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<p>Welcome</p><div data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}"}'>No gadgets yet</div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Widget Gamma/);
  assert.match(html, /Widget Beta/);
  assert.match(html, /Widget Alpha/);
  assert.doesNotMatch(html, /Widget Draft/, "a draft entry must never appear in a resolved collection list");
  assert.doesNotMatch(html, /No gadgets yet/, "a successful resolution replaces the marker's authored fallback");
  // Entry pages are on (bb0b49cadf): each published entry's title links to its own page, a draft has no card.
  for (const slug of ["alpha", "beta", "gamma"]) {
    assert.match(html, new RegExp(`<a href="/${GADGET_TYPE_KEY}/gadget-${slug}">Widget ${slug[0]!.toUpperCase()}${slug.slice(1)}</a>`));
  }
  const gammaIndex = html.indexOf("Widget Gamma");
  const betaIndex = html.indexOf("Widget Beta");
  const alphaIndex = html.indexOf("Widget Alpha");
  assert.ok(gammaIndex < betaIndex && betaIndex < alphaIndex, "default sort is newest-published-first");
});

test("collection markers with absent or unknown type keys retain their authored fallback", async (t) => {
  const post = templatedPost({ bodyHtml: '<section data-embed-config=\'{"type":"collection"}\'>Missing type fallback</section><section data-embed-config=\'{"type":"collection","typeKey":"missing-type"}\'>Unknown type fallback</section>' });
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  entryRepo.listPublishedForDisplay = async () => { assert.fail("an invalid type must never query entries"); };
  const { server, baseUrl } = await startServer({ themes: [themeForCollectionMarkers("")], postRepo: new InMemoryPostRepo({}, { initialRows: [post] }), contentTypeRepo: await seededContentTypeRepo([gadgetContentType()]), entryRepo });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Missing type fallback/);
  assert.match(html, /Unknown type fallback/);
});

test("collection markers cap distinct repository queries at ten and leave excess fallbacks", async (t) => {
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const originalList = entryRepo.listPublishedForDisplay.bind(entryRepo);
  const requestedLimits: number[] = [];
  entryRepo.listPublishedForDisplay = async (input) => { requestedLimits.push(input.query.limit); return originalList(input); };
  const post = templatedPost({ bodyHtml: Array.from({ length: 12 }, (_, i) => `<section data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","limit":${i + 1}}'>Fallback ${i + 1}</section>`).join("") });
  const { server, baseUrl } = await startServer({ themes: [themeForCollectionMarkers("")], postRepo: new InMemoryPostRepo({}, { initialRows: [post] }), contentTypeRepo: await seededContentTypeRepo([gadgetContentType()]), entryRepo });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.deepEqual(requestedLimits.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.match(html, /Widget Gamma/);
  assert.match(html, /Fallback 11/);
  assert.match(html, /Fallback 12/);
  assert.doesNotMatch(html, /Fallback (?:[1-9]|10)<\/section>/);
});

test("a collection marker's authored item template renders the actual custom field", async (t) => {
  const post = templatedPost({ bodyHtml: `<section data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}"}'><template><p class="custom-gadget">{{title}}: {{fields.price}}</p></template>No custom gadgets</section>` });
  const { server, baseUrl } = await startServer({ themes: [themeForCollectionMarkers("")], postRepo: new InMemoryPostRepo({}, { initialRows: [post] }), contentTypeRepo: await seededContentTypeRepo([gadgetContentType()]), entryRepo: await seededEntryRepo(threePublishedGadgetsPlusOneDraft()) });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<p class="custom-gadget">Widget Gamma: 30<\/p>/);
  assert.match(html, /<p class="custom-gadget">Widget Beta: 20<\/p>/);
  assert.match(html, /<p class="custom-gadget">Widget Alpha: 10<\/p>/);
  assert.doesNotMatch(html, /No custom gadgets|\{\{fields\.price\}\}/);
});

test("GET /:slug (template branch): a collection marker's `where` filter excludes non-matching entries", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<div data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","where":{"category":"tools"}}'></div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Widget Alpha/);
  assert.match(html, /Widget Beta/);
  assert.doesNotMatch(html, /Widget Gamma/, 'where:{"category":"tools"} must exclude the "home"-category entry');
});

test("GET /:slug (template branch): a collection marker naming an unknown `where` field leaves the authored fallback untouched", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<div data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","where":{"bogus":"x"}}'>No gadgets configured</div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /No gadgets configured/, "an unknown where-field rejects the whole config; the marker's own fallback survives");
  assert.doesNotMatch(html, /Widget Alpha/);
});

test("GET /:slug (template branch): a collection marker naming a system content type (`widget`) leaves the authored fallback untouched", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType(), systemContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<div data-embed-config='{"type":"collection","typeKey":"${SYSTEM_TYPE_KEY}"}'>No widgets to list</div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /No widgets to list/, "D8: a system content type (widget/widget_area/nav menu) is never listable -- fallback survives");
});

test("GET /pricing (marketing page): a bare collection marker directly on a theme marketing page resolves", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const pricingMarker = `<div data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","where":{"category":"tools"}}'>No gadgets</div>`;
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers(pricingMarker)],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/pricing`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Widget Alpha/, "a collection marker authored directly on a theme marketing page must resolve -- not only inside a Post/Page body");
  assert.match(html, /Widget Beta/);
  assert.doesNotMatch(html, /Widget Gamma/);
});

test("GET /:slug (template branch): the marker element's own wrapper attributes (class/id/style) survive resolution, data-embed-config is stripped", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<section data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}"}' class="my-collection" id="feat-list" style="color:red">fallback</section>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(
    html,
    /<section class="my-collection" id="feat-list" style="color:red">/,
    "D3: the collection marker keeps its wrapper element and authored attributes on a hit"
  );
  assert.doesNotMatch(html, /data-embed-config/, "data-embed-config is stripped on the hit path so a re-scan can never re-resolve it");
  assert.match(html, /Widget Gamma/);
});

test("GET /:slug (template branch): the plan's documented `{\"type\":\"collection\",\"id\":<typeKey>}` marker form resolves too", async (t) => {
  const contentTypeRepo = await seededContentTypeRepo([gadgetContentType()]);
  const entryRepo = await seededEntryRepo(threePublishedGadgetsPlusOneDraft());
  const post = templatedPost({
    bodyHtml: `<div data-embed-config='{"type":"collection","id":"${GADGET_TYPE_KEY}"}'>No gadgets yet</div>`,
  });
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers("")],
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    contentTypeRepo,
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Widget Alpha/);
  assert.doesNotMatch(html, /No gadgets yet/, "an id-keyed marker must resolve, not fall back");
});

// ---------------------------------------------------------------------------------------------
// E4 (D2, 2026-09-23): the static-tier home `index.html` (no Page claiming `/`) and the themed 404
// go through the SAME `finishStaticTierDocument` pipeline every other static-tier surface uses.
// Before this, `GET /`'s fallback branch reached `renderSite` -> `renderStaticTierHomePage`, which
// only ever substituted `menu`/`partial` markers via `renderStaticPage` directly -- a widget or
// post-previews marker authored straight into `index.html` silently never resolved. The themed 404
// had the identical gap: `handlePostNotFoundOnSlugRoute` called `renderStaticPage` directly, with no
// `resolveHtmlPageEmbeds` pass at all.
// ---------------------------------------------------------------------------------------------

/** A separate fixture from `themeWithEmbedsEverywhere()`/`themeForCollectionMarkers()` above: its
 *  ONLY markers live in `pages.index` and `pages["404"]`, the two surfaces under test here, so a
 *  regression in either shows up without interference from the other suites' fixtures. `index`
 *  carries a widget marker, a post-previews marker, AND an id-less `{"type":"content"}` marker (D4)
 *  -- the exact shape the plan's own note describes: "the theme's index.html has
 *  `{"type":"content","header":false}` with no id". `404` carries a menu marker (already resolved by
 *  the OLD direct `renderStaticPage` call -- kept here as a regression check) plus a widget marker
 *  (the new gap this slice closes). */
function themeWithHomeAndNotFoundMarkers(): DiscoveredTheme {
  const widgetMarker = `<div data-embed-config='{"type":"widget","slug":"${WIDGET_SLUG}"}'>fallback widget text</div>`;
  const postPreviewsMarker = `<div data-embed-config='{"type":"post-previews","limit":2}'></div>`;
  const idlessContentMarker = `<div data-embed-config='{"type":"content","header":false}'></div>`;
  const menuMarker = `<div data-embed-config='{"type":"menu","id":"${MENU_SLUG}"}'></div>`;
  return {
    manifest: {
      id: "home-404-test-theme",
      name: "Home And 404 Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
      publishedPages: [],
    },
    dir: "/nonexistent/home-404-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: `<html><body>${widgetMarker}${postPreviewsMarker}<main>${idlessContentMarker}</main></body></html>`,
      "404": `<html><body>${menuMarker}${widgetMarker}<main>Not found</main></body></html>`,
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET / (no Page claims `/`): the static theme's own index.html widget and post-previews markers resolve, and its id-less content marker stays as written", async (t) => {
  const entryRepo = trashAwareEntryRepo();
  await seedTextWidget(entryRepo, WIDGET_SLUG, "Home widget body text");
  const postA = templatedPost({ id: "home-post-a", slug: "home-post-a", title: "Home Post A" });
  const postB = templatedPost({ id: "home-post-b", slug: "home-post-b", title: "Home Post B" });
  const { server, baseUrl } = await startServer({
    themes: [themeWithHomeAndNotFoundMarkers()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [postA, postB] }),
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(
    html,
    /Home widget body text/,
    "a widget marker authored directly in the theme's index.html must resolve -- the static-tier home route never ran resolveHtmlPageEmbeds before this fix"
  );
  assert.match(html, /fallback widget text[\s\S]*?Home widget body text/, "authored content inside the marker is kept, and the real widget body follows it");
  assert.match(html, /Home Post A/, "a post-previews marker in index.html must resolve to real post cards");
  assert.match(html, /Home Post B/);
  assert.match(
    html,
    /data-embed-config='\{"type":"content","header":false\}'/,
    "D4: an id-less content/post marker has no current entity to bind to on the home route and must be left exactly as authored, not degraded to the REQ-28 placeholder"
  );
});

test("themed 404: still returns 404, its menu marker still renders (regression), and it now also resolves a widget marker", async (t) => {
  const entryRepo = trashAwareEntryRepo();
  await seedTextWidget(entryRepo, WIDGET_SLUG, "404 widget body text");
  const { server, baseUrl } = await startServer({
    themes: [themeWithHomeAndNotFoundMarkers()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    menuRepo: new InMemoryMenuRepo({}, { initialRows: [footerNavMenu()] }),
    entryRepo,
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/this-page-does-not-exist-xyz`);
  assert.equal(res.status, 404, "a themed 404 must still answer with HTTP 404, not 200");
  const html = await res.text();
  assert.match(html, /Docs Home Link/, "regression: the 404 page's own menu marker must keep resolving to real menu items");
  assert.match(
    html,
    /404 widget body text/,
    "a widget marker on the themed 404 must resolve too -- the old direct renderStaticPage call never ran resolveHtmlPageEmbeds"
  );
  assert.match(html, /fallback widget text[\s\S]*?404 widget body text/, "the 404 page keeps the authored content too, ahead of the real widget body");
  // The widget marker's `data-embed-config` is stripped on a hit (its wrapper and content stay) --
  // same "hit path strips the marker" contract as every other widget test in this file. The menu
  // marker's `data-embed-config` legitimately survives (pre-existing, unrelated to E4: `renderStaticPage`'s
  // own menu substitution replaces only the marker's CONTENT, not its wrapper attributes -- see
  // `static-menu-embed-resolution.test.ts`, which never asserts otherwise), so this checks the widget
  // marker specifically rather than a blanket "no data-embed-config anywhere" claim.
  assert.doesNotMatch(html, /data-embed-config='\{"type":"widget"/, "the widget marker's own data-embed-config must be gone on a hit");
});

test("GET /pricing: a see-more collection marker pages its entries through /pricing/_more/1/<after>", async (t) => {
  const pricingMarker = `<section class="gadgets" data-jini-see-more data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","limit":2}'>No gadgets</section>`;
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers(pricingMarker)],
    contentTypeRepo: await seededContentTypeRepo([gadgetContentType()]),
    entryRepo: await seededEntryRepo(threePublishedGadgetsPlusOneDraft()),
  });
  t.after(() => closeServer(server));

  const page = await (await fetch(`${baseUrl}/pricing`)).text();
  // The list wrapper, not the marker element, is the container a batch appends to.
  assert.match(page, /<section class="gadgets">/);
  assert.match(page, /data-tovu-entry-list data-jini-listing="1"[^>]*><!--jini-listing:1-->/);
  assert.ok(page.includes("Widget Gamma") && page.includes("Widget Beta") && !page.includes("Widget Alpha"));
  assert.match(page, /data-jini-more="1" data-jini-more-href="\/pricing\/_more\/1\/2"/);

  const batch = await (await fetch(`${baseUrl}/pricing/_more/1/2`)).text();
  assert.ok(batch.includes("Widget Alpha") && !batch.includes("Widget Beta"));
  assert.doesNotMatch(batch, /data-jini-more/);
});

test("GET /pricing: a collection marker opting into faq-page structured data emits FAQPage JSON-LD for its entries", async (t) => {
  const pricingMarker = `<section data-embed-config='{"type":"collection","typeKey":"${GADGET_TYPE_KEY}","fields":["category"],"structuredData":"faq-page"}'>No gadgets</section>`;
  const { server, baseUrl } = await startServer({
    themes: [themeForCollectionMarkers(pricingMarker)],
    contentTypeRepo: await seededContentTypeRepo([gadgetContentType()]),
    entryRepo: await seededEntryRepo(threePublishedGadgetsPlusOneDraft()),
  });
  t.after(() => closeServer(server));

  const page = await (await fetch(`${baseUrl}/pricing`)).text();
  const jsonLd = /<script type="application\/ld\+json">(\{"@context":"https:\/\/schema\.org","@type":"FAQPage"[^<]*)<\/script>/.exec(page);
  assert.ok(jsonLd, "the FAQPage JSON-LD must be emitted");
  assert.deepEqual(JSON.parse(jsonLd[1]!).mainEntity.map((question: { name: string }) => question.name), ["Widget Gamma", "Widget Beta", "Widget Alpha"]);
});

for (const themeId of ["tovu-starter", "tovu-theme", "fashion-modern", "storefront"]) {
  test(`the shipped ${themeId} theme renders its bound footer region`, async (t) => {
    const deps = createRouteDeps();
    const theme = deps.themes.find(candidate => candidate.manifest.id === themeId);
    assert.ok(theme, "The embed fixture has its theme installed");
    const entryRepo = trashAwareEntryRepo({});
    const workspaceId = deps.workspaceId;
    await seedTextWidget(entryRepo, WIDGET_SLUG, "Widget from the footer region");
    await entryRepo.save({
      id: "footer-area", workspaceId, type: "widget_area", slug: "footer-area", title: "Footer area",
      status: "draft", bodyJson: null, publishedAt: null, createdAt: NOW, updatedAt: NOW, version: 1,
      fieldsJson: buildWidgetAreaFieldsJson({ payload: {
        regionKey: "footer", doc: { schemaVersion: 1, placements: [
          { placementId: "footer-placement", widgetEntryId: `widget-${WIDGET_SLUG}`, enabled: true },
        ] },
      } }),
    });
    await deps.widgetBindingRepo.upsert({ workspaceId, regionKey: "footer", areaEntryId: "footer-area", updatedAt: NOW });
    const lookups = t.mock.method(deps.widgetBindingRepo, "findByRegion");
    // A seeded CMS homepage would select the entry template instead of the theme's home template.
    const { server, baseUrl } = await startServer({
      themes: [theme], entryRepo, widgetBindingRepo: deps.widgetBindingRepo,
      postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    });
    t.after(() => closeServer(server));

    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes("Widget from the footer region"), "the footer widget must render");
    assert.equal(html.split("Widget from the footer region").length, 2, "render the placement once");
    if (theme.manifest.tier === "templated") {
      assert.match(html, /<h1 class="hero__title">/, "the shipped template must render");
    }
    assert.equal(lookups.mock.callCount(), 1, "read the footer binding once per request");
  });
}
