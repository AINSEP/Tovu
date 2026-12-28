import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import sharp from "sharp";
import { SharpImageTransformer } from "@jini-ai/cms/media/node";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { registerTransform, trashMedia, uploadMedia } from "@jini-ai/cms/media";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import type { MemberSessionRecord } from "@jini-ai/user-management/members/types";
import { InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";

/**
 * @file Route-level tests for the new public, unauthenticated `GET /m/{assetId}/original` route
 * (video/embed capability, 2026-08-24) — `routes/site/media-rendition.ts`'s
 * `registerMediaOriginalVideoRoute`. Mirrors `media-rendition-route.test.ts`'s own real-`createApp()`,
 * real-HTTP style.
 *
 * Proves the two properties this route exists for: (1) a video asset serves byte-identical to how
 * it was uploaded, with a sniffed (not client-declared) `Content-Type` and `Range` support for
 * seeking — the SAME machinery `routes/admin/media/original.ts`'s authenticated route already
 * proved, reused rather than reimplemented; (2) a non-video asset never serves its raw bytes
 * through this route — it stays 404, so an image's only public URL remains the sanitizing transform
 * route. Legacy photo links are the one refinement: they serve the same processed copy as the
 * public transform. Other non-video assets stay unavailable through this route, so a
 * photo's only public response remains the sanitizing transform and the raw upload stays private.
 */
async function withServer(run: (baseUrl: string, deps: ReturnType<typeof createRouteDeps>) => Promise<void>) {
  const deps = createRouteDeps();
  const server = createServer(createApp(deps));
  server.listen(0);
  await once(server, "listening");
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`, deps);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Same `blobRepo`/`assetBlobRepo` field-naming mapping `media-rendition-route.test.ts`'s own
 *  `uploadOne` documents — `uploadMedia`'s deps shape isn't `RouteDeps` verbatim. */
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
    input: {
      workspaceId: deps.workspaceId,
      bytes,
      filename,
      contentType: declaredContentType,
      createdByPrincipal: "user-1",
    },
  });
}

function mp4Bytes(payload: string): Uint8Array {
  const b = new Uint8Array(16 + payload.length);
  b.set(new TextEncoder().encode("ftyp"), 4);
  b.set(new TextEncoder().encode("isom"), 8);
  b.set(new TextEncoder().encode(payload), 16);
  return b;
}

test("public SVG originals have image/svg+xml, nosniff and CSP, including legacy unsanitized blobs and ranges", async () => {
  await withServer(async (baseUrl, deps) => {
    const raw = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><foreignObject/><path d="M0 0h10v10z"/></svg>');
    const { media } = await uploadOne(deps, raw, "logo.svg", "image/svg+xml");
    const blob = await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256: media.source.sha256 });
    assert.ok(blob);
    // Bypass ingest deliberately to exercise the legacy-data serving boundary.
    const originalGet = deps.blobStore.get.bind(deps.blobStore);
    deps.blobStore.get = async (input) => input.storageKey === blob.storageKey ? raw : originalGet(input);
    for (const url of [media.id, media.slug].flatMap(key => [`${baseUrl}/m/${key}/original`, `${baseUrl}/m/${key}/original.svg`])) {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/svg+xml");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      assert.equal(response.headers.get("content-disposition"), null);
      const clean = await response.text();
      assert.doesNotMatch(clean, /script|onload|foreignObject|alert/);
      assert.match(clean, /viewBox="0 0 10 10"/);
      const partial = await fetch(url, { headers: { Range: "bytes=0-9" } });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-type"), "image/svg+xml");
      assert.equal(partial.headers.get("x-content-type-options"), "nosniff");
      assert.equal(partial.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      assert.equal(await partial.text(), clean.slice(0, 10));
    }
    await trashMedia({ deps: { clock: deps.clock, mediaRepo: deps.mediaRepo }, input: { workspaceId: deps.workspaceId, id: media.id } });
    assert.equal((await fetch(`${baseUrl}/m/${media.id}/original`)).status, 410);
  });
});

/** Same shape `content-post-get-by-slug.test.ts`'s own `makePost` uses. */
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

/** Embeds `assetId` as a ref-based TipTap `image` node — the one shape
 *  `media-rendition.ts`'s own `collectImageAssetIds` walk recognizes. */
function imageBody(assetId: string): PostRecord["bodyJson"] {
  return { type: "doc", content: [{ type: "image", attrs: { assetId } }] };
}

const RAW_MEMBER_TOKEN = "test-raw-member-session-token-for-media-original-gating";
function activeMemberSession(workspaceId: string): MemberSessionRecord {
  return {
    id: "session-media-original-gating-test",
    workspaceId,
    memberId: "member-media-original-gating-test-1",
    tokenHash: createHash("sha256").update(RAW_MEMBER_TOKEN).digest("hex"),
    createdAt: "2026-09-03T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

test("media original video route: a real mp4 serves 200 with the sniffed video content type and the exact uploaded bytes", async () => {
  await withServer(async (baseUrl, deps) => {
    const bytes = mp4Bytes("hero-clip-bytes");
    const { media } = await uploadOne(deps, bytes, "hero.mp4", "video/mp4");

    const res = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-disposition"), null, "video is never forced to download");
    const body = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(body, bytes);
    const extended = await fetch(`${baseUrl}/m/${media.id}/original.mp4`);
    assert.equal(extended.status, 200);
    for (const name of ["content-type", "cache-control", "x-content-type-options", "accept-ranges", "content-disposition"]) {
      assert.equal(extended.headers.get(name), res.headers.get(name), name);
    }
    assert.deepEqual(new Uint8Array(await extended.arrayBuffer()), bytes);
  });
});

test("media original video route: a wholly unexpected error (e.g. a blob-store read failure after the gate/lookup already succeeded) is an opaque 500 'internal error', this route's own catch block distinct from the rendition route's", async () => {
  await withServer(async (baseUrl, deps) => {
    const bytes = mp4Bytes("crash-on-read-bytes");
    const { media } = await uploadOne(deps, bytes, "crash.mp4", "video/mp4");

    deps.blobStore.get = async () => {
      throw new Error("some internal wiring detail that must never reach the response body");
    };

    const res = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "internal error" });
  });
});

test("media original video route: Range requests are honored — a <video> tag can seek without buffering the whole file", async () => {
  await withServer(async (baseUrl, deps) => {
    const bytes = mp4Bytes("0123456789ABCDEFGHIJ");
    const { media } = await uploadOne(deps, bytes, "seekable.mp4", "video/mp4");

    const res = await fetch(`${baseUrl}/m/${media.id}/original`, { headers: { Range: "bytes=0-4" } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), `bytes 0-4/${bytes.byteLength}`);
    const slice = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(slice, bytes.subarray(0, 5));
    for (const [range, start] of [["bytes=-5", bytes.byteLength - 5], ["bytes=5-", 5]] as const) {
      const partial = await fetch(`${baseUrl}/m/${media.id}/original`, { headers: { Range: range } });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-range"), `bytes ${start}-${bytes.byteLength - 1}/${bytes.byteLength}`);
      assert.equal(partial.headers.get("content-length"), String(bytes.byteLength - start));
      assert.equal(partial.headers.get("accept-ranges"), "bytes");
      assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), bytes.subarray(start));
    }
    const unsatisfiable = await fetch(`${baseUrl}/m/${media.id}/original`, { headers: { Range: `bytes=${bytes.byteLength}-` } });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers.get("content-range"), `bytes */${bytes.byteLength}`);
    assert.equal((await unsatisfiable.arrayBuffer()).byteLength, 0);
  });
});

test("legacy photo URLs return a decodable copy without the upload or its EXIF", async () => {
  await withServer(async (baseUrl, deps) => {
    const source = await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } })
      .jpeg().withExif({ IFD0: { Make: "Private camera" } }).toBuffer();
    assert.ok((await sharp(source).metadata()).exif, "the source fixture must have metadata for the route to remove");
    const { media } = await uploadOne(deps, source, "hero.jpg", "image/jpeg");
    const transformDeps = { transformRepo: deps.transformDefinitionRepo, clock: deps.clock, idGen: deps.idGen };
    await registerTransform({ deps: transformDeps, input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
    // A legacy registry can contain a definition that makes the upload's passthrough row addressable.
    await registerTransform({ deps: transformDeps, input: { workspaceId: deps.workspaceId, name: "original", params: { format: "jpeg" }, owner: "core" } });
    deps.imageTransformer = new SharpImageTransformer();
    const urls = [`/m/${media.id}/original`, `/m/${media.slug}/original.jpg`, `/m/${media.id}/original.v1/hero.jpg`];
    for (const alias of urls) {
      const response = await fetch(baseUrl + alias);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/webp");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.notDeepEqual(bytes, source);
      const { width, height, exif } = await sharp(bytes).metadata();
      assert.deepEqual({ width, height, exif }, { width: 12, height: 8, exif: undefined });
    }
    const denied = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/media/${media.id}/original`);
    assert.equal(denied.status, 401);
  });
});

