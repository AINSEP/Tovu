import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { registerTransform, updateMediaMetadata, uploadMedia } from "../../features/media/index.js";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import type { MemberSessionRecord } from "@jini-ai/user-management/members/types";
import { InMemoryMemberSessionRepo, InMemoryMemberSubscriptionRepo } from "@jini-ai/user-management/members/repo.memory";

/**
 * @file The member/paid gate on `routes/site/media-rendition.ts`'s TWO public routes, exercised
 * against the content shapes the original 2026-09-03 gate never scanned — the 2026-09-05 audit's
 * CRITICAL finding 1 and HIGH finding 2.
 *
 * Sibling to `media-rendition-route.test.ts` (transform route) and
 * `media-original-video-route.test.ts` (video route), which between them already pin the gate's
 * behavior for a `bodyFormat: "doc"` post embedding a ref-based TipTap `image` node. This file
 * covers what those two do NOT: an `"html"`-format Page's `body_html` embed markers (the
 * `data-embed-config` vocabulary `Jini/packages/cms/src/widgets/markers/marker.ts` owns), `kind: "page"` rows, video assets,
 * and the status/cache-header interactions the audit found. Same real-`createApp()`, real-HTTP
 * style both siblings use.
 */
async function withServer(run: (baseUrl: string, deps: ReturnType<typeof createRouteDeps>) => Promise<void>) {
  const deps = createRouteDeps();
  const server = createServer(createApp(deps));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`, deps);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Same `blobRepo`/`assetBlobRepo` field-naming mapping both sibling suites' own `uploadOne`
 *  documents — `uploadMedia`'s deps shape isn't `RouteDeps` verbatim. */
async function uploadOne(deps: ReturnType<typeof createRouteDeps>, bytes: Uint8Array, filename: string, declaredContentType: string) {
  return uploadMedia({
    deps: {
      createHash,
      clock: deps.clock,
      idGen: deps.idGen,
      mediaRepo: deps.mediaRepo,
      blobRepo: deps.assetBlobRepo,
      renditionRepo: deps.assetRenditionRepo,
      blobStore: deps.blobStore,
    },
    input: { workspaceId: deps.workspaceId, bytes, filename, contentType: declaredContentType, createdByPrincipal: "user-1" },
  });
}

/** Same `transformRepo`/`transformDefinitionRepo` mapping `media-rendition-route.test.ts` documents. */
async function registerOne(deps: ReturnType<typeof createRouteDeps>, name: string) {
  return registerTransform({
    deps: { clock: deps.clock, idGen: deps.idGen, transformRepo: deps.transformDefinitionRepo },
    input: { workspaceId: deps.workspaceId, name, params: { format: "webp" }, owner: "core" },
  });
}

function bytesFrom(content: string): Uint8Array {
  return new TextEncoder().encode(content);
}

/** Same minimal `ftyp`/`isom` box `media-original-video-route.test.ts` uses so `sniffContentType`
 *  reports `video/mp4` from the bytes themselves. */
function mp4Bytes(payload: string): Uint8Array {
  const b = new Uint8Array(16 + payload.length);
  b.set(new TextEncoder().encode("ftyp"), 4);
  b.set(new TextEncoder().encode("isom"), 8);
  b.set(new TextEncoder().encode(payload), 16);
  return b;
}

/** Same shape both sibling suites' own `makePost` uses. */
function makePost(overrides: Partial<PostRecord> & Pick<PostRecord, "id" | "slug">, workspaceId: string): PostRecord {
  return {
    workspaceId,
    title: "Untitled",
    bodyJson: { type: "doc", content: [] },
    status: "published",
    kind: "post",
    bodyFormat: "doc",
    bodyHtml: null,
    updatedAt: "2026-09-03T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

/** A ref-based TipTap `image` node — the one `bodyJson` shape the gate's scan has always recognized. */
function imageBody(assetId: string): PostRecord["bodyJson"] {
  return { type: "doc", content: [{ type: "image", attrs: { assetId, transformName: "public" } }] };
}

/** A ref-based TipTap `media` node — same `{assetId, transformName}` ref shape as `imageBody`'s
 *  `image` node, added 2026-09-11 alongside the admin composer's migration off `image` for every
 *  NEW embed (Media button, drag-drop, paste — see `use-post-editor.hooks.ts`'s
 *  `insertContentAt(pos, { type: "media", ... })`). `pages.ts`'s and `resolver-service.ts`'s own
 *  collectors were widened the same day to recognize this node; this file's target,
 *  `media-rendition.ts`'s collector, was not — that gap is this suite's subject below. */
function mediaBody(assetId: string): PostRecord["bodyJson"] {
  return { type: "doc", content: [{ type: "media", attrs: { assetId, transformName: "public" } }] };
}

/** An `"html"`-format Page body embedding `assetId` through the `data-embed-config` marker
 *  vocabulary `Jini/packages/cms/src/widgets/markers/marker.ts` parses and `Jini/packages/cms/src/widgets/resolver-service.ts`'s
 *  `resolveMediaTypeEmbeds` resolves — the ONLY way an `"html"` Page can reference an asset, and
 *  (per `render.ts`'s `renderWidgetMediaImage` -> `renderVideoTag`) the only way ANY entry can
 *  reference a video. Single-quoted attribute so the JSON's own double quotes need no escaping,
 *  exactly as that module's header specifies. */
function htmlEmbedBody(assetId: string): string {
  return `<section><div data-embed-config='{"type":"media","id":"${assetId}"}'></div></section>`;
}

const MEMBERS_ONLY = JSON.stringify({ visibility: "members" });

const RAW_MEMBER_TOKEN = "test-raw-member-session-token-for-media-gating-bypass";
function activeMemberSession(workspaceId: string): MemberSessionRecord {
  return {
    id: "session-media-gating-bypass-test",
    workspaceId,
    memberId: "member-media-gating-bypass-test-1",
    tokenHash: createHash("sha256").update(RAW_MEMBER_TOKEN).digest("hex"),
    createdAt: "2026-09-05T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

// ---------------------------------------------------------------------------
// Audit finding 1 — content shapes the reference scan never saw.
// ---------------------------------------------------------------------------

test("media gate: a VIDEO whose only referrer is a members-only html Page's media embed marker is 404'd for an anonymous caller, and served to an entitled member", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("gated-video-in-html-page"), "gated.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-html-video",
          slug: "gated-html-page-with-video",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const anon = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(anon.status, 404, "a members-only Page's video must not serve to an anonymous caller");
    assert.equal(anon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await anon.json(), { error: "video rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(`${baseUrl}/m/${media.id}/original`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(member.status, 200, "an entitled signed-in member must still get the video");
    assert.equal(member.headers.get("content-type"), "video/mp4");
    assert.deepEqual(new Uint8Array(await member.arrayBuffer()), mp4Bytes("gated-video-in-html-page"));
  });
});

// Regression (2026-09-16) — `57b352e8` taught `resolver-service.ts`'s `parseMediaEmbedRef` to accept a
// `"slug"` key (`ref.id ?? ref.slug`), so `{"type":"media","slug":"…"}` now RENDERS a working
// `<video src="/m/{id}/original">`. This gate's collector read `marker.id` only, so a members-only Page
// using the slug KEY had no referrer at all and the video served to anyone.
test("media gate: a VIDEO referenced by a members-only html Page's media marker via the \"slug\" KEY is 404'd for an anonymous caller, and served to an entitled member", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("gated-video-by-slug-key"), "gated-by-slug.mp4", "video/mp4");
    assert.ok(media.slug, "precondition: an uploaded asset gets a slug");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-html-video-slug-key",
          slug: "gated-html-page-with-video-by-slug-key",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: `<section><div data-embed-config='{"type":"media","slug":"${media.slug}"}'></div></section>`,
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const anon = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(anon.status, 404, "a slug-keyed marker on a members-only Page must gate its video too");
    assert.equal(anon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await anon.json(), { error: "video rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(`${baseUrl}/m/${media.id}/original`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(member.status, 200, "an entitled signed-in member must still get the video");
  });
});

test("media gate: an IMAGE whose only referrer is a members-only html Page's media embed marker is 404'd for an anonymous caller, and served to an entitled member", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("gated-image-in-html-page"), "gated.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-html-image",
          slug: "gated-html-page-with-image",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const url = `${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/hero.webp`;
    const anon = await fetch(url);
    assert.equal(anon.status, 404, "a members-only Page's image must not serve to an anonymous caller");
    assert.equal(anon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await anon.json(), { error: "rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(url, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
    assert.equal(member.status, 200, "an entitled signed-in member must still get the rendition");
    assert.equal(member.headers.get("cache-control"), "private, no-store");
  });
});

test("media gate: a PUBLIC html Page's media embed marker keeps its asset ungated and ordinarily cacheable — the extended scan must not gate what was always meant to be public", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("public-image-in-html-page"), "public.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-html-public", slug: "public-html-page", kind: "page", bodyFormat: "html", bodyHtml: htmlEmbedBody(media.id) },
        deps.workspaceId
      )
    );

    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/p.webp`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  });
});

