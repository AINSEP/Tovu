import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { type PostRecord, type PostRepoPort, ROOT_SLUG } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { MemberSessionRecord } from "@jini-ai/user-management/members/types";
import { InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";
import type { DiscoveredTheme } from "#src/features/theme/index";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

/**
 * @file End-to-end coverage for the post-previews marker (2026-09-03) — the `{"type":"post-previews"}`
 * marker `features/theme/static-render.ts`'s `injectPostPreviewsEmbeds` resolves, wired through
 * `server/inbound/public-http/routes/site/pages.ts`'s `resolvePostPreviewsForRender`. Same real-HTTP,
 * in-memory-repo technique `static-menu-embed-resolution.test.ts` (this directory) already uses for
 * the sibling `{"type":"menu"}` marker.
 *
 * Covers: the marker renders real published posts; member-gated posts are excluded exactly as the
 * home listing excludes them (ADR-030 §4); a marker's own `limit` is respected; a page WITHOUT the
 * marker triggers no bounded post-previews query at all and renders unaffected; a Page claiming the
 * reserved `/` root slug never appears in a listing.
 */

const WORKSPACE_ID = createRouteDeps().workspaceId;
const RAW_MEMBER_TOKEN = "test-raw-member-session-token-for-post-previews";

function themeWithPostPreviewsMarker(markerConfig = '{"type":"post-previews","limit":6}'): DiscoveredTheme {
  const marker = `<div class="grid" data-embed-config='${markerConfig}'>fallback card</div>`;
  return {
    manifest: {
      id: "static-post-previews-test-theme",
      name: "Static Post Previews Test Theme",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      templates: [],
      // Off by default (2026-08-30 owner decision) — opt the two pages under test in explicitly.
      publishedPages: ["blog", "about"],
    },
    dir: "/nonexistent/post-previews-test-theme",
    tokens: {},
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      index: "<html><body><main>home</main></body></html>",
      blog: `<html><body>${marker}<main>blog</main></body></html>`,
      // Deliberately carries NO post-previews marker — the "pay for the query only when present"
      // control page.
      about: "<html><body><main>about, no marker here</main></body></html>",
    },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  } as unknown as DiscoveredTheme;
}

function publishedPost(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "post-1",
    workspaceId: WORKSPACE_ID,
    title: "A real published post",
    slug: "a-real-published-post",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-09-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as PostRecord;
}