test("media original video route: a trashed video asset responds 410, mirroring the rendition route's gone mapping", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("goner"), "goner.mp4", "video/mp4");
    await trashMedia({ deps: { clock: deps.clock, mediaRepo: deps.mediaRepo }, input: { workspaceId: deps.workspaceId, id: media.id } });

    const res = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(res.status, 410);
  });
});

test("media original video route: an unknown assetId 404s byte-for-byte like the gate-denied 404 above it — status, Cache-Control AND body (2026-09-23 existence-oracle close, S2b)", async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/m/does-not-exist/original`);
    assert.equal(res.status, 404);
    assert.equal(
      res.headers.get("cache-control"),
      "private, no-store",
      "an unreadable Cache-Control here would tell a caller 'unknown asset' apart from 'gated asset' — see media-rendition-gating-bypass.test.ts's oracle suite"
    );
    assert.deepEqual(await res.json(), { error: "video rendition not found" });
  });
});

test("media original video route: an anonymous caller is 404'd for a video whose ONLY referencing post is members-only, and an entitled signed-in member still gets it (ADR-030 §4, 2026-09-03 sweep)", async () => {
  await withServer(async (baseUrl, deps) => {
    const bytes = mp4Bytes("gated-clip-bytes");
    const { media } = await uploadOne(deps, bytes, "gated-hero.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        { id: "p-gated-video", slug: "gated-video-post", memberAccessJson: JSON.stringify({ visibility: "members" }), bodyJson: imageBody(media.id) },
        deps.workspaceId
      )
    );

    const anonRes = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(anonRes.status, 404, "an anonymous caller must not read video embedded only in a members-only post");
    assert.equal(anonRes.headers.get("cache-control"), "private, no-store", "a per-viewer denial must never be shared-cached");
    const anonBody = (await anonRes.json()) as { error: string };
    assert.equal(anonBody.error, "video rendition not found", "must be indistinguishable from a non-video/unknown asset");
    const extendedAnon = await fetch(`${baseUrl}/m/${media.id}/original.mp4`);
    assert.equal(extendedAnon.status, 404);
    assert.equal(extendedAnon.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await extendedAnon.json(), anonBody);

    deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession(deps.workspaceId)] });
    const memberRes = await fetch(`${baseUrl}/m/${media.id}/original`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
    });
    assert.equal(memberRes.status, 200, "an entitled signed-in member must still get the real video");
    assert.equal(memberRes.headers.get("cache-control"), "private, no-store");
    const body = new Uint8Array(await memberRes.arrayBuffer());
    assert.deepEqual(body, bytes);
    const memberPartial = await fetch(`${baseUrl}/m/${media.id}/original`, {
      headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}`, Range: "bytes=0-4" },
    });
    assert.equal(memberPartial.status, 206);
    assert.equal(memberPartial.headers.get("cache-control"), "private, no-store");
    assert.equal(memberPartial.headers.get("content-range"), `bytes 0-4/${bytes.byteLength}`);
    assert.deepEqual(new Uint8Array(await memberPartial.arrayBuffer()), bytes.subarray(0, 5));
  });
});

