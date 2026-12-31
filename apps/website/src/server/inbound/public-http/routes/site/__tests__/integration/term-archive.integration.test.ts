import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { termArchive } from "../../term-archive.js";

test("archive filters before paging, supports theme markup and rejects missing terms", async t => {
  const deps = createRouteDeps();
  const common = { status: "active", version: 1, updatedAt: "2025-01-01T00:00:00Z" };
  await deps.taxonomyRepo.insert({ ...common, id: "topics", name: "Topics", hierarchical: true });
  await deps.termRepo.insert({ ...common, id: "art", name: "Art & Design", taxonomyId: "topics", parentId: null });
  const post = { ...common, workspaceId: deps.workspaceId, status: "published", kind: "post" as const, bodyFormat: "html" as const, bodyJson: null, bodyHtml: "", title: "withheld-title-unique", id: "withheld-slug-unique", slug: "withheld-slug-unique" };
  deps.seoDeps.postRepo.list = async () => [
    ...Array.from({ length: 11 }, (_, i) => ({ ...post, id: String(i), slug: "story-" + i, title: "Story " + i })),
    { ...post, status: "draft" }, { ...post, status: "private" }, { ...post, memberAccessJson: '{"visibility":"members"}' },
    { ...post, deletedAt: common.updatedAt }, { ...post, publishAt: "2099-01-01T00:00:00Z" }, { ...post, kind: "page" },
  ];
  deps.entryTermReadRepo = { listForContent: async () => [{ termId: "art", termName: "Art & Design", taxonomyName: "Topics" }] };
  const url = await startTestServer(createApp(deps), t);
  const path = "/archive/category/art";
  const html = await (await fetch(url + path)).text();
  assert.match(html, /<title>Art &amp; Design<\/title>/);
  assert.equal(html.match(/<li>/g)?.length, 10);
  assert.match(html, /rel="next"/);
  const second = await (await fetch(url + path + "?page=2")).text();
  assert.match(second, /rel="canonical" href="[^"]*art\?page=2"/);
  assert.equal(second.match(/<li>/g)?.length, 1);
  assert.doesNotMatch(html + second, /withheld-title-unique|withheld-slug-unique/);
  for (const suffix of ["/category/missing", "/tag/art", "/category/art?page=3"]) {
    assert.equal((await fetch(url + "/archive" + suffix)).status, 404);
  }
  const override = await termArchive({ deps, kind: "category", id: "art", page: 1, template: "<article>{{title}}{{posts}}</article>" });
  assert.match(override ?? "", /<article>Art &amp; Design<ul>/);
});