test("media gate: `kind: \"page\"` was never the gap — a doc-format Page's ref-based image node has always been scanned, because `PostRepoPort.list` is kind-blind", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("gated-doc-page-image"), "docpage.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-doc-page", slug: "gated-doc-page", kind: "page", bodyJson: imageBody(media.id), memberAccessJson: MEMBERS_ONLY },
        deps.workspaceId
      )
    );

    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/dp.webp`);
    assert.equal(res.status, 404, "a members-only doc-format Page gates its media exactly as a members-only post does");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });
});

// ---------------------------------------------------------------------------
// 2026-09-11 — the `image` -> `media` TipTap node migration bypass. The admin composer's Media
// button, drag-drop and paste now insert a generic `media` node for every embed, not `image`, so
// a members-only entry embedding an asset through it must gate exactly like the legacy `image`-node
// case above. Each test below pairs the (already-passing) `image`-node case with the (new) media-node
// case so a regression that broke gating generally, rather than this collector specifically, would
// fail the control too — the suite must not go green just because everything 404s.
// ---------------------------------------------------------------------------

test("media gate: a MEDIA-node ref (not image) in a members-only post's doc body is gated on the transform route exactly like the sibling IMAGE-node ref", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media: imageControl } = await uploadOne(deps, bytesFrom("image-node-control"), "control.png", "image/png");
    const { media: mediaAsset } = await uploadOne(deps, bytesFrom("media-node-bypass"), "bypass.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-image-node-control", slug: "image-node-control", bodyJson: imageBody(imageControl.id), memberAccessJson: MEMBERS_ONLY },
        deps.workspaceId
      )
    );
    await deps.postRepo.save(
      makePost(
        { id: "p-media-node-bypass", slug: "media-node-bypass", bodyJson: mediaBody(mediaAsset.id), memberAccessJson: MEMBERS_ONLY },
        deps.workspaceId
      )
    );

    const controlUrl = `${baseUrl}/m/${imageControl.id}/${definition.name}.v${definition.version}/c.webp`;
    const bypassUrl = `${baseUrl}/m/${mediaAsset.id}/${definition.name}.v${definition.version}/b.webp`;

    const controlAnon = await fetch(controlUrl);
    assert.equal(controlAnon.status, 404, "control: the legacy image-node ref already gates — if this fails, the test setup itself is broken");

    const bypassAnon = await fetch(bypassUrl);
    assert.equal(bypassAnon.status, 404, "the media-node ref must gate identically to the image-node ref — this is the bug this fix closes");
    assert.equal(bypassAnon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await bypassAnon.json(), { error: "rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const controlMember = await fetch(controlUrl, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
    assert.equal(controlMember.status, 200, "control: an entitled member still reads the image-node embed");
    const bypassMember = await fetch(bypassUrl, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
    assert.equal(bypassMember.status, 200, "an entitled member must still be able to read a media-node embed");
  });
});

test("media gate: a MEDIA-node ref to a VIDEO in a members-only post's doc body is gated on the /original route", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("media-node-video-bypass"), "bypass.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        { id: "p-media-node-video-bypass", slug: "media-node-video-bypass", bodyJson: mediaBody(media.id), memberAccessJson: MEMBERS_ONLY },
        deps.workspaceId
      )
    );

    const url = `${baseUrl}/m/${media.id}/original`;
    const anon = await fetch(url);
    assert.equal(anon.status, 404, "a members-only post's media-node video ref must gate on the /original route too");
    assert.equal(anon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await anon.json(), { error: "video rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(url, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
    assert.equal(member.status, 200, "an entitled member must still get the video");
    assert.equal(member.headers.get("content-type"), "video/mp4");
  });
});

// ---------------------------------------------------------------------------
// Audit finding 2 — unpublishing a gated entry as a takedown.
// ---------------------------------------------------------------------------

test("media gate: reverting a published, members-only post to DRAFT does not release its media to the public web with a year-long CDN cache header", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("takedown-bytes"), "takedown.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    const url = `${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/t.webp`;
    const gatedPost = makePost(
      { id: "p-takedown", slug: "takedown-post", memberAccessJson: MEMBERS_ONLY, bodyJson: imageBody(media.id) },
      deps.workspaceId
    );
    await deps.postRepo.save(gatedPost);

    const whilePublished = await fetch(url);
    assert.equal(whilePublished.status, 404, "gated while published");

    await deps.postRepo.save({ ...gatedPost, status: "draft", version: 2 });

    const afterUnpublish = await fetch(url);
    assert.equal(
      afterUnpublish.status,
      404,
      "unpublishing a gated post is a takedown, not a release — its media must not become anonymously fetchable"
    );
    assert.equal(
      afterUnpublish.headers.get("cache-control"),
      "private, no-store",
      "and must never be stamped with the year-long shared/CDN immutable header"
    );
  });
});

test("media gate: an entitled member still reads the media of a gated post that was reverted to draft — the takedown fix gates, it does not blanket-deny", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("takedown-member-bytes"), "takedown2.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-takedown-member", slug: "takedown-post-member", status: "draft", memberAccessJson: MEMBERS_ONLY, bodyJson: imageBody(media.id) },
        deps.workspaceId
      )
    );

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/tm.webp`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });
});

