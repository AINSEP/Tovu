/**
 * @file A published collection entry has its own page at `/type/slug`: its title and canonical tags,
 * a place in the sitemap, the static export and collection lists, and a 404 while it is a draft or
 * trashed. An address another surface already answers is never taken over.
 */
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { InMemoryContentTypeRepo, type ContentTypeRecord } from "@jini-ai/cms/content-types";
import type { EntryRecord } from "@jini-ai/cms/entries";

import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { entryPublicPath } from "#src/features/entries/public-pages";
import { buildRouteManifest } from "#src/features/site-export/route-manifest";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { finishStaticTierDocument } from "../pages/static-tier.js";

const NOW = "2026-09-23T00:00:00.000Z";

async function composedSite() {
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const entryRepo = trashAwareEntryRepo();
  const deps = createRouteDeps();
  // Assigned, not spread: the composed closures (the export's readers) are bound to this object.
  Object.assign(deps, { contentTypeRepo, entryRepo });
  const { workspaceId } = deps;
  const gadgetType: ContentTypeRecord = {
    workspaceId, key: "gadget", label: "Gadget", status: "active", version: 1,
    fields: [{ name: "colour", kind: "text", required: false, queryable: false }],
  };
  await contentTypeRepo.save(gadgetType);
  const entry = (slug: string, overrides: Partial<EntryRecord> = {}): EntryRecord => ({
    id: `entry-${slug}`, workspaceId, type: "gadget", slug, status: "published", title: `Gadget ${slug}`,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Body of ${slug}` }] }] },
    fieldsJson: { ext: { site: { colour: "teal" } } }, publishedAt: NOW, createdAt: NOW, updatedAt: NOW, version: 1, ...overrides,
  });
  await entryRepo.save(entry("first"));
  await entryRepo.save(entry("unfinished", { status: "draft", publishedAt: null }));
  await entryRepo.save(entry("binned"));
  await entryRepo.saveAny({ ...entry("binned"), deletedAt: NOW });
  return { deps, workspaceId };
}

async function serve(t: TestContext) {
  const site = await composedSite();
  const baseUrl = await startTestServer(createApp(site.deps), t);
  return { ...site, baseUrl };
}

test("a published entry is served at its own address with its title, fields, body and canonical", async (t) => {
  const { baseUrl } = await serve(t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<title>[^<]*Gadget first[^<]*<\/title>/);
  assert.match(html, /<link rel="canonical" href="[^"]*\/gadget\/first"/);
  assert.match(html, /Colour: teal/);
  assert.match(html, /Body of first/);
});

test("a draft, a trashed and an unknown entry address are not found", async (t) => {
  const { baseUrl } = await serve(t);
  for (const slug of ["unfinished", "binned", "never-written"]) {
    const response = await fetch(`${baseUrl}/gadget/${slug}`);
    assert.equal(response.status, 404, slug);
    assert.doesNotMatch(await response.text(), /Body of/);
  }
});

test("built-in and reserved addresses never belong to an entry", () => {
  for (const type of ["post", "page", "admin", "api", "internal", "products"]) {
    assert.equal(entryPublicPath({ type, slug: "first" }), null, type);
  }
  assert.equal(entryPublicPath({ type: "gadget", slug: ".." }), null);
  assert.equal(entryPublicPath({ type: "gadget", slug: "a b" }), "/gadget/a%20b");
});

test("the sitemap and the static export list published entries only", async (t) => {
  const { deps, baseUrl } = await serve(t);
  const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
  assert.match(sitemap, /\/gadget\/first<\/loc>/);
  assert.doesNotMatch(sitemap, /gadget\/(unfinished|binned)/);

  const paths = (await buildRouteManifest(deps)).routes.map((route) => route.path);
  assert.equal(paths.includes("/gadget/first"), true);
  assert.equal(paths.some((path) => path === "/gadget/unfinished" || path === "/gadget/binned"), false);
});

test("a collection list links each entry to its page", async () => {
  const { deps } = await composedSite();
  const marker = `<section data-embed-config='{"type":"collection","typeKey":"gadget"}'><template><a href="{{href}}">{{title}}</a></template>No gadgets</section>`;
  const theme = {
    manifest: { id: "entry-links", name: "Entry Links", version: "1.0.0", tier: "static" as const, engine: 1 as const, templates: [], publishedPages: ["pricing"] },
    dir: "/nonexistent/entry-links", tokens: {}, tokensLight: {}, templates: {}, liquidTemplates: {}, handlebarsTemplates: {},
    pages: { pricing: "<html><body></body></html>" }, partials: {}, css: "", source: "site" as const, status: "valid" as const, errors: [],
  };
  const html = await finishStaticTierDocument({ deps, input: { theme, pageId: "pricing", html: `<html><body><main>${marker}</main></body></html>`, currentPath: "/pricing", staticMenus: undefined } }, {});

  assert.match(html, /<a href="\/gadget\/first">Gadget first<\/a>/);
});
