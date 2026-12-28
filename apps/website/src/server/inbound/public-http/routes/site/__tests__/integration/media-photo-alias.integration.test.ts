/** Old `/original` photo links serve the public rendition; other assets keep their own route. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { uploadMedia } from "@jini-ai/cms/media";

import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

import { MP4, PNG, assertNotFound, photoAliasSite } from "../support/photo-alias-fixture.js";

test("both old photo link shapes serve the same bytes as the public rendition", async t => {
  const { upload, get } = await photoAliasSite(t);
  const media = await upload(PNG, "hero.png", "image/png");
  const current = await get(`/m/${media.id}/public.v1/hero.webp`);
  assert.equal(current.status, 200);
  const bytes = new Uint8Array(await current.arrayBuffer());
  for (const path of [`/m/${media.id}/original`, `/m/${media.slug}/original`, `/m/${media.id}/original.v1/hero.png`]) {
    const old = await get(path);
    assert.equal(old.status, 200, path);
    assert.equal(old.headers.get("content-type"), current.headers.get("content-type"), path);
    assert.deepEqual(new Uint8Array(await old.arrayBuffer()), bytes, path);
  }
});

test("a video keeps its original route and is not a photo alias", async t => {
  const { upload, get } = await photoAliasSite(t);
  const media = await upload(MP4, "clip.mp4", "video/mp4");
  const original = await get(`/m/${media.id}/original`);
  assert.equal(original.status, 200);
  assert.equal(original.headers.get("content-type"), "video/mp4");
  await assertNotFound(await get(`/m/${media.id}/original.v1/clip.jpg`), "rendition not found");
});

test("an old photo link on a site with no public transform is a 404 in each route's own words", async t => {
  const { upload, get } = await photoAliasSite(t, { publicTransform: false });
  const media = await upload(PNG, "hero.png", "image/png");
  await assertNotFound(await get(`/m/${media.id}/original`), "video rendition not found");
  await assertNotFound(await get(`/m/${media.id}/original.v1/hero.png`), "rendition not found");
});

test("an old photo link is served by a host with no content store", async t => {
  const { upload, get } = await photoAliasSite(t, { contentStore: false });
  const media = await upload(PNG, "hero.png", "image/png");
  assert.equal((await get(`/m/${media.id}/original`)).status, 200);
});

test("the separately registered routes revalidate, serve ranges and report a trashed video as gone", async t => {
  const { upload, get, trash } = await photoAliasSite(t, { separately: true });
  const photo = await upload(PNG, "hero.png", "image/png");
  const etag = (await get(`/m/${photo.id}/original`)).headers.get("etag");
  assert.ok(etag);
  assert.equal((await get(`/m/${photo.id}/original`, { "If-None-Match": etag })).status, 304);
  const video = await upload(MP4, "clip.mp4", "video/mp4");
  assert.equal((await get(`/m/${video.id}/original`, { Range: "bytes=0-3" })).status, 206);
  await trash(video.id);
  assert.equal((await get(`/m/${video.id}/original`)).status, 410);
});

test("an old photo link does not release a members-only post's image", async t => {
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  const { media } = await uploadMedia({
    deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    input: { workspaceId: deps.workspaceId, createdByPrincipal: "owner", bytes: PNG, filename: "hero.png", contentType: "image/png" },
  });
  await deps.postRepo.save({ workspaceId: deps.workspaceId, id: "p1", slug: "gated", title: "T", bodyJson: { type: "doc", content: [] }, status: "published",
    kind: "post", bodyFormat: "doc", bodyHtml: null, updatedAt: "2026-10-20T00:00:00.000Z", version: 1,
    memberAccessJson: JSON.stringify({ visibility: "members" }), featuredMediaId: media.id });
  const old = await fetch(`${baseUrl}/m/${media.id}/original`);
  assert.equal(old.headers.get("cache-control"), "private, no-store");
  await assertNotFound(old, "video rendition not found");
});
