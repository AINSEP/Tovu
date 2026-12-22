import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributions } from "@jini-ai/core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import {
  InMemoryAssetBlobRepo,
  InMemoryAssetRenditionRepo,
  InMemoryMediaRepo,
  InMemoryBlobStore,
  InMemoryTransformDefinitionRepo,
  registerTransform,
} from "@jini-ai/cms/media";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { buildAssistantToolRegistrations } from "../../../assistant/tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeMediaTools } from "../tool-registrations.js";
import { MAX_UPLOAD_BYTES as TOVU_MAX_UPLOAD_BYTES } from "@tovu/contracts/upload-limits";

const contributions: ToolContributions<Parameters<typeof buildAssistantToolRegistrations>[0], NonNullable<NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>["surfaces"]>> = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
};

/**
 * Covers `media_upload_asset`'s content-type recording (Defect 2 of the media-pipeline bug batch):
 * before this fix, an asset uploaded through this tool never had ANY content type persisted
 * anywhere (`asset_blobs.content_type` stayed empty), which 500'd the very next request for its
 * public rendition URL. `media_generate_asset` (`features/media-generation`) already recorded a
 * type for its own uploads; this suite proves `media_upload_asset` now does too, through the SAME
 * `MediaToolDeps.recordUploadContentType` hook wired here (`tool-registrations.ts`'s
 * `buildMediaRegistrationsForTovu`), never trusting the caller's declared `contentType` string —
 * the sniffed value is what gets persisted, matching this codebase's "Content-Type is NEVER the
 * client's upload-time string" policy stated in `content-type-store.ts`'s own file header.
 */

contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeMediaTools() });

const WORKSPACE_ID = "ws-media-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-02T00:00:00.000Z";

// A real PNG signature — the declared `contentType` below deliberately does NOT match it, so a
// passing test proves the SNIFFED type was recorded, not merely an echo of what the caller claimed.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function fakeRouteDeps() {
  const captures: Parameters<Tracker["capture"]>[] = [];
  const mediaRepo = new InMemoryMediaRepo({});
  const assetBlobRepo = new InMemoryAssetBlobRepo({});
  const assetRenditionRepo = new InMemoryAssetRenditionRepo({});
  const blobStore = new InMemoryBlobStore();
  const mediaContentTypeStore = new InMemoryMediaContentTypeStore();
  const transformDefinitionRepo = new InMemoryTransformDefinitionRepo({});
  let counter = 0;
  const deps = {
    authorize: async () => ({ allowed: true, reason: "matched" }),
    workspaceId: WORKSPACE_ID,
    createHash,
    tracker: { ...createNoopTracker({}), capture: (...args: Parameters<Tracker["capture"]>) => { captures.push(args); } },
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    mediaRepo,
    assetBlobRepo,
    assetRenditionRepo,
    blobStore,
    mediaContentTypeStore,
    transformDefinitionRepo,
  };
  return { captures, deps: deps as unknown as RegistryDepsWithoutLimiter, mediaContentTypeStore, mediaRepo };
}

function mediaRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } }).filter((r) => r.descriptor.id.startsWith("media_")).map((r) => [r.descriptor.id, r]));
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = mediaRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

test("media_upload_asset records the SNIFFED content type (not the caller's declared string) so the asset is correctly typed afterward", async () => {
  const { deps, mediaContentTypeStore, mediaRepo } = fakeRouteDeps();
  await registerTransform({
    deps: { transformRepo: deps.transformDefinitionRepo!, clock: deps.clock, idGen: deps.idGen },
    input: { workspaceId: WORKSPACE_ID, name: "public", params: { format: "webp" }, owner: "core" },
  });

  const out = (await wired("media_upload_asset", deps).handler(
    executionContext({
      dataBase64: PNG_BYTES.toString("base64"),
      filename: "logo.png",
      // Deliberately WRONG — a caller lying about the type must not poison the recorded value.
      contentType: "image/gif",
    })
  )) as { media: { id: string; sha256: string; slug: string; publicUrl: string | null } };

  const recorded = await mediaContentTypeStore.getMany({ workspaceId: WORKSPACE_ID, sha256s: [out.media.sha256] });
  assert.equal(recorded.get(out.media.sha256), "image/png", "the recorded type must come from sniffing the real bytes, not the caller's declared 'image/gif'");
  const stored = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: out.media.id });
  assert.ok(stored);
  assert.equal(stored.slug, "logo");
  assert.equal(out.media.slug, stored.slug);
  assert.equal(out.media.publicUrl, `/m/logo/public.v1/image.webp?v=${out.media.sha256.slice(0, 12)}`);
});