function activeMemberSession(): MemberSessionRecord {
  return {
    id: "session-post-previews-test",
    workspaceId: WORKSPACE_ID,
    memberId: "member-post-previews-test-1",
    tokenHash: createHash("sha256").update(RAW_MEMBER_TOKEN).digest("hex"),
    createdAt: "2026-09-02T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

/** Wraps a real `PostRepoPort`, counting `listPublishedPreviews` calls — the observable proof that
 *  the route layer skips the bounded post-previews query entirely for a page carrying no marker
 *  (REQ 2), rather than merely asserting on rendered output. */
class CountingPostRepo implements PostRepoPort {
  listPublishedPreviewsCalls = 0;
  previewRequests: { workspaceId: string; limit: number; nowIso?: string }[] = [];
  constructor(private readonly inner: PostRepoPort) {}
  findById(required: { workspaceId: string; id: string }) {
    return this.inner.findById(required);
  }
  findBySlug(required: { workspaceId: string; slug: string }) {
    return this.inner.findBySlug(required);
  }
  list(required: { workspaceId: string }) {
    return this.inner.list(required);
  }
  listPublishedPreviews(required: { workspaceId: string; limit: number; nowIso?: string }) {
    this.listPublishedPreviewsCalls += 1;
    this.previewRequests.push(required);
    return this.inner.listPublishedPreviews(required);
  }
  save(record: PostRecord) {
    return this.inner.save(record);
  }
  softDelete(required: { workspaceId: string; id: string; deletedAt: string; updatedAt: string; version: number }) {
    return this.inner.softDelete(required);
  }
  readAutosave(required: { workspaceId: string; id: string }) {
    return this.inner.readAutosave(required);
  }
  writeAutosave(required: Parameters<PostRepoPort["writeAutosave"]>[0]) {
    return this.inner.writeAutosave(required);
  }
  clearAutosave(required: { workspaceId: string; id: string }) {
    return this.inner.clearAutosave(required);
  }
  saveIfVersion(required: Parameters<PostRepoPort["saveIfVersion"]>[0]) {
    return this.inner.saveIfVersion(required);
  }
  hardDelete(required: Parameters<PostRepoPort["hardDelete"]>[0]) {
    return this.inner.hardDelete(required);
  }
  appendRevision(input: Parameters<PostRepoPort["appendRevision"]>[0]) {
    return this.inner.appendRevision(input);
  }
  listRevisions(required: Parameters<PostRepoPort["listRevisions"]>[0]) {
    return this.inner.listRevisions(required);
  }
  transaction<T>({ fn }: { fn: () => Promise<T> }, _optional: Record<string, never> = {}) {
    return this.inner.transaction({ fn });
  }
}

/** The route stamps each preview query with the request's own `nowIso` (scheduled publishing,
 *  2026-10-05) — a wall-clock value, so it is checked for shape here, not pinned. */
function assertPreviewRequests(repo: CountingPostRepo, expected: { workspaceId: string; limit: number }[]): void {
  assert.deepEqual(repo.previewRequests.map(({ workspaceId, limit }) => ({ workspaceId, limit })), expected);
  for (const { nowIso } of repo.previewRequests) assert.match(nowIso ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
}

async function startServer(overrides: Partial<ReturnType<typeof createRouteDeps>>) {
  const deps = { ...createRouteDeps(), ...overrides };
  const server = createServer(createApp(deps));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test("GET /blog: the post-previews marker renders real published posts, replacing the theme's authored fallback", async (t) => {
  const posts = [
    publishedPost({ id: "post-a", slug: "post-a", title: "Post A", updatedAt: "2026-09-01T00:00:00.000Z" }),
    publishedPost({ id: "post-b", slug: "post-b", title: "Post B", updatedAt: "2026-08-01T00:00:00.000Z" }),
  ];
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/blog`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Post A/, "a real published post must appear in the marker's output");
  assert.match(html, /Post B/);
  assert.match(html, /href="\/post-a"/, "a preview must link to the post's real public path");
  assert.doesNotMatch(html, /fallback card/, "real posts must replace the theme's authored fallback, not sit alongside it");
});

test("GET /blog: a draft post never appears in the marker's output", async (t) => {
  const posts = [
    publishedPost({ id: "published", slug: "published", title: "Published Title" }),
    publishedPost({ id: "draft", slug: "draft", title: "Draft Title", status: "draft" }),
  ];
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/blog`);
  const html = await res.text();
  assert.match(html, /Published Title/);
  assert.doesNotMatch(html, /Draft Title/, "a draft must never reach a public listing");
});

test("GET /blog: a members-only post is excluded from an anonymous visitor's previews, exactly like the home listing", async (t) => {
  const gated = publishedPost({
    id: "gated",
    slug: "gated-post",
    title: "Members Only Preview Post",
    memberAccessJson: JSON.stringify({ visibility: "members" }),
  });
  const publicPost = publishedPost({ id: "public", slug: "public-post", title: "Public Preview Post" });
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: new InMemoryPostRepo({}, { initialRows: [gated, publicPost] }) });
  t.after(() => closeServer(server));

  const anonRes = await fetch(`${baseUrl}/blog`);
  const anonHtml = await anonRes.text();
  assert.match(anonHtml, /Public Preview Post/, "positive control: a public post must still render");
  assert.doesNotMatch(anonHtml, /Members Only Preview Post/, "a gated post must not advertise its title to an anonymous visitor");

  const { server: memberServer, baseUrl: memberBaseUrl } = await startServer({
    themes: [themeWithPostPreviewsMarker()],
    postRepo: new InMemoryPostRepo({}, { initialRows: [gated, publicPost] }),
    memberSessionRepo: new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession()] }),
  });
  t.after(() => closeServer(memberServer));
  const memberRes = await fetch(`${memberBaseUrl}/blog`, { headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` } });
  const memberHtml = await memberRes.text();
  assert.match(memberHtml, /Members Only Preview Post/, "an entitled, signed-in member DOES see the gated post in previews");
});

test("GET /blog: the marker's own limit bounds how many posts render", async (t) => {
  const posts = [1, 2, 3].map((n) =>
    publishedPost({ id: `post-${n}`, slug: `post-${n}`, title: `Limit Test Post ${n}`, updatedAt: `2026-0${n}-01T00:00:00.000Z` })
  );
  const { server, baseUrl } = await startServer({
    themes: [themeWithPostPreviewsMarker('{"type":"post-previews","limit":2}')],
    postRepo: new InMemoryPostRepo({}, { initialRows: posts }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/blog`);
  const html = await res.text();
  // Newest display date first (post-3, post-2); the oldest (post-1) must be excluded by the limit.
  assert.match(html, /Limit Test Post 3/);
  assert.match(html, /Limit Test Post 2/);
  assert.doesNotMatch(html, /Limit Test Post 1/, "a marker with limit=2 must show only its two most recent posts");
});

