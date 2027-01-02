import assert from "node:assert/strict";
import test from "node:test";
import { describeImageResult } from "../media-description-guidance.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";

test("image creation, import and viewing tell the agent how to record what it sees", async () => {
  const { registry } = await realToolCatalog();
  const tools = new Map(registry.list({}).map(tool => [tool.id, tool]));

  const view = tools.get("media_view_image");
  assert.equal(view?.readOnly, true, "inspecting an image stays read-only");
  assert.match(view.description ?? "", /inspection-only or cross-site/, "read-only sessions describe the image without saving");
  assert.match(view.description ?? "", /explicitly cleared/, "an owner's clear is preserved");

  for (const id of ["media_generate_asset", "media_upload_asset", "media_import_from_url", "media_import_local_file", "media_replace_file"]) {
    const description = tools.get(id)?.description ?? "";
    assert.match(description, /after a successful still-image save/i, id);
    assert.match(description, /media_view_image/, id);
    assert.match(description, /media_update_metadata.*expectedVersion/, id);
    assert.match(description, /each image/, id);
  }
});

const media = { id: "photo", version: 3, sha256: "hash" };
const expected = { media, descriptionMissing: true, nextTool: "media_update_metadata", mediaId: "photo", expectedVersion: 3 };

test("missing description names the metadata tool and version on image saves and preview text", async () => {
  assert.deepEqual(await describeImageResult({ media }, async () => "image/png"), expected);
  const image = { type: "image", data: "preview" };
  const result = { content: [{ type: "text", text: JSON.stringify({ media }) }, image] };
  assert.deepEqual(await describeImageResult(result, async () => undefined), { content: [{ type: "text", text: JSON.stringify(expected) }, image] });
});

test("preserves video, set and intentionally cleared descriptions and storage failures", async () => {
  for (const description of ["", "A tree"]) {
    const result = { media: { ...media, description } };
    assert.equal(await describeImageResult(result, async () => "image/png"), result);
  }
  const result = { media };
  assert.equal(await describeImageResult(result, async () => "video/mp4"), result);
  assert.equal(await describeImageResult(result, async () => { throw Error(); }), result);
});