test("two uploads of different bytes each get their own recorded content type", async () => {
  const { deps, mediaContentTypeStore } = fakeRouteDeps();
  const gifBytes = Buffer.from("GIF89a" + "\x08\x00\x08\x00\x80\x00\x3f", "latin1");

  const png = (await wired("media_upload_asset", deps).handler(
    executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "a.png", contentType: "image/png" })
  )) as { media: { sha256: string } };
  const gif = (await wired("media_upload_asset", deps).handler(
    executionContext({ dataBase64: gifBytes.toString("base64"), filename: "b.gif", contentType: "image/gif" })
  )) as { media: { sha256: string } };

  const recorded = await mediaContentTypeStore.getMany({ workspaceId: WORKSPACE_ID, sha256s: [png.media.sha256, gif.media.sha256] });
  assert.equal(recorded.get(png.media.sha256), "image/png");
  assert.equal(recorded.get(gif.media.sha256), "image/gif");
});

/**
 * The real leading `ftyp` box of a genuine AVIF file (box size 24, `ftyp`, major brand `avif`,
 * zero minor version, `mif1`/`miaf` compatible brands, then the start of `meta`).
 */
const AVIF_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x69, 0x66, 0x31, 0x6d, 0x69, 0x61, 0x66, 0x00, 0x00, 0x01, 0x68, 0x6d, 0x65, 0x74, 0x61,
]);

/**
 * Regression (2026-09-06) for the assistant-chat upload path specifically. This tool is what the
 * chat calls, and it failed for AVIF at TWO gates, both fixed in `@jini-ai/cms`:
 *
 *  1. `DEFAULT_ALLOWED_MIME_TYPES` lacked `image/avif`, so `uploadMedia` threw
 *     `content type 'image/avif' is not allowed for upload` and the chat surfaced a failure.
 *  2. `sniffContentType` identified ISO-BMFF by the bare `ftyp` tag, which AVIF shares with MP4,
 *     so the recorded type would have been `video/mp4` — the value this suite exists to police.
 *
 * Asserting the RECORDED type (not just that the call resolved) is what makes this catch defect 2.
 */
test("media_upload_asset accepts a real AVIF from the assistant chat and records image/avif, not video/mp4", async () => {
  const { deps, mediaContentTypeStore } = fakeRouteDeps();

  const out = (await wired("media_upload_asset", deps).handler(
    executionContext({ dataBase64: AVIF_BYTES.toString("base64"), filename: "ai-caps.avif", contentType: "image/avif" })
  )) as { media: { sha256: string } };

  const recorded = await mediaContentTypeStore.getMany({ workspaceId: WORKSPACE_ID, sha256s: [out.media.sha256] });
  assert.equal(recorded.get(out.media.sha256), "image/avif");
});

/**
 * The model can only send a `contentType` the published JSON Schema enumerates, so the schema is a
 * real gate in front of the allowlist, not documentation. It is derived from
 * `DEFAULT_ALLOWED_MIME_TYPES` at module load, so this also pins that the derivation still holds.
 */
test("media_upload_asset's published schema offers image/avif as a selectable contentType", () => {
  const { deps } = fakeRouteDeps();
  const schema = wired("media_upload_asset", deps).descriptor.inputSchema as {
    properties: { contentType: { enum: string[] } };
  };
  assert.ok(
    schema.properties.contentType.enum.includes("image/avif"),
    `the model cannot pick a type the enum omits; got: ${schema.properties.contentType.enum.join(", ")}`
  );
});

/**
 * Covers `buildMediaRegistrationsForTovu`'s `maxUploadBytes: TOVU_MAX_UPLOAD_BYTES` wiring
 * (2026-09-21) — every OTHER upload path into this package (the admin HTTP upload route,
 * `duplicate-asset.ts`, `media-generation`'s and `media-import`'s own tool registrations) already
 * called `uploadMedia` with this host's `TOVU_MAX_UPLOAD_BYTES` override; this assistant tool
 * (the one a chat attachment promoted into the library also goes through) was the one path still
 * silently stuck at `@jini-ai/cms/media`'s 10 MiB `DEFAULT_MAX_UPLOAD_BYTES`, because
 * `MediaToolDeps` had no field to carry a host cap until `@jini-ai/cms/media` gained
 * `maxUploadBytes`.
 */
