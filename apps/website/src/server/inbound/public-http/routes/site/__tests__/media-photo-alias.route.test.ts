/** Edge cases of the old `/original` photo links: a site with no public transform or no content store. */
import assert from "node:assert/strict";
import test from "node:test";

import { PNG, assertNotFound, photoAliasSite } from "./support/photo-alias-fixture.js";

test("an old photo link on a site with no public transform is the same 404 as before", async t => {
  const { upload, get } = await photoAliasSite(t, { publicTransform: false });
  const media = await upload(PNG, "hero.png", "image/png");
  await assertNotFound(await get(`/m/${media.id}/original`), "video rendition not found");
  await assertNotFound(await get(`/m/${media.id}/original.v1/hero.png`), "rendition not found");
});

test("an old photo link is served by a host with no content store", async t => {
  const { upload, get } = await photoAliasSite(t, { contentStore: false });
  const media = await upload(PNG, "hero.png", "image/png");
  assert.equal((await get(`/m/${media.id}/original`)).status, 200);
});