/** Same split, and the same reasoning, as `media-rendition-route.test.ts`'s own draft test — see
 *  that test's doc for why a GATED draft stopped releasing its media on 2026-09-05. */
test("media original video route: a PUBLIC draft's reference leaves its video unrestricted, while a GATED draft still gates it", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media: publicDraftAsset } = await uploadOne(deps, mp4Bytes("draft-only-clip"), "draft.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost({ id: "p-draft-video", slug: "draft-video-post", status: "draft", bodyJson: imageBody(publicDraftAsset.id) }, deps.workspaceId)
    );
    const publicDraftRes = await fetch(`${baseUrl}/m/${publicDraftAsset.id}/original`);
    assert.equal(publicDraftRes.status, 200);

    const { media: gatedDraftAsset } = await uploadOne(deps, mp4Bytes("gated-draft-clip"), "gated-draft.mp4", "video/mp4");
    await deps.postRepo.save(
      makePost(
        {
          id: "p-draft-video-gated",
          slug: "draft-video-post-gated",
          status: "draft",
          memberAccessJson: JSON.stringify({ visibility: "members" }),
          bodyJson: imageBody(gatedDraftAsset.id),
        },
        deps.workspaceId
      )
    );
    const gatedDraftRes = await fetch(`${baseUrl}/m/${gatedDraftAsset.id}/original`);
    assert.equal(gatedDraftRes.status, 404, "a members-only draft's video must not be anonymously fetchable");
    assert.equal(gatedDraftRes.headers.get("cache-control"), "private, no-store");
  });
});

test("media original video route: does not collide with the versioned rendition route's URL shape", async () => {
  await withServer(async (baseUrl, deps) => {
    const { media } = await uploadOne(deps, mp4Bytes("both-routes"), "both.mp4", "video/mp4");

    const originalRes = await fetch(`${baseUrl}/m/${media.id}/original`);
    assert.equal(originalRes.status, 200);

    // Same assetId, but the 3-segment rendition shape — "original" isn't a registered transform
    // name, so this must fall through to the OTHER route's own 400 (malformed transform version),
    // never accidentally served by this one.
    const renditionShapeRes = await fetch(`${baseUrl}/m/${media.id}/original.v1/x.jpg`);
    assert.equal(renditionShapeRes.status, 404);
  });
});