test("media_upload_asset accepts a file over the 10 MiB @jini-ai/cms default, up to Tovu's own TOVU_MAX_UPLOAD_BYTES cap", async () => {
  const { deps, mediaRepo } = fakeRouteDeps();
  const overTenMib = Buffer.alloc(11 * 1024 * 1024, 0xab);
  // A real PNG signature up front so this fixture sniffs as `image/png` (the S11 fix rejects
  // uploads whose bytes sniff outside the allowlist) — this test is about the SIZE cap, not sniffing.
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(overTenMib);
  assert.ok(overTenMib.byteLength > 10 * 1024 * 1024 && overTenMib.byteLength <= TOVU_MAX_UPLOAD_BYTES, "fixture must sit strictly between the two caps for this test to prove anything");

  const result = (await wired("media_upload_asset", deps).handler(
    executionContext({ dataBase64: overTenMib.toString("base64"), filename: "big.png", contentType: "image/png" })
  )) as { media: { id: string } };

  assert.ok(result.media.id, "an 11 MiB upload must succeed under Tovu's 50 MiB cap");
  const stored = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: result.media.id });
  assert.equal(stored?.source.sha256, createHash("sha256").update(overTenMib).digest("hex"));
});

test("media_upload_asset still rejects a file over Tovu's own TOVU_MAX_UPLOAD_BYTES cap", async () => {
  const { deps } = fakeRouteDeps();
  const overTovuCap = Buffer.alloc(TOVU_MAX_UPLOAD_BYTES + 1, 0xab);

  await assert.rejects(
    () => wired("media_upload_asset", deps).handler(
      executionContext({ dataBase64: overTovuCap.toString("base64"), filename: "too-big.png", contentType: "image/png" })
    ),
    /the limit is 50 MB\./
  );
});

test("media_upload_asset attributes analytics to each caller even when bytes are shared", async () => {
  const { deps, captures } = fakeRouteDeps();
  const upload = wired("media_upload_asset", deps).handler;
  await Promise.all(["owner-uploading", "plugin-uploading"].map(id => upload({
    ...executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: `${id}.png`, contentType: "image/png", createdBy: "forged" }),
    principal: { id },
  })));
  assert.deepEqual(captures.map(([event]) => event.userId).sort(), ["owner-uploading", "plugin-uploading"].sort());
  assert.ok(captures.every(([event]) => event.name === "media_uploaded"));
});

test("media_upload_asset reports each upload's analytics kind from its sniffed family, captions as other", async () => {
  const { deps, captures } = fakeRouteDeps();
  const upload = wired("media_upload_asset", deps).handler;
  const files = [
    { filename: "a.png", contentType: "image/png", bytes: PNG_BYTES },
    { filename: "a.wav", contentType: "audio/wav", bytes: Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1") },
    { filename: "a.webm", contentType: "video/webm", bytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]) },
    { filename: "a.vtt", contentType: "text/vtt", bytes: Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n", "utf8") },
  ];
  for (const { filename, contentType, bytes } of files) {
    await upload(executionContext({ dataBase64: bytes.toString("base64"), filename, contentType }));
  }
  assert.deepEqual(captures.map(([event, optional]) => [event.name, event.userId, optional?.properties?.kind, optional?.properties?.source]), [
    ["media_uploaded", PRINCIPAL_ID, "image", "assistant"],
    ["media_uploaded", PRINCIPAL_ID, "audio", "assistant"],
    ["media_uploaded", PRINCIPAL_ID, "video", "assistant"],
    ["media_uploaded", PRINCIPAL_ID, "other", "assistant"],
  ]);
});

/** A212: an agent holding a video over its own ~10 MB inline-upload channel is pointed at the local file import. */
test("the registered media_upload_asset routes a video over 10 MB to the local file import path", () => {
  const { deps } = fakeRouteDeps();
  const description = wired("media_upload_asset", deps).descriptor.description ?? "";
  assert.match(description, /over about 10 MB/);
  assert.match(description, /media_import_local_file/);
  assert.match(description, /fs_list_files/);
  const others = [...mediaRegistrations(deps)].filter(([id]) => id !== "media_upload_asset");
  assert.ok(others.length > 0 && others.every(([, r]) => !(r.descriptor.description ?? "").includes("over about 10 MB")), "no other media tool carries the routing sentence");
});
