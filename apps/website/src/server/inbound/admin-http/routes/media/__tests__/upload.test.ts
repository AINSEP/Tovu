import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import express from "express";
import type { NextFunction, Request, Response } from "express";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { MAX_UPLOAD_BYTES as TOVU_MAX_UPLOAD_BYTES } from "@tovu/contracts/upload-limits";
import { registerAdminMediaUpdateRoute } from "#src/server/runtime/composition/modules/media";
import { registerAdminMediaUploadRoute } from "#src/server/runtime/composition/modules/media";
import type { MediaRouteDeps } from "../deps.js";

/**
 * @file Unit-tier coverage for `POST .../media` (`registerAdminMediaUploadRoute`), same pattern as
 * `providers.test.ts` / `update.test.ts`: bare Express app, stubbed `res.locals.principal`, real
 * in-memory repos narrowed out of `createRouteDeps()`.
 *
 * Regression focus: `alt`/`caption`/`credit` go through the same `parseOptionalStringField` as
 * `update.ts`. On upload there is no existing value to preserve, so `null` and omitted already
 * collapse to the same stored `""` via `uploadMedia`'s `input.alt?.trim() ?? ""` — this file proves
 * that holds, and that a non-string/non-null value 400s here too (and does so through the route's
 * `try`/`catch`, not as an uncaught synchronous throw before it).
 */

const WORKSPACE_ID = "workspace-local";

// A 1x1 transparent PNG, minimal valid bytes so `uploadMedia`'s sniff/allowlist checks pass.
const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/** The leading ISO-BMFF `ftyp` box of an MP4 (`isom` brand) — what the sniffer reads as video/mp4. */
const MP4_FTYP_HEADER = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

function buildApp(depsOverrides: Partial<MediaRouteDeps> = {}): express.Express {
  const routeErrors = createRouteIncidentReporter().errors;
  const base = createRouteDeps();
  const deps: MediaRouteDeps = {
    tracker: createNoopTracker({}),
    workspaceId: base.workspaceId,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    removeMedia: base.removeMedia,
    forgetRemovedMedia: base.forgetRemovedMedia,
    clock: base.clock,
    idGen: base.idGen,
    mediaRepo: base.mediaRepo,
    assetBlobRepo: base.assetBlobRepo,
    assetRenditionRepo: base.assetRenditionRepo,
    blobStore: base.blobStore,
    mediaContentTypeStore: base.mediaContentTypeStore,
    transformDefinitionRepo: base.transformDefinitionRepo,
    imageTransformer: base.imageTransformer,
    imageCodec: base.imageCodec,
    ...depsOverrides,
  };
  const app = express();
  // Above TOVU_MAX_UPLOAD_BYTES's own base64 inflation (~1.33x of 50 MiB as of 2026-09-21, ~67 MiB)
  // so an over-cap regression test is rejected by uploadMedia's own check, not this test app's parser.
  app.use(express.json({ limit: "75mb" }));
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: "test-principal" };
    next();
  });
  registerAdminMediaUploadRoute({ errors: routeErrors, app, deps });
  return app;
}

