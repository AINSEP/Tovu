import assert from "node:assert/strict";
import test from "node:test";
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
