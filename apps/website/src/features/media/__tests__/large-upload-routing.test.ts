import assert from "node:assert/strict";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";
import { MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES, uploadLimitForFile } from "@tovu/contracts/upload-limits";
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
  assert.match(description, /up to 500 MiB for video/);
});

test("the routed-to tool exists and its own cap matches the figure the routing states", () => {
  const local = mediaImportAgentToolCatalog.find((tool) => tool.name === "media_import_local_file");
  assert.ok(local, "media_import_local_file must stay in the catalog the routing points at");
  // Jini's description no longer spells out the formats or the video ceiling, so the figures are
  // pinned where the tool reads them: `localReadLimit` asks `uploadLimitForFile` for a relative path.
  assert.match(local.description, /image or video/);
  for (const name of ["clip.mp4", "clip.webm"]) assert.equal(uploadLimitForFile({ name, type: "" }), VIDEO_UPLOAD_LIMIT_BYTES, name);
  assert.equal(uploadLimitForFile({ name: "photo.png", type: "" }), MAX_UPLOAD_BYTES);
  assert.ok(LARGE_UPLOAD_ROUTING.includes(`${VIDEO_UPLOAD_LIMIT_BYTES / (1024 * 1024)} MiB for video`));
  assert.ok(LARGE_UPLOAD_ROUTING.includes(`${MAX_UPLOAD_BYTES / (1024 * 1024)} MiB for other supported files`));
});

test("other registrations pass through untouched", () => {
  const other = registration("media_list_assets", "List.");
  assert.equal(withLargeUploadRouting({ registration: other, routingText: LARGE_UPLOAD_ROUTING }), other);
});
