import assert from "node:assert/strict";
import test from "node:test";
import { pageUpdateInverse } from "../content-write-bindings.js";

// The post reverter restores `ext` only from the pre-image, so a pre-image without it drops the bag.
function page(extra: Record<string, unknown> = {}) {
  return {
    title: "About",
    slug: "about",
    bodyJson: { type: "doc", content: [] },
    status: "published",
    ...extra,
  } as unknown as Parameters<typeof pageUpdateInverse>[0]["prior"];
}

test("page update pre-image carries the plugin ext bag so undo restores it", () => {
  const ext = { seo: { title: "About us" } };

  assert.deepEqual((pageUpdateInverse({ prior: page({ ext }) }) as { ext?: unknown }).ext, ext);
});

test("page update pre-image has no ext key for a page that had none", () => {
  assert.equal("ext" in pageUpdateInverse({ prior: page() }), false);
});
