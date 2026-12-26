import assert from "node:assert/strict";
import test from "node:test";
import { PAGE_HTML_CONTRACT } from "../../page-html.js";

test("page guidance shows the complete attribute for a single uploaded media asset", () => {
  const guidance = PAGE_HTML_CONTRACT.split("- MEDIA: ")[1]?.split("\n")[0];
  assert.ok(guidance);
  const marker = guidance.match(/data-embed-config='([^']+)'/);
  assert.ok(marker, "single-asset guidance must provide a copyable marker");
  assert.deepEqual(JSON.parse(marker[1]!), { type: "media", id: "asset-id" });
});
