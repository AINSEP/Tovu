import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import express from "express";
import { InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";
import { registerTransform, replaceMediaFile, trashMedia, uploadMedia } from "@jini-ai/cms/media";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqliteMediaRepo, SqliteAssetBlobRepo, SqliteAssetRenditionRepo, SqliteMediaContentTypeStore } from "#src/platform/db/sqlite/media-repo.sqlite";
import { resolveMediaPublicUrls } from "#src/features/media/public-urls";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { registerMediaOriginalVideoRoute, registerMediaRenditionRoute } from "../../media-rendition.js";

async function seedMedia(t: test.TestContext) {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  const deps = createRouteDeps();
  Object.assign(deps, { mediaRepo: new SqliteMediaRepo({ store: db }), assetBlobRepo: new SqliteAssetBlobRepo({ store: db }),
    assetRenditionRepo: new SqliteAssetRenditionRepo({ store: db }), mediaContentTypeStore: new SqliteMediaContentTypeStore({ store: db }) });
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>');
  const { media } = await uploadMedia({ deps: { ...deps, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo },
    input: { workspaceId: deps.workspaceId, bytes, filename: "cover.svg", contentType: "image/svg+xml", createdByPrincipal: "owner" } });
  await deps.mediaContentTypeStore.set({ workspaceId: deps.workspaceId, sha256: media.source.sha256, contentType: "image/svg+xml" });
  await registerTransform({ deps: { ...deps, transformRepo: deps.transformDefinitionRepo },
    input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
  return { deps, media };
}

async function fixture(t: test.TestContext) {
  const { deps, media } = await seedMedia(t);
  const baseUrl = await startTestServer(createApp(deps), t);
  return { deps, media, baseUrl, url: `${baseUrl}/m/${media.id}/public.v1/image.webp` };
}

test("authored media URLs revalidate on reuse and return replaced bytes under their original version", async t => {
  const { deps, media, baseUrl, url } = await fixture(t);
  const contentVersion = media.source.sha256.slice(0, 12);
  const renditionUrls = [
    `${url}?v=${contentVersion}`,
    `${baseUrl}/m/${media.slug}/public.v1/image.webp?v=${contentVersion}`,
  ];
  const cached = await Promise.all(renditionUrls.map(async authoredUrl => {
    const before = await fetch(authoredUrl);
    assert.equal(before.status, 200);
    assert.equal(before.headers.get("cache-control"), "public, max-age=60");
    const etag = before.headers.get("etag")!;
    assert.match(etag, /^"[^"\r\n]+"$/);
    return { authoredUrl, etag, body: await before.text() };
  }));
  const originalUrl = `${baseUrl}${(await resolveMediaPublicUrls({ deps, assets: [media] })).get(media.id)}`;
  const originalBefore = await fetch(originalUrl);
  assert.equal(originalBefore.status, 200);
  assert.equal(originalBefore.headers.get("cache-control"), "private, no-store");
  const originalBody = await originalBefore.text();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="7"/></svg>');
  await replaceMediaFile({ deps, media, bytes, contentType: "image/svg+xml", principalId: "owner" });
  for (const { authoredUrl, etag, body } of cached) {
    const after = await fetch(authoredUrl, { cache: "no-cache", headers: { "If-None-Match": etag } });
    assert.equal(after.status, 200);
    assert.equal(after.headers.get("cache-control"), "public, max-age=60");
    const newEtag = after.headers.get("etag")!;
    assert.notEqual(newEtag, etag);
    const replacementBody = await after.text();
    assert.notEqual(replacementBody, body);
    assert.match(replacementBody, /<circle r="7"/);
    const unchanged = await fetch(authoredUrl, { cache: "no-cache", headers: { "If-None-Match": newEtag } });
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get("cache-control"), "public, max-age=60");
    assert.equal(unchanged.headers.get("etag"), newEtag);
    assert.equal(await unchanged.text(), "");
  }
  const originalAfter = await fetch(originalUrl);
  assert.equal(originalAfter.status, 200);
  assert.equal(originalAfter.headers.get("cache-control"), "private, no-store");
  const replacedOriginalBody = await originalAfter.text();
  assert.notEqual(replacedOriginalBody, originalBody);
  assert.match(replacedOriginalBody, /<circle r="7"/);
});

// Guards immediate bare-id revalidation and the response's SHA/rendition ETag writer.
test("replacing bytes keeps a bare id revalidating, changes its strong ETag and serves the new body", async t => {
  const { deps, media, url } = await fixture(t);
  const before = await fetch(url);
  assert.equal(before.status, 200);
  assert.equal(before.headers.get("cache-control"), "public, max-age=60");
  const oldEtag = before.headers.get("etag")!;
  assert.match(oldEtag, /^"[^"\r\n]+"$/);
  const oldBody = await before.text();
  const oldPublicUrl = (await resolveMediaPublicUrls({ deps, assets: [media] })).get(media.id);
  assert.equal(oldPublicUrl, `/m/${media.slug}/original.svg?v=${media.source.sha256.slice(0, 12)}`);
  const replacement = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
  const saved = await replaceMediaFile({ deps, media, bytes: replacement, contentType: "image/svg+xml", principalId: "owner" });
  assert.ok(saved);
  assert.notEqual(saved.source.sha256, media.source.sha256);
  const newPublicUrl = (await resolveMediaPublicUrls({ deps, assets: [saved] })).get(saved.id);
  assert.equal(newPublicUrl, `/m/${saved.slug}/original.svg?v=${saved.source.sha256.slice(0, 12)}`);
  assert.notEqual(newPublicUrl, oldPublicUrl);
  const after = await fetch(url, { cache: "no-cache", headers: { "If-None-Match": oldEtag } });
  assert.equal(after.status, 200);
  assert.equal(after.headers.get("cache-control"), "public, max-age=60");
  assert.notEqual(after.headers.get("etag"), oldEtag);
  const newBody = await after.text();
  assert.notEqual(newBody, oldBody);
  assert.match(newBody, /<circle r="4"/);
  const unchanged = await fetch(url, { cache: "no-cache", headers: { "If-None-Match": after.headers.get("etag")! } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("etag"), after.headers.get("etag"));
  assert.equal(unchanged.headers.get("cache-control"), "public, max-age=60");
  assert.equal(await unchanged.text(), "");
  const stale = await fetch(`${url}?v=${media.source.sha256.slice(0, 12)}`);
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get("cache-control"), "public, max-age=60");
});

// All live-source URL spellings must revalidate, while retaining Express's conditional GET handling.
test("current and stale id versions and slugs all revalidate while preserving validators", async t => {
  const { media, url, baseUrl } = await fixture(t);
  for (const [tail, expected] of [[`?v=${media.source.sha256.slice(0, 12)}`, "public, max-age=60"],
    ["?v=obsolete", "public, max-age=60"], ["?v=", "public, max-age=60"],
    [`?v=${media.source.sha256.slice(0, 12)}&v=${media.source.sha256.slice(0, 12)}`, "public, max-age=60"]]) {
    const response = await fetch(url + tail);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), expected);
  }
  const slugUrl = `${baseUrl}/m/${media.slug}/public.v1/image.webp?v=${media.source.sha256.slice(0, 12)}`;
  const response = await fetch(slugUrl);
  assert.equal(response.headers.get("cache-control"), "public, max-age=60");
  const conditional = await fetch(slugUrl, { cache: "no-cache", headers: { "If-None-Match": `"other", W/${response.headers.get("etag")}` } });
  assert.equal(conditional.status, 304);
  assert.equal(await conditional.text(), "");
});