test("GET /blog: malformed, oversized and distinct marker limits stay bounded independently", async (t) => {
  const posts = Array.from({ length: 30 }, (_, i) => publishedPost({ id: `bounded-${i}`, slug: `bounded-${i}`, title: `Bounded Post ${i}`, updatedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString() }));
  const repo = new CountingPostRepo(new InMemoryPostRepo({}, { initialRows: posts }));
  const theme = themeWithPostPreviewsMarker();
  theme.pages.blog = '<html><body><section id="small" data-embed-config=\'{"type":"post-previews","limit":2}\'>small fallback</section><section id="invalid" data-embed-config=\'{"type":"post-previews","limit":"bad"}\'>invalid fallback</section><section id="large" data-embed-config=\'{"type":"post-previews","limit":999999}\'>large fallback</section></body></html>';
  const { server, baseUrl } = await startServer({ themes: [theme], postRepo: repo });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/blog`);
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const [id, count] of [["small", 2], ["invalid", 6], ["large", 24]] as const) {
    const section = new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)<\\/section>`).exec(html);
    assert.ok(section, `${id} marker must render`);
    const slugs = [...section[1].matchAll(/href="\/(bounded-\d+)"/g)].map((match) => match[1]);
    assert.deepEqual(slugs, Array.from({ length: count }, (_, i) => `bounded-${29 - i}`));
  }
  // One shared batch at the widest limit; `readListingBatch` reads one extra row to learn "has more".
  assertPreviewRequests(repo, [{ workspaceId: WORKSPACE_ID, limit: 25 }]);
});

test("GET /blog: zero visible previews preserve the authored fallback", async (t) => {
  const repo = new CountingPostRepo(new InMemoryPostRepo({}, { initialRows: [
    publishedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) }),
  ] }));
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: repo });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/blog`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<div class="grid"[^>]*>fallback card<\/div>/);
  assert.doesNotMatch(html, /class="post-card"|A real published post/);
  assertPreviewRequests(repo, [{ workspaceId: WORKSPACE_ID, limit: 7 }]);
});

test("GET /about: a page WITHOUT the post-previews marker triggers NO bounded query and renders unaffected", async (t) => {
  const countingRepo = new CountingPostRepo(new InMemoryPostRepo({}, { initialRows: [publishedPost()] }));
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: countingRepo });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/about`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /about, no marker here/, "the page must render exactly as authored");
  assert.equal(countingRepo.listPublishedPreviewsCalls, 0, "a page carrying no post-previews marker must never trigger the bounded posts query");
});

