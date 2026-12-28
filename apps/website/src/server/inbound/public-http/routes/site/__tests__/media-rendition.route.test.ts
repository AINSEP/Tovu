import { createHash } from "node:crypto";
/** Pins public media serving outcomes not covered by the server-level media route suites:
 * featured-image gating, private library documents, and the saved-widget scan's skip rules. */
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createApp, createRouteDeps } from "../../../../../runtime/composition/app.js";
import { startTestServer } from "../../../../../__tests__/helpers/http-test-server.js";
import { registerTransform, uploadMedia } from "@jini-ai/cms/media";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { buildWidgetInstanceFieldsJson } from "@jini-ai/cms/widgets";
import type { EntryListPort } from "@jini-ai/cms/entries";
import express from "express";
import { registerMediaOriginalVideoRoute, registerMediaRenditionRoute } from "../media-rendition.js";

type Deps = ReturnType<typeof createRouteDeps>;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>');

async function boot(t: TestContext) {
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  await registerTransform({ deps: { clock: deps.clock, idGen: deps.idGen, transformRepo: deps.transformDefinitionRepo }, input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
  return { deps, baseUrl };
}

async function upload(deps: Deps, input: { bytes: Uint8Array; filename: string; contentType: string; kind?: "document" }) {
  const { media } = await uploadMedia({
    deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    input: { workspaceId: deps.workspaceId, createdByPrincipal: "user-1", ...input },
  });
  return media;
}

function post(deps: Deps, overrides: Partial<PostRecord> & Pick<PostRecord, "id" | "slug">): PostRecord {
  return { workspaceId: deps.workspaceId, title: "T", bodyJson: { type: "doc", content: [] }, status: "published", kind: "post", bodyFormat: "doc", bodyHtml: null, updatedAt: "2026-10-20T00:00:00.000Z", version: 1, ...overrides };
}

const MEMBERS_ONLY = JSON.stringify({ visibility: "members" });

test("a members-only post's featured image is a 404 private no-store for an anonymous caller", async t => {
  const { deps, baseUrl } = await boot(t);
  const media = await upload(deps, { bytes: PNG, filename: "hero.png", contentType: "image/png" });
  await deps.postRepo.save(post(deps, { id: "p1", slug: "gated", memberAccessJson: MEMBERS_ONLY, featuredMediaId: media.id }));
  const response = await fetch(`${baseUrl}/m/${media.id}/public.v1/hero.webp`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "rendition not found" });
  const legacy = await fetch(`${baseUrl}/m/${media.slug}/original.png`);
  assert.equal(legacy.status, 404);
  assert.equal(legacy.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await legacy.json(), { error: "video rendition not found" });
});

test("a public post's featured image keeps the asset ungated with bare-id revalidation", async t => {
  const { deps, baseUrl } = await boot(t);
  const media = await upload(deps, { bytes: SVG, filename: "hero.svg", contentType: "image/svg+xml" });
  await deps.postRepo.save(post(deps, { id: "p1", slug: "open", featuredMediaId: media.id }));
  await deps.postRepo.save(post(deps, { id: "p2", slug: "gated", memberAccessJson: MEMBERS_ONLY, featuredMediaId: media.id }));
  const response = await fetch(`${baseUrl}/m/${media.id}/public.v1/hero.webp`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=60");
});

test("a library document is never served on the rendition route, even unreferenced", async t => {
  const { deps, baseUrl } = await boot(t);
  const media = await upload(deps, { bytes: new TextEncoder().encode("private"), filename: "plan.md", contentType: "text/markdown", kind: "document" });
  const response = await fetch(`${baseUrl}/m/${media.id}/public.v1/plan.webp`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "rendition not found" });
});

test("a library document is never served on the original route", async t => {
  const { deps, baseUrl } = await boot(t);
  const media = await upload(deps, { bytes: new TextEncoder().encode("private"), filename: "plan.md", contentType: "text/markdown", kind: "document" });
  const response = await fetch(`${baseUrl}/m/${media.id}/original`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "video rendition not found" });
});

/** A members-only post placing saved widget `media-widget`, which shows SVG `shown`. Whether
 *  `shown` is gated tells whether the scan indexed that saved widget's config. */