// ---------------------------------------------------------------------------
// Audit finding 4 — the `Cache-Control` existence oracle.
// ---------------------------------------------------------------------------

test("media gate: a gate-denied 404 is byte-for-byte indistinguishable from an unknown-asset 404 — status, body AND Cache-Control", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("oracle-bytes"), "oracle.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-oracle", slug: "oracle-post", memberAccessJson: MEMBERS_ONLY, bodyJson: imageBody(media.id) },
        deps.workspaceId
      )
    );

    const spec = `${definition.name}.v${definition.version}`;
    const gated = await fetch(`${baseUrl}/m/${media.id}/${spec}/o.webp`);
    const unknown = await fetch(`${baseUrl}/m/no-such-asset-id/${spec}/o.webp`);

    assert.equal(gated.status, 404);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await gated.json(), await unknown.json());
    assert.equal(
      gated.headers.get("cache-control"),
      unknown.headers.get("cache-control"),
      "a differing Cache-Control is a free oracle for `this assetId exists and is gated` vs `does not exist`"
    );
  });
});

test("media gate: the same indistinguishability holds on the video route — a gated video's 404 matches a not-a-video 404", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("oracle-video"), "oracle.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-oracle-video",
          slug: "oracle-page-video",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );
    const { media: image } = await uploadOne(deps, bytesFrom("not-a-video"), "still.png", "image/png");

    const gated = await fetch(`${baseUrl}/m/${media.id}/original`);
    const notVideo = await fetch(`${baseUrl}/m/${image.id}/original`);

    assert.equal(gated.status, 404);
    assert.equal(notVideo.status, 404);
    assert.deepEqual(await gated.json(), await notVideo.json());
    assert.equal(gated.headers.get("cache-control"), notVideo.headers.get("cache-control"));
  });
});