// Guards access.gated precedence and the mounted media 404: a validator must not bypass authorization.
test("a current version and matching validator never bypass a members-only gate", async t => {
  const { deps, media, url } = await fixture(t);
  const publicResponse = await fetch(url);
  const etag = publicResponse.headers.get("etag")!;
  await deps.postRepo.save({ id: "members", workspaceId: deps.workspaceId, slug: "members", title: "Members",
    status: "published", kind: "post", bodyFormat: "doc", bodyHtml: null, updatedAt: media.updatedAt, version: 1,
    bodyJson: { type: "doc", content: [{ type: "image", attrs: { assetId: media.id, transformName: "public" } }] },
    memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const denied = await fetch(`${url}?v=${media.source.sha256.slice(0, 12)}`, { cache: "no-cache", headers: { "If-None-Match": etag } });
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await denied.json(), { error: "rendition not found" });
  const token = "media-cache-member";
  deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [{ id: "cache-session", workspaceId: deps.workspaceId,
    memberId: "member", tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: media.createdAt,
    expiresAt: "2099-01-01T00:00:00.000Z" }] });
  const allowed = await fetch(`${url}?v=${media.source.sha256.slice(0, 12)}`, { headers: { cookie: `tovu_member_session=${token}` } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
});

test("standalone media routes serve rendition validators and original byte ranges", async t => {
  const { deps, media } = await seedMedia(t);
  const app = express();
  registerMediaRenditionRoute({ app, deps });
  registerMediaOriginalVideoRoute({ app, deps });
  const baseUrl = await startTestServer(app, t);
  const renditionUrl = `${baseUrl}/m/${media.id}/public.v1/cover.webp`;
  const originalUrl = `${baseUrl}/m/${media.slug}/original.svg`;

  const rendition = await fetch(renditionUrl);
  assert.equal(rendition.status, 200);
  assert.equal(rendition.headers.get("content-type"), "image/svg+xml");
  const etag = rendition.headers.get("etag");
  assert.ok(etag, "the media response supplies an ETag before replacement");
  assert.match(await rendition.text(), /<path d="M0 0h10v10z"/);
  const unchanged = await fetch(renditionUrl, { cache: "no-cache", headers: { "If-None-Match": etag } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("etag"), etag);
  assert.equal(await unchanged.text(), "");

  const partial = await fetch(originalUrl, { headers: { Range: "bytes=0-3" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("cache-control"), "private, no-store");
  assert.match(partial.headers.get("content-range") ?? "", /^bytes 0-3\/\d+$/);
  assert.equal(await partial.text(), "<svg");
});

test("a previously readable original becomes an empty, uncacheable 410 after trashing", async t => {
  const { deps, media, baseUrl } = await fixture(t);
  const url = `${baseUrl}/m/${media.id}/original`;
  const before = await fetch(url);
  assert.equal(before.status, 200);
  assert.match(await before.text(), /^<svg/);

  await trashMedia({ deps, input: { workspaceId: deps.workspaceId, id: media.id } });

  const after = await fetch(url);
  assert.equal(after.status, 410);
  assert.equal(after.headers.get("cache-control"), "no-store");
  assert.equal(await after.text(), "");
});