test("GET /blog: a Page claiming the reserved '/' root slug never appears in the previews listing", async (t) => {
  const rootPage = publishedPost({
    id: "root-page",
    slug: ROOT_SLUG,
    title: "Root Page Title Must Never Appear In Previews",
    kind: "page",
  });
  const realPost = publishedPost({ id: "real-post", slug: "real-post", title: "Real Post Title" });
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: new InMemoryPostRepo({}, { initialRows: [rootPage, realPost] }) });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/blog`);
  const html = await res.text();
  assert.match(html, /Real Post Title/, "positive control: a real post still renders");
  assert.doesNotMatch(html, /Root Page Title Must Never Appear In Previews/, "a Page (kind: \"page\"), including the one claiming '/', must never appear in a post-previews listing");
});

test("GET /blog: a preview card dates a post by its publishAt (go-live time), not updatedAt", async (t) => {
  const posts = [
    publishedPost({ id: "went-live", slug: "went-live", title: "Went Live", publishAt: "2026-07-04T12:00:00.000Z", updatedAt: "2026-09-01T12:00:00.000Z" }),
  ];
  const { server, baseUrl } = await startServer({ themes: [themeWithPostPreviewsMarker()], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) });
  t.after(() => closeServer(server));

  const html = await (await fetch(`${baseUrl}/blog`)).text();
  assert.match(html, /<time datetime="2026-07-04T12:00:00\.000Z">Jul 4, 2026<\/time>/);
  assert.doesNotMatch(html, /Sep 1, 2026/);
});

test("GET /blog: a see-more listing pages 12 at a time through /blog/_more/<key>/<after>, skipping gated posts", async (t) => {
  const posts = Array.from({ length: 30 }, (_, i) => publishedPost({ id: `more-${i}`, slug: `more-${i}`, title: `More ${i}`, publishAt: new Date(Date.UTC(2026, 0, 30 - i)).toISOString() }));
  // Newest of all, but members-only: skipped, and the cursor moves past it.
  posts.push(publishedPost({ id: "gated", slug: "gated", title: "Gated", publishAt: "2026-03-01T00:00:00.000Z", memberAccessJson: JSON.stringify({ visibility: "members" }) }));
  const theme = themeWithPostPreviewsMarker();
  theme.pages.blog = `<html><body><div class="grid" data-jini-see-more data-embed-config='{"type":"post-previews","limit":12}'>fallback card</div></body></html>`;
  const { server, baseUrl } = await startServer({ themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) });
  t.after(() => closeServer(server));
  const slugsIn = (html: string) => [...html.matchAll(/href="\/(more-\d+|gated)"/g)].map((m) => m[1]);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `more-${from + i}`);

  const page = await (await fetch(`${baseUrl}/blog`)).text();
  assert.deepEqual(slugsIn(page), range(0, 12));
  assert.match(page, /<div class="grid" data-jini-listing="1"[^>]*><!--jini-listing:1-->/);
  assert.match(page, /<button type="button" class="jini-see-more" data-jini-more="1" data-jini-more-href="\/blog\/_more\/1\/13"[^>]* hidden>See more<\/button>/);
  assert.equal(page.split("data-jini-see-more-script").length, 2, "one inline script per page");

  const second = await fetch(`${baseUrl}/blog/_more/1/13`);
  assert.equal(second.status, 200);
  const secondHtml = await second.text();
  assert.match(secondHtml, /<meta name="robots" content="noindex">/);
  assert.deepEqual(slugsIn(secondHtml), range(12, 24));
  assert.match(secondHtml, /data-jini-more="1" data-jini-more-href="\/blog\/_more\/1\/25"/);
  assert.doesNotMatch(secondHtml, /<main|data-jini-see-more-script/, "a batch is the items only, not the page");

  const last = await (await fetch(`${baseUrl}/blog/_more/1/25`)).text();
  assert.deepEqual(slugsIn(last), range(24, 30));
  assert.doesNotMatch(last, /data-jini-more/, "the last batch carries no next link");

  for (const path of ["/blog/_more/9/12", "/about/_more/1/12", "/blog/_more/1/x", "/blog/page/2", "/nope/_more/1/12"]) {
    assert.equal((await fetch(`${baseUrl}${path}`)).status, 404, path);
  }
});

test("GET /blog: a listing with a <template data-jini-card> pages as JSON through /blog/_more/<key>/<after>.json, public fields only", async (t) => {
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello <b>world</b>" }] }] };
  const posts = Array.from({ length: 14 }, (_, i) =>
    publishedPost({ id: `json-${i}`, slug: `json-${i}`, title: `Json ${i}`, publishAt: new Date(Date.UTC(2026, 0, 30 - i)).toISOString(), bodyJson: body, author: "Ada", showAuthor: i === 12 })
  );
  posts.push(publishedPost({ id: "gated", slug: "gated", title: "Gated", publishAt: "2026-01-01T12:00:00.000Z", memberAccessJson: JSON.stringify({ visibility: "members" }) }));
  const card = '<template data-jini-card><article class="post-card"><h3><a data-field="title" data-field-href="href"></a></h3></article></template>';
  const theme = themeWithPostPreviewsMarker();
  theme.pages.blog = `<html><body><div class="grid" data-jini-see-more data-embed-config='{"type":"post-previews","limit":12}'>${card}fallback card</div></body></html>`;
  const { server, baseUrl } = await startServer({ themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: posts }) });
  t.after(() => closeServer(server));

  const page = await (await fetch(`${baseUrl}/blog`)).text();
  assert.ok(page.includes(`data-jini-listing="1" data-embed-config='{"type":"post-previews","limit":12}'>${card}<!--jini-listing:1-->`), "the card template stays in the listing, before the server-rendered first batch");
  assert.match(page, /data-jini-more-href="\/blog\/_more\/1\/12\.json"/);

  const res = await fetch(`${baseUrl}/blog/_more/1/12.json`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  const json = (await res.json()) as { items: Record<string, unknown>[]; nextCursor: number | null };
  assert.deepEqual(json.items.map((item) => item.title), ["Json 12", "Json 13"], "the gated post is skipped");
  assert.equal(json.nextCursor, null, "the last batch has no next cursor");
  assert.deepEqual(json.items[0], {
    title: "Json 12",
    href: "/json-12",
    date: "2026-01-18T00:00:00.000Z",
    dateLabel: json.items[0]!.dateLabel,
    excerpt: "Hello <b>world</b>",
    cover: null,
    terms: [],
    author: "Ada",
  });
  assert.equal("author" in json.items[1]!, false, "a hidden byline never enters the JSON");
  assert.deepEqual(Object.keys(json.items[1]!).sort(), ["cover", "date", "dateLabel", "excerpt", "href", "terms", "title"]);

  const first = (await (await fetch(`${baseUrl}/blog/_more/1/0.json`)).json()) as { items: unknown[]; nextCursor: number | null };
  assert.equal(first.items.length, 12);
  assert.equal(first.nextCursor, 12);
  assert.equal((await fetch(`${baseUrl}/blog/_more/2/0.json`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/about/_more/1/0.json`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/blog/_more/1/12`)).status, 200, "the HTML batch still answers");
});