// ---------------------------------------------------------------------------
// The fail-closed default for a body this scan cannot read — the guard against
// finding 1 recurring the next time a body format is added.
// ---------------------------------------------------------------------------

/** A `bodyFormat` outside `PostBodyFormat`'s two members, which is what a THIRD format would look
 *  like to this route on the day it lands: `bodyFormat` reaches the gate as a database column
 *  (`repo.sqlite.ts`'s `toRecord`), so a new value is live data here long before any type error
 *  points at `media-rendition.ts`. Cast because that is exactly the gap being exercised. */
const UNKNOWN_BODY_FORMAT = "mdx" as PostRecord["bodyFormat"];

test("media gate: a live GATED entry whose body format this scan cannot read denies an otherwise-unreferenced asset to an anonymous caller, and allows an entitled member", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("unreadable-body-bytes"), "unreadable.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-unknown-format",
          slug: "gated-unknown-format",
          bodyFormat: UNKNOWN_BODY_FORMAT,
          bodyJson: {},
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const url = `${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/u.webp`;
    const anon = await fetch(url);
    assert.equal(anon.status, 404, "an unreadable gated body must fail CLOSED — the scan cannot claim the asset is unreferenced");
    assert.equal(anon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await anon.json(), { error: "rendition not found" });

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(url, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
    assert.equal(member.status, 200, "it gates, it does not blanket-deny");
    assert.equal(member.headers.get("cache-control"), "private, no-store");
  });
});

