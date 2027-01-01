import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import express from "express";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { contentKernel } from "#src/platform/db/content-kernel";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { registerTermArchive, termArchive } from "../../term-archive.js";

async function archiveSite() {
  const deps = createRouteDeps();
  const common = { status: "active", version: 1, updatedAt: "2025-01-01T00:00:00Z" };
  await deps.taxonomyRepo.insert({ ...common, id: "topics", name: "Topics", hierarchical: true });
  await deps.termRepo.insert({ ...common, id: "art", name: "Art & Design", taxonomyId: "topics", parentId: null });
  return deps;
}

async function assignedPosts() {
  const deps = await archiveSite();
  const post = buildPostRecord({ workspaceId: deps.workspaceId, title: "withheld-title-unique", slug: "withheld-slug-unique" });
  const rows = [
    ...Array.from({ length: 11 }, (_, i) => ({ ...post, slug: "story-" + i, title: "Story " + i })),
    { ...post, status: "draft" as const }, { ...post, status: "private" as typeof post.status }, { ...post, memberAccessJson: '{"visibility":"members"}' },
    { ...post, deletedAt: post.updatedAt }, { ...post, publishAt: "2099-01-01T00:00:00Z" }, { ...post, kind: "page" as const },
  ];
  for (const [i, row] of rows.entries()) {
    const id = String(i);
    await deps.postRepo.save({ ...row, id, slug: row.slug + "-" + id });
    await deps.entryTermRepo.upsert({ contentType: row.kind, contentId: id, termId: "art", addedAt: post.updatedAt });
  }
  return deps;
}

function archiveList(document: string) {
  const list = document.match(/<main><h1>[^<]+<\/h1><p>[^<]+<\/p>(<ul>.*?<\/ul>)/s);
  assert.ok(list, "Archive markup must contain a post list after the heading and introduction");
  return list[1];
}

test("archive filters before paging, supports theme markup and rejects missing terms", async t => {
  const deps = await assignedPosts();
  const url = await startTestServer(createApp(deps), t);
  const path = "/archive/category/art";
  const html = await (await fetch(url + path)).text();
  assert.match(html, /<title>Art &amp; Design<\/title>/);
  assert.equal(archiveList(html).match(/<li>/g)?.length, 10);
  assert.match(html, /rel="next"/);
  const second = await (await fetch(url + path + "?page=2")).text();
  assert.match(second, /rel="canonical" href="[^"]*art\?page=2"/);
  assert.equal(archiveList(second).match(/<li>/g)?.length, 1);
  assert.doesNotMatch(html + second, /withheld-title-unique|withheld-slug-unique/);
  for (const suffix of ["/category/missing", "/tag/art", "/category/art?page=3"]) {
    assert.equal((await fetch(url + "/archive" + suffix)).status, 404);
  }
  const override = await termArchive({ deps, kind: "category", id: "art", page: 1, template: "<article>{{title}}{{posts}}</article>" });
  assert.match(override ?? "", /<article>Art &amp; Design<ul>/);
});

test("theme shell and pagination head survive both default and custom archive bodies", async t => {
  const deps = await assignedPosts();
  const partials: Record<string, string> = {};
  deps.themes = [{
    manifest: { id: "archive-style", name: "Archive Style", tier: "static", version: "1.0.0", templates: [] },
    status: "valid", source: "site", tokens: {}, tokensLight: {}, css: ".archive-brand { color: navy }",
    templates: {}, pages: {}, liquidTemplates: {}, handlebarsTemplates: {}, partials, errors: [],
  } as unknown as typeof deps.themes[number]];
  const url = await startTestServer(createApp(deps), t) + "/archive/category/art";
  const first = await (await fetch(url)).text();
  partials["term-archive"] = "<section>{{title}}{{posts}}{{pagination}}</section>";
  const last = await (await fetch(url + "?page=2")).text();
  for (const html of [first, last]) {
    assert.match(html, /<header class="site-header"/);
    assert.match(html, /<footer class="site-footer"/);
    assert.match(html, /\.archive-brand/);
    const head = html.split("</head>")[0];
    assert.equal(head.match(/<title>/g)?.length, 1);
    assert.match(head, /name="description"/);
    assert.match(head, /rel="canonical"/);
  }
  assert.match(first.split("</head>")[0], /<link rel="next" href="[^"]*art\?page=2"/);
  assert.match(last.split("</head>")[0], /<link rel="prev" href="[^"]*art"/);
  assert.match(last, /<section>Art &amp; Design — Page 2<ul>/);
});

test("archive misses reach the next route with the original path", async t => {
  const deps = await archiveSite();
  const app = express();
  registerTermArchive({ app, deps });
  app.use((req, res) => { res.status(404).send("site fallback " + req.originalUrl); });
  const url = await startTestServer(app, t);
  for (const suffix of ["missing", "art?page=2", "art?page=0"]) {
    const path = "/archive/category/" + suffix;
    assert.equal(await (await fetch(url + path)).text(), "site fallback " + path);
  }
});

test("archive reads stay bounded as the site grows from 20 to 420 posts", async t => {
  const deps = await archiveSite();
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  const kernel = contentKernel({ store: db });
  deps.contentKernel = kernel;
  const workspace_id = deps.workspaceId;
  const updated_at = "2025-01-01T00:00:00Z";
  const query = t.mock.method(kernel, "run");
  const scan = t.mock.method(deps.seoDeps.postRepo, "list");
  const byPost = t.mock.method(deps.entryTermRepo, "listForContent");
  const reads = [];
  for (const start of [0, 20, 120, 220, 320]) {
    const rows = Array.from({ length: start ? 100 : 20 }, (_, i) => ({
      id: String(start + i).padStart(4, "0"), workspace_id, title: "Story " + (start + i), slug: "story-" + (start + i),
      updated_at, version: 1, status: "published", kind: "post", body_json: "{}",
      member_access_json: i === 0 ? '{"visibility":"members"}' : null,
    }));
    await kernel.run(q => q.insertInto("posts").values(rows).execute());
    await kernel.run(q => q.insertInto("entry_terms").values(rows.map(row => ({
      content_id: row.id, workspace_id, content_type: "post", term_id: "art", added_at: updated_at,
    }))).execute());
    if (start !== 0 && start !== 320) continue;
    query.mock.resetCalls();
    const html = await termArchive({ deps, kind: "category", id: "art", page: 1 });
    reads.push(query.mock.callCount());
    assert.equal(scan.mock.callCount(), 0, "never load the site's post bodies");
    assert.equal(byPost.mock.callCount(), 0);
    assert.equal(archiveList(html ?? "").match(/<li>/g)?.length, 10);
    assert.match(html ?? "", /Story 10</);
    assert.doesNotMatch(html ?? "", /Story 0</);
  }
  assert.ok(reads[0] > 0 && reads[0] <= 2, "The small archive must use one or two queries");
  assert.equal(reads[0], reads[1]);
  assert.deepEqual(reads, [1, 1]);
});
