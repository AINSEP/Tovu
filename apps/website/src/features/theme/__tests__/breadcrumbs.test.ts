import assert from "node:assert/strict";
import test from "node:test";
import { renderBreadcrumbs } from "../breadcrumbs.js";

const post = { id: "a", kind: "post", title: "</script>&" };
const deps = {
  workspaceId: "site", seoDeps: { runtimeMode: "production" },
  originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "example.org" }) },
  postRepo: { findById: async () => ({ slug: "article", status: "published" }) },
} as unknown as Parameters<typeof renderBreadcrumbs>[0]["deps"];
const html = "<!--tovu:breadcrumbs-->";

test("opt-in links and structured data share escaped labels and resolved URLs", async () => {
  const result = await renderBreadcrumbs({ deps, post, html });
  assert.match(result, /&lt;\/script&gt;&amp;/);
  assert.match(result, /href="https:\/\/example.org\/"/);
  const data = JSON.parse(result.split('ld+json">')[1].split("</script>")[0]);
  assert.deepEqual(data.itemListElement[1], { "@type": "ListItem", position: 2, name: post.title, item: "https://example.org/article" });
});
test("no marker does no work and home appears once", async () => {
  assert.equal(await renderBreadcrumbs({ deps: {} as typeof deps, post, html: "unchanged" }), "unchanged");
  assert.doesNotMatch(await renderBreadcrumbs({ deps, post, html, publicPath: "/" }), /<a /);
});