test("media gate: a PUBLIC entry with an unreadable body format gates nothing — the fail-closed fallback keys off the author's own gating, not off unreadability alone", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("unreadable-public-bytes"), "unreadable-public.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        { id: "p-unknown-format-public", slug: "public-unknown-format", bodyFormat: UNKNOWN_BODY_FORMAT, bodyJson: {} },
        deps.workspaceId
      )
    );

    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/up.webp`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  });
});

test("media gate: a REAL referrer outranks the unreadable-body fallback — an asset embedded in a public post stays public even while a gated unreadable entry exists", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("real-referrer-wins"), "wins.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(makePost({ id: "p-public-referrer", slug: "public-referrer", bodyJson: imageBody(media.id) }, deps.workspaceId));
    await deps.postRepo.save(
      makePost(
        { id: "p-unreadable-bystander", slug: "unreadable-bystander", bodyFormat: UNKNOWN_BODY_FORMAT, bodyJson: {}, memberAccessJson: MEMBERS_ONLY },
        deps.workspaceId
      )
    );

    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/w.webp`);
    assert.equal(res.status, 200, "once the scan has FOUND the entries that embed an asset, an unrelated unreadable entry has no say");
    assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  });
});

test("media gate: an unparseable embed marker in a gated Page does NOT gate unrelated assets — a rejected marker is inert at render time, so it is not a hidden reference", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("inert-marker-bystander"), "inert.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-broken-marker",
          slug: "gated-broken-marker",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: `<div data-embed-config='{"type":"media","id":}'></div>`,
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const res = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/i.webp`);
    assert.equal(
      res.status,
      200,
      "scanHtmlEmbeds/substituteHtmlEmbeds both skip a rejected marker, so it resolves to nothing and serves no asset"
    );
  });
});

// ---------------------------------------------------------------------------
// 2026-09-07 audit claim #2 — the gate keys off the RAW URL identifier while the byte lookup
// resolves an id-OR-slug (`findMediaByIdOrSlug`, added with the editable media slug). Whenever the
// authored reference and the requested identifier are different spellings of the SAME asset, the
// reference scan finds nothing, `gating.length === 0`, and the route serves gated bytes to anyone.
// ---------------------------------------------------------------------------

test("media gate: a members-only VIDEO embedded by id is NOT fetchable anonymously through its slug", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("gated-video-by-slug"), "gated-video-by-slug.mp4", "video/mp4");
    assert.notEqual(media.slug, media.id, "the slug must be a genuinely different spelling for this test to mean anything");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-slug-alias-video",
          slug: "gated-page-video-slug-alias",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const byId = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(byId.status, 404, "control: the id spelling is gated");

    const bySlug = await fetch(`${baseUrl}/m/${media.slug}/original`);
    assert.equal(bySlug.status, 404, "the slug alias must be gated identically — it resolves to the same bytes");
    assert.deepEqual(await bySlug.json(), { error: "video rendition not found" });
  });
});

test("media gate: a members-only IMAGE embedded by id is NOT fetchable anonymously through its slug", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("gated-image-by-slug"), "gated-image-by-slug.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-slug-alias-image",
          slug: "gated-page-image-slug-alias",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const suffix = `${definition.name}.v${definition.version}/hero.webp`;
    assert.equal((await fetch(`${baseUrl}/m/${media.id}/${suffix}`)).status, 404, "control: the id spelling is gated");

    const bySlug = await fetch(`${baseUrl}/m/${media.slug}/${suffix}`);
    assert.equal(bySlug.status, 404, "the slug alias must be gated identically — it resolves to the same bytes");
  });
});

// readable-slugs S2b: a rename must not drop the gate. `resolveAssetAliases` now also folds in
// `listRetiredSlugs`, so an entry authored against a slug that has since been renamed away still
// counts as a referrer for the asset's (unchanged) id.
test("media gate: a members-only entry embedding a RETIRED slug still gates the asset's id URL after the slug is renamed away", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, bytesFrom("retired-slug-gate-bytes"), "retired-gate.png", "image/png");
    const { definition } = await registerOne(deps, "public");
    const retiredSlug = media.slug;
    assert.ok(retiredSlug, "precondition: an uploaded asset gets a slug");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-retired-slug-gate",
          slug: "gated-page-retired-slug",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(retiredSlug),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    await updateMediaMetadata({
      deps: { clock: deps.clock, mediaRepo: deps.mediaRepo },
      input: { workspaceId: deps.workspaceId, id: media.id, slug: "retired-slug-gate-renamed" },
    });

    const byId = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/hero.webp`);
    assert.equal(byId.status, 404, "the retired slug the entry still references must keep gating the id URL after rename");
    assert.equal(byId.headers.get("cache-control"), "private, no-store");

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(`${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/hero.webp`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(member.status, 200, "an entitled member must still read it despite the rename");
  });
});

