import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import express from "express";
import { InMemoryContentTypeRepo, type ContentTypeRecord } from "@jini-ai/cms/content-types";
import type { EntryRecord } from "@jini-ai/cms/entries";
import { PostNotFoundError, type PostRecord } from "@jini-ai/cms/posts/post";

import type { DiscoveredTheme } from "#src/features/theme/index";
import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { InMemoryPostRepo } from "#src/features/post/index";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { InMemoryPresentationSettingsRepo, type PresentationSettingsRecord } from "#src/features/presentation/index";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

/**
 * @file Render paths of the public pages that only a request through the composed app reaches: a
 * collection entry's own themed page with the host's document assets, an HTML page that splices other
 * pages' HTML in by id and by slug, and the same page when the host wires no site zone and no live
 * plugin export reader. Real HTTP; in-memory stores.
 */
const NOW = "2026-09-23T00:00:00.000Z";

function htmlPage(overrides: Partial<PostRecord> & { id: string; slug: string }): PostRecord {
  return { workspaceId: "workspace-local", title: overrides.slug, bodyJson: { type: "doc", content: [] }, bodyFormat: "html", bodyHtml: "",
    status: "published", kind: "page", updatedAt: NOW, version: 1, ...overrides } as PostRecord;
}

async function entrySite(overrides: Record<string, unknown> = {}) {
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const entryRepo = trashAwareEntryRepo();
  const deps = createRouteDeps();
  Object.assign(deps, { contentTypeRepo, entryRepo, ...overrides });
  const { workspaceId } = deps;
  const gadgetType: ContentTypeRecord = { workspaceId, key: "gadget", label: "Gadget", status: "active", version: 1,
    fields: [{ name: "colour", kind: "text", required: false, queryable: false }] };
  await contentTypeRepo.save(gadgetType);
  const entry: EntryRecord = { id: "entry-first", workspaceId, type: "gadget", slug: "first", status: "published", title: "Gadget first",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body of first" }] }] },
    fieldsJson: { ext: { site: { colour: "teal" } } }, publishedAt: NOW, createdAt: NOW, updatedAt: NOW, version: 1 };
  await entryRepo.save(entry);
  return deps;
}

test("a collection entry renders through the theme at its own address, with its own SEO head and comment return address", async (t: TestContext) => {
  const deps = await entrySite();
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<title>[^<]*Gadget first[^<]*<\/title>/);
  assert.match(html, /<link rel="canonical" href="[^"]*\/gadget\/first"/, "the SEO head names the entry's address, not /first");
  assert.match(html, /<meta property="og:url" content="[^"]*\/gadget\/first"/);
  assert.match(html, /name="returnTo" value="\/gadget\/first"/, "the comment form returns to the entry's own address");
  assert.match(html, /Body of first/);
});

const themeOff = (workspaceId: string) => new InMemoryPresentationSettingsRepo({}, { initialRows: [
  { workspaceId, activeThemeId: NO_THEME_ID, updatedAt: NOW } as PresentationSettingsRecord,
] });

test("with the theme switched off, an entry and the home page are complete unstyled pages", async (t: TestContext) => {
  const deps = await entrySite();
  Object.assign(deps, { presentationRepo: themeOff(deps.workspaceId) });
  const baseUrl = await startTestServer(createApp(deps), t);
  const entry = await fetch(`${baseUrl}/gadget/first`);
  const entryHtml = await entry.text();
  assert.equal(entry.status, 200);
  assert.match(entryHtml, /class="site-header"/);
  assert.match(entryHtml, /Body of first/);
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /class="site-header"/);
});

test("with no themes installed at all, an entry address answers the no-themes error", async (t: TestContext) => {
  const deps = await entrySite({ themes: [] });
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  assert.equal(response.status, 500);
  assert.match(await response.text(), /No themes installed/);
});

