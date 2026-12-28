/** A preview host without the title stores keeps the theme's authored title text. */
import assert from "node:assert/strict";
import test from "node:test";

import { prepareStaticThemeMarkup } from "../pages/static-tier.js";

test("title markup is left as authored when the host binds no title stores", async () => {
  const html = "<h1 data-site-title>Authored title</h1>";
  const input = { deps: { workspaceId: "workspace" }, theme: { manifest: {}, partials: {} }, html };
  assert.equal(await prepareStaticThemeMarkup(input as unknown as Parameters<typeof prepareStaticThemeMarkup>[0]), html);
});