test("media gate: an asset a members-only entry embeds BY SLUG is gated when requested by its id (the inverse mismatch — the renderer emits the id)", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("slug-authored-embed"), "slug-authored-embed.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-slug-authored",
          slug: "gated-page-slug-authored",
          kind: "page",
          bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.slug),
          memberAccessJson: MEMBERS_ONLY,
        },
        deps.workspaceId
      )
    );

    const byId = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(byId.status, 404, "the id is the spelling the renderer emits into <video src> — it must be gated too");

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(`${baseUrl}/m/${media.id}/original`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(member.status, 200, "an entitled member must still be able to play a slug-authored embed");
  });
});

for (const visibility of ["paid", "tiers"] as const) {
  for (const assetKind of ["image", "video"] as const) {
    test(`media gate: ${visibility} ${assetKind} requires an active matching entitlement`, async () => {
      await withServer(async (baseUrl, deps) => {
        const expectedBytes = assetKind === "video" ? mp4Bytes("subscription-gated-video") : bytesFrom("subscription-gated-image");
        const { media } = await uploadOne(deps, expectedBytes, assetKind === "video" ? "subscription.mp4" : "subscription.png",
          assetKind === "video" ? "video/mp4" : "image/png");
        const { definition } = await registerOne(deps, "public");
        const url = assetKind === "video" ? `${baseUrl}/m/${media.id}/original`
          : `${baseUrl}/m/${media.id}/${definition.name}.v${definition.version}/hero.webp`;
        await deps.postRepo.save(makePost({
          id: "subscription-gated-post", slug: "subscription-gated-post", kind: "page", bodyFormat: "html",
          bodyHtml: htmlEmbedBody(media.id),
          memberAccessJson: JSON.stringify(visibility === "tiers" ? { visibility, tierIds: ["premium-tier"] } : { visibility }),
        }, deps.workspaceId));
        const now = "2026-09-05T00:00:00.000Z";
        for (const [id, type] of [["premium-tier", "paid"], ["other-paid-tier", "paid"], ["free-tier", "free"]] as const) {
          await deps.memberTierRepo.save({ id, workspaceId: deps.workspaceId, name: id, slug: id, type,
            status: "active", visibleInPortal: true, createdAt: now, updatedAt: now, version: 1 });
        }
        const session = activeMemberSession(deps.workspaceId);
        deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [session] });
        for (const scenario of ["unsubscribed", "period-ended", "expired-status", "wrong-tier", "entitled"] as const) {
          deps.memberSubscriptionRepo = new InMemoryMemberSubscriptionRepo();
          if (scenario !== "unsubscribed") {
            await deps.memberSubscriptionRepo.save({ id: "subscription-control", workspaceId: deps.workspaceId,
              memberId: session.memberId,
              tierId: scenario === "wrong-tier" ? (visibility === "paid" ? "free-tier" : "other-paid-tier") : "premium-tier",
              status: scenario === "expired-status" ? "expired" : "active", source: "comp",
              startedAt: now, currentPeriodEnd: scenario === "period-ended" ? "2000-01-01T00:00:00.000Z" : "2099-01-01T00:00:00.000Z",
              createdAt: now, updatedAt: now, version: 1 });
          }
          const response = await fetch(url, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
          assert.equal(response.status, scenario === "entitled" ? 200 : 404, scenario);
          assert.equal(response.headers.get("cache-control"), "private, no-store", scenario);
          if (scenario !== "entitled") {
            assert.deepEqual(await response.json(), { error: assetKind === "video" ? "video rendition not found" : "rendition not found" });
          } else if (assetKind === "video") {
            assert.deepEqual(new Uint8Array(await response.arrayBuffer()), expectedBytes);
          } else {
            assert.ok((await response.arrayBuffer()).byteLength > 0);
          }
        }
      });
    });
  }
}

