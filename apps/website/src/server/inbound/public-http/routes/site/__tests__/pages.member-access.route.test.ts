import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import type { Request } from "express";

import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import { createMemberAccessResolver } from "@jini-ai/user-management/members/access-resolver";
import type { MemberAccessResolver } from "@jini-ai/user-management/members/ports";
import type { MemberContext } from "@jini-ai/user-management/members/types";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { decidePostMemberAccess, filterVisiblePosts, resolveMemberContextForRequest } from "../pages/render-context/member-access.js";
import type { MemberSessionRecord } from "@jini-ai/user-management/members/types";
import { InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";
import { loadTheme, type DiscoveredTheme } from "#src/features/theme/index";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { assertDefaultConsentPage } from "#src/server/__tests__/helpers/default-consent-page";

/**
 * @file Regression coverage for the 2026-09-02 member-gating dispatch (ADR-030 §4).
 *
 * `MemberAccessResolver.decide()` (`features/members/access-resolver.ts`) previously had ZERO
 * production call sites — every `.decide(` call in the repo lived only in
 * `features/members/__tests__/access-resolver.test.ts`. This file proves the wiring added to
 * `pages.ts`'s `GET /` and `GET /:slug` handlers: the single-post gate (a denied visitor gets the
 * same 404 a missing slug gets, never a distinguishable response) AND the post-list filter (a
 * members-only post must not advertise its title/link on the ungated home/nav listing even while its
 * own page 404s — gating only the direct page fetch would be protection that looks real and isn't).
 *
 * Real HTTP requests via `createApp`, in-memory repos — same technique `pages.route.test.ts`
 * (same directory) already uses for this route family.
 */

const WORKSPACE_ID = createRouteDeps().workspaceId;
const RAW_MEMBER_TOKEN = "test-raw-member-session-token-for-gating-regression";

function memberGatedPost(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "post-member-gating-test",
    workspaceId: WORKSPACE_ID,
    title: "Members Only Post",
    slug: "members-only-post",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-09-02T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as PostRecord;
}

function activeMemberSession(): MemberSessionRecord {
  return {
    id: "session-member-gating-test",
    workspaceId: WORKSPACE_ID,
    memberId: "member-gating-test-1",
    // Same `createHash("sha256").update(rawToken).digest("hex")` shape `access-resolver.ts`'s own
    // (private) `hashToken` uses — duplicated here deliberately rather than importing it, the same
    // "each side owns its own copy of a one-line hash" precedent that file's own header documents.
    tokenHash: createHash("sha256").update(RAW_MEMBER_TOKEN).digest("hex"),
    createdAt: "2026-09-02T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

async function startServer(overrides: Partial<ReturnType<typeof createRouteDeps>>) {
  const deps = { ...createRouteDeps(), ...overrides };
  const server = createServer(createApp(deps));
  server.listen(0);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

for (const deniedIndex of [0, 1, 2]) {
  test(`the member listing removes a denied post at index ${deniedIndex} without reordering or mutating public rows`, () => {
    const resolver = createMemberAccessResolver({ deps: createRouteDeps() });
    const context: MemberContext = { isAuthenticated: false, activeTierIds: [], isPaid: false };
    const first = memberGatedPost({ id: "public-first", slug: "z-first", title: "First" });
    const last = memberGatedPost({ id: "public-last", slug: "a-last", title: "Last" });
    const denied = memberGatedPost({ id: "denied", memberAccessJson: '{"visibility":"members"}' });
    const posts = [first, last];
    posts.splice(deniedIndex, 0, denied);
    const before = structuredClone(posts);
    const visible = filterVisiblePosts({ resolver, posts, context });
    assert.deepEqual(visible.map(post => post.id), ["public-first", "public-last"]);
    assert.equal(visible[0], first);
    assert.equal(visible[1], last);
    assert.deepEqual(posts, before);
  });
}

test("a malformed stored member policy fails closed with its reason while a legacy null policy remains public", () => {
  const resolver = createMemberAccessResolver({ deps: createRouteDeps() });
  const context: MemberContext = { isAuthenticated: false, activeTierIds: [], isPaid: false };
  const denied = decidePostMemberAccess({ resolver, context, post: memberGatedPost({ memberAccessJson: "{broken" }) });
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "unknown_visibility");
  assert.equal(decidePostMemberAccess({ resolver, context, post: memberGatedPost({ memberAccessJson: null }) }).allowed, true);
});

test("the member-context adapter forwards this workspace, the decoded session token and a pinned request time", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-28T12:34:56.000Z") });
  const calls: Parameters<MemberAccessResolver["resolveContext"]>[0][] = [];
  const context: MemberContext = { isAuthenticated: true, memberId: "member-42", activeTierIds: ["gold"], isPaid: true };
  const resolver = portFake<MemberAccessResolver>({
    resolveContext: async (required: Parameters<MemberAccessResolver["resolveContext"]>[0]) => { calls.push(required); return context; },
  });
  const deps = { ...createRouteDeps(), workspaceId: "member-workspace" };
  const req = portFake<Request>({ headers: { cookie: "other=ignored; tovu_member_session=member%2Ftoken" } });
  assert.equal(await resolveMemberContextForRequest({ req, deps, resolver }), context);
  assert.deepEqual(calls, [{ workspaceId: "member-workspace", sessionToken: "member/token", nowIso: "2026-11-28T12:34:56.000Z" }]);
});

function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test("GET /:slug -- an anonymous visitor is 404'd for a members-only post", async (t) => {
  const post = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const { server, baseUrl } = await startServer({ postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 404, "an anonymous visitor must not be able to read a members-only post");
});

test("GET /:slug -- a signed-in member CAN read a members-only post", async (t) => {
  const post = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const { server, baseUrl } = await startServer({
    postRepo: new InMemoryPostRepo({}, { initialRows: [post] }),
    memberSessionRepo: new InMemoryMemberSessionRepo({}, { initialRows: [activeMemberSession()] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`, {
    headers: { cookie: `tovu_member_session=${RAW_MEMBER_TOKEN}` },
  });
  assert.equal(res.status, 200, "a signed-in member holding no tier at all must still read a members-only post");
  const html = await res.text();
  assert.match(html, /Members Only Post/, "the gated post's own page must render its real content for an entitled member");
});

test("GET / -- a members-only post's title does not appear in the anonymous home/nav listing", async (t) => {
  // The shipped default theme ("basic") is `tier: "static"` — its home route serves a hand-authored
  // static `pages/index.html` and never touches `ctx.posts` at all, so it can't prove this fix one
  // way or the other. `themes/dispatch` (loaded the same way `render.test.ts`'s own "renders the
  // live themes/dispatch home page: ... entry grid ..." test does) is a `templated`-tier Tier-2
  // demonstrator whose home page genuinely loops over `posts` and prints each title — the real
  // surface `filterVisiblePosts` has to reach for this test to mean anything.
  const theme = loadTheme({
    themeDir: path.join(process.cwd(), "development", "fixtures", "theme-archive", "dispatch"),
    id: "dispatch",
    source: "built-in",
  });
  assert.equal(theme.status, "valid", `expected dispatch to load valid, got errors: ${JSON.stringify(theme.errors)}`);

  const gatedPost = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const publicPost = memberGatedPost({ id: "post-member-gating-public-control", slug: "public-control-post", title: "Public Control Post" });
  const { server, baseUrl } = await startServer({
    themes: [theme],
    postRepo: new InMemoryPostRepo({}, { initialRows: [gatedPost, publicPost] }),
  });
  t.after(() => closeServer(server));

  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  const html = await res.text();
  // Positive control FIRST: proves the entry list actually renders posts at all on this theme, so
  // the negative assertion below can't false-pass because nothing rendered.
  assert.match(html, /Public Control Post/, "a public post must still appear in the entry list (positive control)");
  assert.doesNotMatch(
    html,
    /Members Only Post/,
    "a gated post must not advertise its title on the ungated home listing even though its own page 404s"
  );
});

test("GET /:slug -- a NULL memberAccessJson post still renders publicly (pre-existing behavior, unchanged)", async (t) => {
  const post = memberGatedPost(); // memberAccessJson left unset -> NULL column, decodes as public
  const { server, baseUrl } = await startServer({ postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) });
  t.after(() => closeServer(server));

  const res = await fetch(`${baseUrl}/${post.slug}`);
  assert.equal(res.status, 200, "a post with no member-access value ever set must keep rendering publicly, unchanged");
});

for (const tokenKind of ["unknown", "expired"] as const) {
  test(`GET /:slug and / -- an ${tokenKind} member cookie cannot expose gated content`, async (t) => {
    const theme = loadTheme({
      themeDir: path.join(process.cwd(), "development", "fixtures", "theme-archive", "dispatch"),
      id: "dispatch",
      source: "built-in",
    });
    assert.equal(theme.status, "valid");
    const gated = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
    const publicPost = memberGatedPost({ id: "public-control", slug: "public-control", title: "Public Control Post" });
    const session = activeMemberSession();
    if (tokenKind === "expired") session.expiresAt = "2000-01-01T00:00:00.000Z";
    const { server, baseUrl } = await startServer({
      themes: [theme],
      postRepo: new InMemoryPostRepo({}, { initialRows: [gated, publicPost] }),
      memberSessionRepo: new InMemoryMemberSessionRepo({}, { initialRows: [session] }),
    });
    t.after(() => closeServer(server));
    const cookie = `tovu_member_session=${tokenKind === "unknown" ? "forged-member-token" : RAW_MEMBER_TOKEN}`;

    const anonymousPost = await fetch(`${baseUrl}/${gated.slug}`);
    assert.equal(anonymousPost.status, 404);
    const anonymousPostHtml = await anonymousPost.text();
    const denied = await fetch(`${baseUrl}/${gated.slug}`, { headers: { cookie } });
    assert.equal(denied.status, 404);
    const deniedHtml = await denied.text();
    assert.equal(assertDefaultConsentPage({ html: deniedHtml }).stableHtml,
      assertDefaultConsentPage({ html: anonymousPostHtml }).stableHtml, "invalid sessions must get the anonymous denial, including the same default consent state");
    assert.doesNotMatch(deniedHtml, /Members Only Post/);

    const anonymousHome = await fetch(baseUrl);
    assert.equal(anonymousHome.status, 200);
    assert.match(await anonymousHome.text(), /Public Control Post/);
    const home = await fetch(baseUrl, { headers: { cookie } });
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /Public Control Post/, "positive control: the listing really renders posts");
    assert.doesNotMatch(html, /Members Only Post|members-only-post/);
  });
}

test("malformed member cookies do not turn a gated page into a 500", async t => {
  const post = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const { server, baseUrl } = await startServer({ postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) });
  t.after(() => closeServer(server));
  const response = await fetch(`${baseUrl}/${post.slug}`, { headers: { cookie: "tovu_member_session=%E0%A4%A" } });
  assert.equal(response.status, 404);
});

test("consuming a form flash appends its clearing cookie without replacing an earlier cookie", async t => {
  const express = (await import("express")).default;
  const deps = createRouteDeps();
  const app = express();
  app.use((_req, res, next) => { res.cookie("upstream", "kept", { path: "/" }); next(); });
  app.use(createApp(deps));
  const server = createServer(app);
  server.listen(0);
  await once(server, "listening");
  t.after(() => closeServer(server));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const flash = encodeURIComponent(JSON.stringify({ slug: "contact", values: { name: "Ada" } }));
  const response = await fetch(`${baseUrl}/`, { headers: { cookie: `tovu_form_flash=${flash}` } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.headers.getSetCookie(), [
    "upstream=kept; Path=/",
    "tovu_form_flash=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax",
  ]);
});

/** A static-tier theme that ships its own `pages/404.html` (and no page at the gated post's slug). */
function staticThemeWithThemed404(): DiscoveredTheme {
  return {
    manifest: { id: "static-404-gating-theme", name: "Static 404 Gating Theme", version: "1.0.0", tier: "static", engine: 1, templates: [] },
    dir: "/nonexistent/static-404-gating-theme",
    tokens: {}, tokensLight: {}, templates: {}, liquidTemplates: {}, handlebarsTemplates: {},
    pages: { index: "<html><body><main>home</main></body></html>", "404": "<html><body><main>Themed gating not found</main></body></html>" },
    partials: {}, css: "", source: "site", status: "valid", errors: [],
  } as unknown as DiscoveredTheme;
}

test("GET /:slug -- on a static theme with its own 404 page, a denied members-only post gets that themed 404, same as a missing slug", async (t) => {
  const post = memberGatedPost({ memberAccessJson: JSON.stringify({ visibility: "members" }) });
  const { server, baseUrl } = await startServer({ themes: [staticThemeWithThemed404()], postRepo: new InMemoryPostRepo({}, { initialRows: [post] }) });
  t.after(() => closeServer(server));

  const gated = await fetch(`${baseUrl}/${post.slug}`);
  const gatedHtml = await gated.text();
  assert.equal(gated.status, 404);
  assert.match(gatedHtml, /Themed gating not found/, "the theme's own 404 page renders, not the bare fallback");
  assert.doesNotMatch(gatedHtml, /Members Only Post/, "the gated post's title must not leak into the 404");

  const missing = await fetch(`${baseUrl}/no-post-at-this-slug`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Themed gating not found/, "a missing slug answers with the same themed page");
});