test("an unpublished or unknown address of a real content type is not found", async (t: TestContext) => {
  const deps = await entrySite();
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/never-written`);
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /Body of first/);
});

test("an override redirect rule claiming an entry's address answers before the entry renders", async (t: TestContext) => {
  const deps = await entrySite();
  const record = {
    id: "entry-redirect", workspaceId: deps.workspaceId, matchType: "exact" as const, fromPattern: "/gadget/first", toTarget: "/elsewhere",
    statusCode: 302 as const, status: "active" as const, override: true, priority: 0, source: "manual" as const,
    createdByPrincipal: "system", createdAt: NOW, updatedAt: NOW, version: 1,
  };
  await deps.redirectRepo.save({ record, revision: { redirectId: record.id, workspaceId: deps.workspaceId, seq: 1, state: record, tombstoned: false, actorId: "system", recordedAt: NOW } });
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`, { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/elsewhere");
});

test("a failure while reading an entry answers safely: a fault hides its cause and a not-found is a plain 404", async (t: TestContext) => {
  const deps = await entrySite();
  const failures = [new Error("boom (entry store)"), new PostNotFoundError("entry vanished")];
  t.mock.method(deps.entryRepo, "findBySlug", async () => { throw failures.shift(); });
  const baseUrl = await startTestServer(createApp(deps), t);
  const fault = await fetch(`${baseUrl}/gadget/first`);
  assert.equal(fault.status, 500);
  assert.doesNotMatch(await fault.text(), /boom/);
  const missing = await fetch(`${baseUrl}/gadget/first`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /404/);
});

const STATIC_THEME = {
  manifest: { id: "assets-diagnostic-theme", name: "Assets Diagnostic Theme", version: "1.0.0", tier: "static", engine: 1, apiVersion: 2, templates: ["posts-default.html"] },
  dir: "/nonexistent/assets-diagnostic-theme", tokens: { "--bg": "#000" }, tokensLight: { "--bg": "#fff" },
  templates: {}, liquidTemplates: {}, handlebarsTemplates: {}, pages: { index: "<html><body><main>home</main></body></html>" }, partials: {},
  css: "", source: "site", status: "valid", errors: [],
} as unknown as DiscoveredTheme;

test("a post whose template is not configured answers the diagnostic page with the site's consent assets folded into its head", async (t: TestContext) => {
  const base = createRouteDeps();
  const probe = '<meta name="diagnostic-consent-probe" content="present">';
  const requests: Array<{ static?: true }> = [];
  const deps = { ...base, themes: [STATIC_THEME],
    postRepo: new InMemoryPostRepo({}, { initialRows: [{ ...htmlPage({ id: "untemplated", slug: "untemplated" }), bodyFormat: "doc", kind: "post", templateChoice: "" } as PostRecord] }) };
  // The consent middleware publishes its assets on the response; this stands in for a site with consent on.
  const outer = express();
  outer.use((_req, res, next) => { res.locals.siteConsentAssets = async (required: { static?: true }) => { requests.push(required); return { head: probe, body: "" }; }; next(); });
  outer.use(createApp(deps));
  const baseUrl = await startTestServer(outer, t);
  const response = await fetch(`${baseUrl}/untemplated`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Template not configured/i);
  assert.ok(html.indexOf(probe) > -1 && html.indexOf(probe) < html.indexOf("</head>"), "the asset head lands inside <head>");
  assert.ok(requests.some(request => request.static === true), "the site was asked for the static-document assets");
});

const EMBED_BY_SLUG = `<div data-embed-config='{"type":"content","slug":"fragment"}'></div>`;
const EMBED_BY_ID = `<div data-embed-config='{"type":"content","id":"fragment-2"}'></div>`;

async function embeddingSite(t: TestContext, overrides: Record<string, unknown> = {}) {
  const base = createRouteDeps();
  const rows: PostRecord[] = [
    htmlPage({ id: "host", slug: "host", bodyHtml: `<main>${EMBED_BY_SLUG}|${EMBED_BY_ID}|<div data-embed-config='{"type":"content","slug":"ghost"}'></div>|<div data-embed-config='{"type":"content","slug":"blank"}'></div></main>` }),
    htmlPage({ id: "fragment-1", slug: "fragment", bodyHtml: "<p>Fragment by slug</p>" }),
    htmlPage({ id: "fragment-2", slug: "fragment-two", bodyHtml: "<p>Fragment by id</p>" }),
    htmlPage({ id: "blank-1", slug: "blank", bodyHtml: null }),
  ];
  const deps = { ...base, postRepo: new InMemoryPostRepo({}, { initialRows: rows }), ...overrides };
  return { baseUrl: await startTestServer(createApp(deps), t) };
}

test("an HTML page splices the HTML of the pages it embeds by slug and by id, and leaves a missing page's marker out", async (t: TestContext) => {
  const { baseUrl } = await embeddingSite(t);
  const response = await fetch(`${baseUrl}/host`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<p>Fragment by slug<\/p>/);
  assert.match(html, /<p>Fragment by id<\/p>/);
  assert.doesNotMatch(html, /"slug":"ghost"/, "an unknown page leaves no raw marker behind");
  assert.doesNotMatch(html, /data-embed-config='\{"type":"content"/, "every resolved marker is inert for a later pass");
});

test("the same embedding works when the host wires no site time zone and no live plugin export reader", async (t: TestContext) => {
  const { baseUrl } = await embeddingSite(t, { siteTimeZone: undefined, pluginExports: undefined });
  const response = await fetch(`${baseUrl}/host`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<p>Fragment by slug<\/p>/);
});

const HOME_THEME = {
  manifest: { id: "home-see-more-theme", name: "Home See More Theme", version: "1.0.0", tier: "static", engine: 1, templates: [] },
  dir: "/nonexistent/home-see-more-theme", tokens: {}, tokensLight: {}, templates: {}, liquidTemplates: {}, handlebarsTemplates: {}, partials: {}, css: "",
  pages: { index: `<html><body><div class="grid" data-jini-see-more data-embed-config='{"type":"post-previews","limit":12}'>fallback card</div></body></html>` },
  source: "site", status: "valid", errors: [],
} as unknown as DiscoveredTheme;

test("a static home with a see-more listing pages its posts 12 at a time through /_more/<key>/<after>", async (t: TestContext) => {
  const base = createRouteDeps();
  const posts = Array.from({ length: 30 }, (_, index) => ({ ...htmlPage({ id: `more-${index}`, slug: `more-${index}`, title: `More ${index}` }), bodyFormat: "doc", kind: "post",
    publishAt: new Date(Date.UTC(2026, 0, 30 - index)).toISOString() }) as PostRecord);
  const baseUrl = await startTestServer(createApp({ ...base, themes: [HOME_THEME], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) }), t);
  const slugsIn = (html: string) => [...html.matchAll(/href="\/(more-\d+)"/g)].map(match => match[1]);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `more-${from + index}`);

  const home = await (await fetch(`${baseUrl}/`)).text();
  assert.deepEqual(slugsIn(home), range(0, 12));
  assert.match(home, /data-jini-more-href="\/_more\/1\/12"/);
  const second = await fetch(`${baseUrl}/_more/1/12`);
  assert.equal(second.status, 200);
  const secondHtml = await second.text();
  assert.deepEqual(slugsIn(secondHtml), range(12, 24));
  assert.match(secondHtml, /data-jini-more-href="\/_more\/1\/24"/);
  assert.doesNotMatch(secondHtml, /<main|data-jini-see-more-script/, "a batch is the items only, not the page");
  const last = await (await fetch(`${baseUrl}/_more/1/24`)).text();
  assert.deepEqual(slugsIn(last), range(24, 30));
  assert.doesNotMatch(last, /data-jini-more/, "the last batch carries no next link");
});

test("an unthemed home answers a see-more batch with the posts after the ones already shown", async (t: TestContext) => {
  const base = createRouteDeps();
  const posts = Array.from({ length: 30 }, (_, index) => ({ ...htmlPage({ id: `plain-${index}`, slug: `plain-${index}`, title: `Plain ${index}` }), bodyFormat: "doc", kind: "post",
    publishAt: new Date(Date.UTC(2026, 0, 30 - index)).toISOString() }) as PostRecord);
  const deps = { ...base, presentationRepo: themeOff(base.workspaceId), postRepo: new InMemoryPostRepo({}, { initialRows: posts }) };
  const baseUrl = await startTestServer(createApp(deps), t);
  const batch = await fetch(`${baseUrl}/_more/1/12`);
  const html = await batch.text();
  assert.equal(batch.status, 200);
  assert.match(html, /href="\/plain-12"/);
  assert.doesNotMatch(html, /href="\/plain-11"/, "posts already shown are not repeated");
});
