import assert from "node:assert/strict";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";
import { MAX_UPLOAD_BYTES, UPLOAD_CAPS, uploadLimitForFile, VIDEO_UPLOAD_LIMIT_BYTES } from "@tovu/contracts/upload-limits";
import { MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import { mediaImportAgentToolCatalog } from "../../media-import/tool-registrations.js";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "../large-upload-routing-copy.js";

/** @file A212 — the inline upload tool must lead an agent holding a >10 MB video to the local file import. */

const registration = (id: string, description: string): ToolRegistration =>
  ({ descriptor: { id, description }, handler: async () => ({}) }) as unknown as ToolRegistration;

test("media_upload_asset's description routes a large video to media_import_local_file", () => {
  const routed = withLargeUploadRouting({ registration: registration("media_upload_asset", "Upload bytes."), routingText: LARGE_UPLOAD_ROUTING });
  const description = routed.descriptor.description ?? "";
  assert.ok(description.startsWith("Upload bytes. "), "keeps the original description");
  assert.match(description, /media_import_local_file/);
  assert.match(description, /over about 10 MB/);
  assert.match(description, /videos up to 500 MiB and other files up to 50 MiB/);
});

test("large-video routing names the 500 MiB video ceiling separately from the 50 MiB image ceiling", () => {
  const routed = withLargeUploadRouting({ registration: registration("media_upload_asset", "Upload bytes."), routingText: LARGE_UPLOAD_ROUTING });
  const description = routed.descriptor.description ?? "";
  assert.ok(description.includes(`videos up to ${VIDEO_UPLOAD_LIMIT_BYTES / (1024 * 1024)} MiB`));
  assert.ok(description.includes(`other files up to ${MAX_UPLOAD_BYTES / (1024 * 1024)} MiB`));
  assert.match(description, /including images/);
  assert.match(description, /media_import_local_file/);
  assert.match(description, /streaming/);
});

test("the routed-to tool exists and its own cap matches the figure the routing states", () => {
  const local = mediaImportAgentToolCatalog.find((tool) => tool.name === "media_import_local_file");
  assert.ok(local, "media_import_local_file must stay in the catalog the routing points at");
  // The catalog now describes the separate image/video policy rather than one fixed video cap.
  assert.match(local.description, /MP4 and WebM/);
  assert.match(local.description, /Images use the ordinary media upload ceiling; videos may use the configured video ceiling/);
  assert.equal(UPLOAD_CAPS.maxUploadBytes, MAX_DOCUMENT_BYTES);
  assert.equal(UPLOAD_CAPS.maxVideoUploadBytes, VIDEO_UPLOAD_LIMIT_BYTES);
  assert.equal(VIDEO_UPLOAD_LIMIT_BYTES, 500 * 1024 * 1024);
  for (const name of ["clip.mp4", "clip.webm"]) {
    assert.equal(uploadLimitForFile({ name, type: "" }), VIDEO_UPLOAD_LIMIT_BYTES);
  }
  assert.equal(uploadLimitForFile({ name: "photo.png", type: "image/png" }), MAX_DOCUMENT_BYTES);
  assert.equal(MAX_DOCUMENT_BYTES, 50 * 1024 * 1024);
  assert.equal(MAX_UPLOAD_BYTES, MAX_DOCUMENT_BYTES);
  assert.equal(VIDEO_UPLOAD_LIMIT_BYTES, 500 * 1024 * 1024);
  assert.ok(LARGE_UPLOAD_ROUTING.includes(`${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB`));
  // The engine's description defers to the bound ceilings (UPLOAD_CAPS) instead of naming a figure,
  // so the routing sentence is checked against those caps directly.
  assert.equal(UPLOAD_CAPS.maxVideoUploadBytes, 500 * 1024 * 1024);
  assert.equal(UPLOAD_CAPS.maxUploadBytes, 50 * 1024 * 1024);
  assert.ok(LARGE_UPLOAD_ROUTING.includes(`videos up to ${UPLOAD_CAPS.maxVideoUploadBytes / (1024 * 1024)} MiB`));
  assert.ok(LARGE_UPLOAD_ROUTING.includes(`other files up to ${UPLOAD_CAPS.maxUploadBytes / (1024 * 1024)} MiB`));
});

test("other registrations pass through untouched", () => {
  const other = registration("media_list_assets", "List.");
  assert.equal(withLargeUploadRouting({ registration: other, routingText: LARGE_UPLOAD_ROUTING }), other);
});