// mediawidget: the existing public asset gate follows the same slug/content owners as rendering.
for (const shape of ['inline-media', 'raw-html', 'placement', 'saved-widget'] as const) {
  test(`mediawidget gate protects members-only ${shape} slug media from anonymous asset requests`, async () => {
    await withServer(async (baseUrl, deps) => {
      const { media } = await uploadOne(deps, mp4Bytes(`gated-${shape}`), 'member-clip.mp4', 'video/mp4');
      const { buildWidgetInstanceFieldsJson } = await import('@jini-ai/cms/widgets');
      const now = '2026-10-10T00:00:00.000Z';
      await deps.entryRepo.save({ id: 'media-widget', workspaceId: deps.workspaceId, type: 'widget', slug: 'member-media', title: 'Member media', status: 'draft', bodyJson: null, fieldsJson: buildWidgetInstanceFieldsJson({ payload: { widgetType: 'media', status: 'active', config: { mode: 'media', items: [{ slug: media.slug }], layout: 'single' } } }), publishedAt: null, createdAt: now, updatedAt: now, version: 1 });
      const bodyHtml = shape === 'inline-media' ? `<div data-embed-config='${JSON.stringify({ type: 'media', content: { items: [{ slug: media.slug }] } })}'></div>`
        : `<div data-embed-config='${JSON.stringify({ type: 'media', content: { mode: 'html', html: `<video data-media-slug="${media.slug}" controls></video>` } })}'></div>`;
      const bodyJson = { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { placementId: 'p', widgetEntryId: 'media-widget', ...(shape === 'placement' ? { content: { items: [{ slug: media.slug }] } } : {}) } }] };
      await deps.postRepo.save(makePost({ id: `post-${shape}`, slug: `post-${shape}`, memberAccessJson: MEMBERS_ONLY, ...(shape === 'inline-media' || shape === 'raw-html' ? { kind: 'page', bodyFormat: 'html', bodyHtml } : { bodyJson }) }, deps.workspaceId));
      const anonymous = await fetch(`${baseUrl}/m/${media.slug}/original`);
      assert.equal(anonymous.status, 404);
      assert.equal(anonymous.headers.get('cache-control'), 'private, no-store');
      deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
      const member = await fetch(`${baseUrl}/m/${media.slug}/original`, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
      assert.equal(member.status, 200);
      assert.deepEqual(new Uint8Array(await member.arrayBuffer()), mp4Bytes(`gated-${shape}`));
    });
  });
}