async function savedWidgetScenario(t: TestContext, payload: { status: "active" | "trash"; malformed?: boolean; placedBy?: string }) {
  const { deps, baseUrl } = await boot(t);
  const shown = await upload(deps, { bytes: SVG, filename: "shown.svg", contentType: "image/svg+xml" });
  const fieldsJson = payload.malformed ? "{}" : buildWidgetInstanceFieldsJson({ payload: { widgetType: "media", status: payload.status, config: { mode: "media", items: [{ slug: shown.slug }], layout: "single" } } });
  const now = "2026-10-20T00:00:00.000Z";
  await deps.entryRepo.save({ id: "media-widget", workspaceId: deps.workspaceId, type: "widget", slug: "member-media", title: "W", status: "draft", bodyJson: null, fieldsJson, publishedAt: null, createdAt: now, updatedAt: now, version: 1 });
  const bodyJson = { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "p", widgetEntryId: payload.placedBy ?? "media-widget" } }] };
  await deps.postRepo.save(post(deps, { id: "p1", slug: "gated", memberAccessJson: MEMBERS_ONLY, bodyJson }));
  return { deps, shown, shownUrl: `${baseUrl}/m/${shown.id}/public.v1/shown.webp` };
}

test("an active saved widget placed in a gated post gates the media it shows", async t => {
  const { shownUrl } = await savedWidgetScenario(t, { status: "active" });
  const response = await fetch(shownUrl);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("a trashed saved widget does not render, so it gates nothing", async t => {
  const { shownUrl } = await savedWidgetScenario(t, { status: "trash" });
  assert.equal((await fetch(shownUrl)).status, 200);
});

test("a malformed saved widget does not render, so it gates nothing", async t => {
  const { shownUrl } = await savedWidgetScenario(t, { status: "active", malformed: true });
  assert.equal((await fetch(shownUrl)).status, 200);
});

test("a soft-deleted saved widget row does not render, so it gates nothing", async t => {
  const { deps, shownUrl } = await savedWidgetScenario(t, { status: "active" });
  // Real SQL repos already hide trashed rows; model a port that returns them with `deletedAt` set.
  const listPort: EntryListPort = deps.entryRepo;
  const original = listPort.listByWorkspace.bind(listPort);
  t.mock.method(deps.entryRepo, "listByWorkspace", async (input: Parameters<typeof original>[0], options?: Parameters<typeof original>[1]) =>
    (await original(input, options)).map(row => ({ ...row, deletedAt: "2026-10-20T00:00:00.000Z" })));
  assert.equal((await fetch(shownUrl)).status, 200);
});

test("a saved widget placed by its slug gates the media it shows", async t => {
  const { shownUrl } = await savedWidgetScenario(t, { status: "active", placedBy: "member-media" });
  assert.equal((await fetch(shownUrl)).status, 404);
});

test("saved widgets are not listed when no live entry places a widget", async t => {
  const { deps, baseUrl } = await boot(t);
  const media = await upload(deps, { bytes: SVG, filename: "a.svg", contentType: "image/svg+xml" });
  await deps.postRepo.save(post(deps, { id: "p1", slug: "plain", memberAccessJson: MEMBERS_ONLY }));
  const listings = t.mock.method(deps.entryRepo, "listByWorkspace");
  assert.equal((await fetch(`${baseUrl}/m/${media.id}/public.v1/a.webp`)).status, 200);
  assert.equal(listings.mock.callCount(), 0);
});

test('private submitted photos deny anonymous originals and renditions by id and slug', async t => {
  const { deps, baseUrl } = await boot(t);
  const { media } = await uploadMedia({ deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore }, input: { workspaceId: deps.workspaceId, createdByPrincipal: 'system', filename: 's-photo.png', bytes: PNG, contentType: 'image/png', access: 'private' } });
  for (const alias of [media.id, media.slug]) for (const suffix of ['original', 'public.v1/photo.webp']) {
    const response = await fetch(`${baseUrl}/m/${alias}/${suffix}`);
    assert.equal(response.status, 404); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
});


test('distinct asset misses share one reference index and content writes invalidate it', async t => {
  const { deps, baseUrl } = await boot(t);
  const first = await upload(deps, { bytes: SVG, filename: 'first.svg', contentType: 'image/svg+xml' });
  const second = await upload(deps, { bytes: SVG, filename: 'second.svg', contentType: 'image/svg+xml' });
  const listings = t.mock.method(deps.postRepo, 'list');
  const url = (id: string) => `${baseUrl}/m/${id}/public.v1/image.webp`;
  assert.equal((await fetch(url(first.id))).status, 200);
  const afterFirst = listings.mock.callCount();
  assert.ok(afterFirst > 0);
  assert.equal((await fetch(url(second.id))).status, 200);
  assert.equal(listings.mock.callCount(), afterFirst, 'a distinct asset miss must not list every post again');
  assert.equal((await fetch(url(second.slug))).status, 200);
  assert.equal(listings.mock.callCount(), afterFirst, 'a slug alias reuses the same index');
  await deps.postRepo.save(post(deps, { id: 'gated-second', slug: 'gated-second', memberAccessJson: MEMBERS_ONLY, featuredMediaId: second.id }));
  assert.equal((await fetch(url(second.id))).status, 404, 'updated gating applies on the next request');
  assert.equal(listings.mock.callCount(), afterFirst + 1);
  assert.equal((await fetch(url(first.id))).status, 200, 'the unrelated asset stays public');
  assert.equal(listings.mock.callCount(), afterFirst + 1);
});

test("G7-9: an uploaded WebVTT captions file is served on the original route as text/vtt, nosniff", async t => {
  const { deps, baseUrl } = await boot(t);
  const cues = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";
  const media = await upload(deps, { bytes: new TextEncoder().encode(cues), filename: "clip-en.vtt", contentType: "text/vtt" });
  const response = await fetch(`${baseUrl}/m/${media.id}/original`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type")?.split(";")[0], "text/vtt");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await response.text(), cues);
});

test("widget reads keep the host's query and saving that repository invalidates access evidence", async t => {
  const { deps, shown, shownUrl } = await savedWidgetScenario(t, { status: "active" });
  const listings = t.mock.method(deps.entryRepo, "listByWorkspace");
  assert.equal((await fetch(shownUrl)).status, 404);
  assert.equal(listings.mock.callCount(), 1);
  assert.deepEqual(listings.mock.calls[0].arguments, [{ workspaceId: deps.workspaceId }, { type: "widget" }]);
  const row = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: "media-widget" });
  assert.ok(row);
  const fieldsJson = buildWidgetInstanceFieldsJson({ payload: { widgetType: "media", status: "trash", config: { mode: "media", items: [{ slug: shown.slug }], layout: "single" } } });
  await deps.entryRepo.save({ ...row, fieldsJson, version: row.version + 1 });
  assert.equal((await fetch(shownUrl)).status, 200, "the widget write must invalidate its previously gated evidence");
  assert.equal(listings.mock.callCount(), 2);
});

test("public media without a widget repository still honors post access and image validators", async t => {
  const deps = createRouteDeps();
  const media = await upload(deps, { bytes: SVG, filename: "without-widgets.svg", contentType: "image/svg+xml" });
  await registerTransform({ deps: { clock: deps.clock, idGen: deps.idGen, transformRepo: deps.transformDefinitionRepo },
    input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
  const bodyJson = { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "placement", widgetEntryId: "unavailable-widget" } }] };
  await deps.postRepo.save(post(deps, { id: "referrer", slug: "referrer", featuredMediaId: media.id, bodyJson }));
  const { entryRepo: _entryRepo, ...withoutWidgets } = deps;
  const app = express();
  registerMediaRenditionRoute({ app, deps: withoutWidgets });
  const baseUrl = await startTestServer(app, t);
  const url = `${baseUrl}/m/${media.id}/public.v1/cosmetic.webp`;
  const first = await fetch(url);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "image/svg+xml");
  assert.equal(first.headers.get("cache-control"), "public, max-age=60");
  assert.equal(await first.text(), new TextDecoder().decode(SVG));
  const etag = first.headers.get("etag");
  assert.equal(typeof etag, "string");
  assert.notEqual(etag, "");
  const revalidated = await fetch(url, { headers: { "if-none-match": etag! } });
  assert.equal(revalidated.status, 304);
  assert.equal((await revalidated.arrayBuffer()).byteLength, 0);

  await deps.postRepo.save(post(deps, { id: "referrer", slug: "referrer", featuredMediaId: media.id,
    bodyJson, version: 2, memberAccessJson: MEMBERS_ONLY }));
  const denied = await fetch(url, { headers: { "if-none-match": etag! } });
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await denied.json(), { error: "rendition not found" });
});

test("public originals without a widget repository preserve captions ranges and reject out-of-bounds ranges", async t => {
  const deps = createRouteDeps();
  const cues = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";
  const media = await upload(deps, { bytes: new TextEncoder().encode(cues), filename: "without-widgets.vtt", contentType: "text/vtt" });
  const { entryRepo: _entryRepo, ...withoutWidgets } = deps;
  const app = express();
  registerMediaOriginalVideoRoute({ app, deps: withoutWidgets });
  const baseUrl = await startTestServer(app, t);
  const url = `${baseUrl}/m/${media.id}/original`;
  const full = await fetch(url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type")?.split(";")[0], "text/vtt");
  assert.equal(full.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await full.text(), cues);
  const partial = await fetch(url, { headers: { range: "bytes=8-13" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 8-13/38");
  assert.equal(partial.headers.get("content-length"), "6");
  assert.equal(await partial.text(), "00:00.");
  const invalid = await fetch(url, { headers: { range: "bytes=38-" } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */38");
  assert.equal((await invalid.arrayBuffer()).byteLength, 0);
});