async function upload(t: import("node:test").TestContext, app: express.Express, body: unknown) {
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_ID}/media`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test("upload: alt: null uploads fine and stores empty string, same as omitted", async (t) => {
  const deps = createRouteDeps();
  const mediaDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) };
  const app = buildApp(mediaDeps);
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: ONE_PIXEL_PNG_BASE64,
    alt: null,
  });
  assert.equal(status, 201);
  assert.equal(json.media.alt, "");
  const expectedBytes = Buffer.from(ONE_PIXEL_PNG_BASE64, "base64");
  const expectedSha = createHash("sha256").update(expectedBytes).digest("hex");
  const stored = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: json.media.id });
  assert.ok(stored);
  assert.equal(stored.alt, "");
  assert.equal(stored.source.sha256, expectedSha);
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: expectedSha });
  assert.ok(blob);
  const bytes = await deps.blobStore.get({ storageKey: blob.storageKey });
  assert.equal(bytes.byteLength, expectedBytes.byteLength);
  assert.deepEqual(Buffer.from(bytes), expectedBytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
});

test("upload: caption: {} (non-string, non-null) is rejected with 400 and an exact message", async (t) => {
  const app = buildApp();
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: ONE_PIXEL_PNG_BASE64,
    caption: {},
  });
  assert.equal(status, 400);
  assert.equal(json.error, "media.caption must be a string or null, got object");
});

test("upload: credit omitted leaves it as empty string (unchanged default)", async (t) => {
  const app = buildApp();
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: ONE_PIXEL_PNG_BASE64,
  });
  assert.equal(status, 201);
  assert.equal(json.media.credit, "");
});

test("upload: dataBase64 with a character outside the alphabet is rejected with 400, not decoded leniently into an asset", async (t) => {
  const { mediaRepo } = createRouteDeps();
  const app = buildApp({ mediaRepo });
  const corrupted = `${ONE_PIXEL_PNG_BASE64.slice(0, 8)}$${ONE_PIXEL_PNG_BASE64.slice(8)}`;
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: corrupted,
  });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "dataBase64 is not valid base64" });

  const listed = await mediaRepo.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(listed, [], "a rejected upload must not create a media row");
});

test("upload: a normal alt string value is stored trimmed", async (t) => {
  const app = buildApp();
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: ONE_PIXEL_PNG_BASE64,
    alt: "  A single pixel  ",
  });
  assert.equal(status, 201);
  assert.equal(json.media.alt, "A single pixel");
});

// Owner-directed 2026-09-21: the Tovu media-upload cap is 50 MiB. The bytes start with a real PNG
// so they pass the route's content sniff and reach uploadMedia's own size check.
test("upload: a file one byte over TOVU_MAX_UPLOAD_BYTES (50 MiB) is rejected with the new cap in the message", async (t) => {
  const app = buildApp();
  assert.equal(TOVU_MAX_UPLOAD_BYTES, 50 * 1024 * 1024);
  const oversized = Buffer.alloc(50 * 1024 * 1024 + 1);
  Buffer.from(ONE_PIXEL_PNG_BASE64, "base64").copy(oversized);
  const { status, json } = await upload(t, app, {
    filename: "photo.png",
    contentType: "image/png",
    dataBase64: oversized.toString("base64"),
  });
  assert.equal(status, 400);
  // Jini's uploadMedia names both sizes in plain words (describeUploadOverLimit), rounding the file up to a tenth.
  assert.equal(json.error, "That file is 50.1 MB; the limit is 50 MB.");
});

test("upload: a video one byte over 50 MiB is accepted, because video has its own larger limit", async (t) => {
  const app = buildApp();
  const video = Buffer.alloc(TOVU_MAX_UPLOAD_BYTES + 1);
  MP4_FTYP_HEADER.copy(video);
  const { status, json } = await upload(t, app, {
    filename: "clip.mp4",
    contentType: "video/mp4",
    dataBase64: video.toString("base64"),
  });
  assert.equal(status, 201);
  assert.equal(json.media.contentType, "video/mp4");
});

test("upload: SVG declared as image/png is sanitized before hashing and storing", async (t) => {
  const deps = createRouteDeps();
  const app = buildApp({ ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><path d="M0 0h10v10z"/></svg>';
  const { status, json } = await upload(t, app, {
    filename: "logo.png", contentType: "image/png", dataBase64: Buffer.from(svg).toString("base64"),
  });
  assert.equal(status, 201);
  assert.equal(json.media.contentType, "image/svg+xml");
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: json.media.sha256 });
  assert.ok(blob);
  const bytes = await deps.blobStore.get({ storageKey: blob.storageKey });
  assert.doesNotMatch(Buffer.from(bytes).toString(), /script|onload|alert/);
  assert.match(Buffer.from(bytes).toString(), /viewBox="0 0 10 10"/);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), json.media.sha256);
  assert.equal(json.media.publicUrl, `/m/${json.media.slug}/original.svg?v=${json.media.sha256.slice(0, 12)}`);
});

test("upload: HTML declared as image/jpeg is rejected with 400", async (t) => {
  const app = buildApp();
  const { status, json } = await upload(t, app, {
    filename: "photo.jpg",
    contentType: "image/jpeg",
    dataBase64: Buffer.from("<!doctype html><script>alert(1)</script>", "utf8").toString("base64"),
  });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "the file's content (text/html) is not an allowed media type" });
});

test("upload: unrecognized bytes declared as image/png are rejected with 400", async (t) => {
  const app = buildApp();
  const { status, json } = await upload(t, app, {
    filename: "pixel.png",
    contentType: "image/png",
    dataBase64: Buffer.from("fake png", "utf8").toString("base64"),
  });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "the file's content (application/octet-stream) is not an allowed media type" });
});

test("upload: a real PNG mislabeled image/jpeg is stored as what its bytes are (image/png)", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps = createRouteDeps();
  const mediaDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) };
  const app = buildApp(mediaDeps);
  registerAdminMediaUpdateRoute({ errors: routeErrors, app, deps: mediaDeps });
  const { status, json } = await upload(t, app, {
    filename: "pixel.jpg",
    contentType: "image/jpeg",
    dataBase64: ONE_PIXEL_PNG_BASE64,
  });
  assert.equal(status, 201);
  assert.equal(json.media.contentType, "image/png");
  const stored = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: json.media.id });
  assert.ok(stored);
  const recorded = await deps.mediaContentTypeStore.getMany({ workspaceId: WORKSPACE_ID, sha256s: [stored.source.sha256] });
  assert.equal(recorded.get(stored.source.sha256), "image/png");
  const baseUrl = await startTestServer(app, t);
  const updated = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_ID}/media/${stored.id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ caption: "Still a PNG" }),
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).media.contentType, "image/png");
});


test("upload: exactly 50 MiB is accepted and persisted", async (t) => {
  const deps = createRouteDeps();
  const mediaDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) };
  const app = buildApp(mediaDeps);
  const bytes = Buffer.alloc(50 * 1024 * 1024);
  MP4_FTYP_HEADER.copy(bytes);
  const { status, json } = await upload(t, app, {
    filename: "boundary.mp4", contentType: "video/mp4", dataBase64: bytes.toString("base64"),
  });
  assert.equal(status, 201, JSON.stringify(json));
  const stored = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: json.media.id });
  assert.ok(stored);
  assert.equal(stored.source.sha256, createHash("sha256").update(bytes).digest("hex"));
});

test("upload: wrong workspace returns 404 without writing an asset", async (t) => {
  const deps = createRouteDeps();
  const mediaDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }) };
  const app = buildApp(mediaDeps);
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-real/media`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "pixel.png", contentType: "image/png", dataBase64: ONE_PIXEL_PNG_BASE64 }),
  });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "workspace was not found" });
  assert.deepEqual(await deps.mediaRepo.list({ workspaceId: WORKSPACE_ID }), []);
});