test("mediawidget audio uses the existing gated, sniffed, range-capable original endpoint", async () => {
  await withServer(async (baseUrl, deps) => {
    const bytes = new Uint8Array(24); bytes.set(bytesFrom("RIFF"), 0); bytes.set(bytesFrom("WAVE"), 8);
    const { media } = await uploadOne(deps, bytes, "sound.wav", "audio/wav");
    await deps.postRepo.save(makePost({ id: "audio-page", slug: "audio-page", bodyFormat: "html", bodyHtml: `<audio data-media-slug="${media.slug}"></audio>`, memberAccessJson: MEMBERS_ONLY }, deps.workspaceId));
    const anonymous = await fetch(`${baseUrl}/m/${media.slug}/original`);
    assert.equal(anonymous.status, 404);
    assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const member = await fetch(`${baseUrl}/m/${media.slug}/original`, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}`, range: "bytes=0-11" } });
    assert.equal(member.status, 206);
    assert.equal(member.headers.get("content-type"), "audio/wav");
    assert.equal(member.headers.get("content-range"), "bytes 0-11/24");
    assert.deepEqual(new Uint8Array(await member.arrayBuffer()), bytes.slice(0, 12));
  });
});

// A saved widget that is deleted, trashed or unparseable never renders, so it cannot carry a gate.
for (const variant of ['deleted', 'trashed', 'malformed'] as const) {
  test(`mediawidget gate ignores a ${variant} saved widget: its media stays public`, async () => {
    await withServer(async (baseUrl, deps) => {
      const { media } = await uploadOne(deps, mp4Bytes(`inert-${variant}`), 'inert-clip.mp4', 'video/mp4');
      const { buildWidgetInstanceFieldsJson } = await import('@jini-ai/cms/widgets');
      const now = '2026-10-10T00:00:00.000Z';
      const fieldsJson = variant === 'malformed' ? '{not json'
        : buildWidgetInstanceFieldsJson({ payload: { widgetType: 'media', status: variant === 'trashed' ? 'trash' : 'active', config: { mode: 'media', items: [{ slug: media.slug }], layout: 'single' } } });
      await deps.entryRepo.save({ id: 'inert-widget', workspaceId: deps.workspaceId, type: 'widget', slug: 'inert-media', title: 'Inert media', status: 'draft', bodyJson: null, fieldsJson, publishedAt: null, createdAt: now, updatedAt: now, version: 1, ...(variant === 'deleted' ? { deletedAt: now } : {}) });
      const bodyJson = { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { placementId: 'p', widgetEntryId: 'inert-widget' } }] };
      await deps.postRepo.save(makePost({ id: `post-inert-${variant}`, slug: `post-inert-${variant}`, memberAccessJson: MEMBERS_ONLY, bodyJson }, deps.workspaceId));
      const anonymous = await fetch(`${baseUrl}/m/${media.slug}/original`);
      assert.equal(anonymous.status, 200, variant);
      assert.deepEqual(new Uint8Array(await anonymous.arrayBuffer()), mp4Bytes(`inert-${variant}`));
    });
  });
}

test("media gate: a members-only post's featured image is gated with it, even with no body reference", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("featured-only"), "featured-clip.mp4", "video/mp4");
    await deps.postRepo.save(makePost({ id: "post-featured-only", slug: "post-featured-only", memberAccessJson: MEMBERS_ONLY, featuredMediaId: media.id }, deps.workspaceId));
    const anonymous = await fetch(`${baseUrl}/m/${media.slug}/original`);
    assert.equal(anonymous.status, 404);
    assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
  });
});
