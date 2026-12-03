import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { makeMemberPagePost } from "@jini-ai/cms/public-http/routes/site/member-pages";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";

import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";
import { MEMBER_SESSION_COOKIE } from "#src/server/inbound/public-http/http/members";
import { InMemoryPostRepo } from "#src/features/post/index";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { loadTheme } from "#src/features/theme/index";
import { createSeoPostPort } from "#src/features/seo/index";
import { SITE_CONSENT_DEFAULTS } from "@jini-ai/cookie-consent/site/config";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import type { RouteDeps } from "#src/server/routes/types";
import { assertVisitorFailureHtml } from "#src/server/__tests__/helpers/assert-visitor-failure";
import { assertIncidentDiagnostics, createRouteIncidentReporter, type RouteIncidentFixture } from "#src/server/__tests__/helpers/route-incident-reporter";
import { MEMBER_PAGES, registerMemberPageRoutes } from "../member-pages.js";

/**
 * @file Core's member sign-in pages (`member-pages.ts`) served through `serveVirtualPage`
 * (`pages.ts`): real HTTP via `createApp` with the shipped tovu-starter / tovu-theme themes, the
 * header "Sign in" hook (`data-member-nav`, tovu-starter's nav partial) and the member script
 * `finalizePublicPageHtml` injects on live pages but not on static exports.
 */

const starter = loadTheme({ themeDir: path.resolve("content/themes/static/tovu-starter"), id: "tovu-starter", source: "built-in" });
const managed = loadTheme({ themeDir: path.resolve("content/themes/templated/storefront"), id: "storefront", source: "built-in" });
const marketing = loadTheme({ themeDir: path.resolve("content/themes/static/tovu-theme"), id: "tovu-theme", source: "built-in" });

const memberToken = "member-page-session";
const memberCookie = `${MEMBER_SESSION_COOKIE}=${memberToken}`;

/** Exercise the real session validator without a write-service or database fixture. */
function authenticatedDeps() {
  const deps = createRouteDeps();
  deps.memberSessionRepo = new InMemoryMemberSessionRepo({}, { initialRows: [{
    id: "session-1", workspaceId: deps.workspaceId, memberId: "member-1",
    tokenHash: createHash("sha256").update(memberToken).digest("hex"),
    createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z",
  }] });
  return deps;
}

async function startServer(overrides: Partial<ReturnType<typeof createRouteDeps>>) {
  const deps = { ...createRouteDeps(), ...overrides };
  deps.seoDeps = { ...deps.seoDeps, postRepo: createSeoPostPort({ postRepo: deps.postRepo }, {}) };
  const server = createServer(createApp(deps));
  await deps.cookieConsent?.refresh?.();
  server.listen(0);
  await once(server, "listening");
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test("memberPagePost: a published html Page per member path, titled like its own heading", () => {
  for (const [route, entry] of Object.entries(MEMBER_PAGES)) {
    const post = makeMemberPagePost({ path: route, workspaceId: "ws-1", pages: MEMBER_PAGES })!;
    assert.equal(post.workspaceId, "ws-1");
    assert.equal(post.slug, route.slice(1));
    assert.equal(post.status, "published");
    assert.equal(post.kind, "page");
    assert.equal(post.bodyFormat, "html");
    assert.equal(post.bodyHtml, entry.body);
    assert.ok(entry.body.includes(`<h1>${entry.title}</h1>`), `${route}: the heading and the page title come from one source`);
    assert.doesNotMatch(entry.body, /<section data-member-view="[^"]+">/, `${route}: every view starts hidden until the script picks one`);
  }
  assert.equal(new Set(Object.values(MEMBER_PAGES).map((p) => p.id)).size, Object.keys(MEMBER_PAGES).length, "ids are distinct");
  assert.equal(makeMemberPagePost({ path: "/nope", workspaceId: "ws-1", pages: MEMBER_PAGES }), undefined);
});

test("login provider slots ship empty and hidden: core names no provider, the script fills them", () => {
  const signin = MEMBER_PAGES["/signin"]!.body, account = MEMBER_PAGES["/account"]!.body;
  assert.match(signin, /<div class="member-providers" data-member-providers hidden><div class="member-provider-list" data-member-provider-list><\/div>/);
  assert.match(signin, /<p class="member-note member-oidc-error" data-member-oidc-error role="alert" tabindex="-1" hidden><\/p>/);
  assert.match(signin, /<section data-member-view="oidc-code" hidden>[\s\S]*autocomplete="one-time-code"/);
  assert.match(account, /<div class="member-identities" data-member-identities hidden>[\s\S]*<ul class="member-identity-list" data-member-identity-list><\/ul>/);
  assert.match(account, /signs you out on your other devices/, "the connect tip says other devices are signed out");
  for (const body of [signin, account]) assert.doesNotMatch(body, /google/i);
});

for (const theme of [starter, marketing]) {
  test(`GET each member page renders in the ${theme.manifest.id} theme with the member script`, async (t) => {
    assert.equal(theme.status, "valid", JSON.stringify(theme.errors));
    const { server, baseUrl } = await startServer({ ...authenticatedDeps(), themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
    t.after(() => closeServer(server));
    for (const [route, entry] of Object.entries(MEMBER_PAGES)) {
      const res = await fetch(`${baseUrl}${route}`, {
        headers: route === "/account" ? { cookie: memberCookie } : {}, redirect: "manual",
      });
      assert.equal(res.status, 200, route);
      if (route === "/account") assert.equal(res.headers.get("cache-control"), "private, no-store");
      const html = await res.text();
      assert.ok(html.includes(entry.body), `${route}: the page body reaches the theme's content slot`);
      assert.equal(html.match(/<script data-tovu-member-auth>/g)?.length, 1, `${route}: the member script is injected once`);
      assert.match(html, /<\/footer>[\s\S]*<script data-tovu-member-auth>/, `${route}: wrapped in the theme's own chrome`);
    }
  });
}

/** Published settings exercise the real construction hook, independently of author drafts. */
function consentOverrides(enabled: boolean): Partial<RouteDeps> {
  return {
    cookieConsent: { regionResolvers: async () => [] }, siteConsentReady: Promise.resolve(),
    consentStore: {
      readPublished: async () => ({ id: "member-page-policy", actorId: "fixture", createdAt: "2026-11-06",
        config: { ...SITE_CONSENT_DEFAULTS, enabled, privacyPolicyUrl: "/privacy" } }),
      read: async () => assert.fail("Public pages must not read consent drafts"),
      saveDraft: async () => assert.fail("Public pages must not save consent drafts"),
      publish: async () => assert.fail("Public pages must not publish consent policies"),
    },
  };
}

for (const { theme, enabled } of [
  { theme: starter, enabled: true }, { theme: starter, enabled: false },
  { theme: managed, enabled: true }, { theme: managed, enabled: false },
]) {
    test(`member pages in ${theme.manifest.tier} theme construct consent assets when enabled=${enabled}`, async (t) => {
      assert.equal(theme.status, "valid", JSON.stringify(theme.errors));
      const { server, baseUrl } = await startServer({ ...authenticatedDeps(), ...consentOverrides(enabled),
        themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
      t.after(() => closeServer(server));
      for (const route of ["/signin", "/forgot-password", "/reset-password", "/account"]) {
        const response = await fetch(`${baseUrl}${route}`, { headers: route === "/account" ? { cookie: memberCookie } : {} });
        assert.equal(response.status, 200, route);
        const html = await response.text();
        if (enabled) assert.match(html, theme.manifest.tier === "static" ? /data-jini-consent-loader/ : /id="jini-consent"/, route);
        else assert.doesNotMatch(html, /data-jini-consent-loader|id="jini-consent"|\/_consent\//, route);
      }
      if (!enabled) {
        for (const route of ["/", "/missing-page"]) {
          const html = await (await fetch(`${baseUrl}${route}`)).text();
          assert.doesNotMatch(html, /data-jini-consent-loader|id="jini-consent"/, route);
        }
      }
      const context = await (await fetch(`${baseUrl}/_consent/context`)).json() as { enabled: boolean };
      assert.equal(context.enabled, enabled, "page construction and public context share the same switch");
    });
}

test("signed-out GET /account redirects to sign-in with a fixed local return path, before rendering", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [] });
  t.after(() => closeServer(server));
  for (const requestPath of ["/account", "/account/", "/account?redirect=https%3A%2F%2Fevil.example", "/account?next=%2F%2Fevil.example"]) {
    const res = await fetch(`${baseUrl}${requestPath}`, { redirect: "manual" });
    assert.equal(res.status, 303, requestPath);
    assert.equal(res.headers.get("location"), "/signin#redirect=%2Faccount");
    assert.match(res.headers.get("cache-control")!, /private.*no-store/);
    const signin = new URL(res.headers.get("location")!, baseUrl);
    assert.equal(signin.origin, baseUrl);
    assert.equal(new URLSearchParams(signin.hash.slice(1)).get("redirect"), "/account");
  }
});

test("unknown, expired and revoked member sessions cannot render /account", async (t) => {
  const deps = authenticatedDeps();
  const session = (await deps.memberSessionRepo.listByMember({ workspaceId: deps.workspaceId, memberId: "member-1" }))[0]!;
  const { server, baseUrl } = await startServer({ ...deps, themes: [starter] });
  t.after(() => closeServer(server));
  for (const cookie of [`${MEMBER_SESSION_COOKIE}=forged`, "tovu_session=admin-only"]) {
    const res = await fetch(`${baseUrl}/account`, { headers: { cookie }, redirect: "manual" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/signin#redirect=%2Faccount");
  }
  for (const invalid of [{ ...session, expiresAt: "2000-01-01T00:00:00.000Z" },
    { ...session, revokedAt: "2026-01-02T00:00:00.000Z" }]) {
    await deps.memberSessionRepo.save(invalid);
    const res = await fetch(`${baseUrl}/account`, { headers: { cookie: memberCookie }, redirect: "manual" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/signin#redirect=%2Faccount");
  }
});

test("the tovu-starter header carries the member Sign in hook on every public page", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [starter], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  t.after(() => closeServer(server));
  const html = await (await fetch(baseUrl)).text();
  assert.match(html, /<a href="\/signin" class="[^"]*\bnav-signin\b[^"]*" data-member-nav\b/);
  assert.equal(html.match(/<script data-tovu-member-auth>/g)?.length, 1, "the home page wires the header link too");
});

test("/signin wins over an authored Page with the same slug", async (t) => {
  const base = createRouteDeps();
  const authored = { id: "authored-signin", workspaceId: base.workspaceId, title: "Old mock", slug: "signin", bodyJson: {},
    bodyFormat: "html", bodyHtml: "<p>AUTHORED_SIGNIN_MOCK</p>", status: "published", kind: "page",
    updatedAt: "2026-10-24T00:00:00.000Z", version: 1 } as unknown as PostRecord;
  const { server, baseUrl } = await startServer({ themes: [starter], postRepo: new InMemoryPostRepo({}, { initialRows: [authored] }) });
  t.after(() => closeServer(server));
  const html = await (await fetch(`${baseUrl}/signin`)).text();
  assert.ok(html.includes('data-member-page="signin"'));
  assert.ok(!html.includes("AUTHORED_SIGNIN_MOCK"));
});

test("a static export keeps the theme's plain Sign in link: no member script", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [starter], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  t.after(() => closeServer(server));
  const html = await (await fetch(baseUrl, { headers: { "x-tovu-static-export": "1" } })).text();
  assert.ok(html.includes("data-member-nav"), "the link itself is the theme's and stays");
  assert.ok(!html.includes("data-tovu-member-auth"));
});

test("GET /signin with no themes installed answers like any other page", async (t) => {
  const { server, baseUrl } = await startServer({ themes: [] });
  t.after(() => closeServer(server));
  const res = await fetch(`${baseUrl}/signin`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("GET /signin with the theme disabled renders the virtual page through the generic host adapter", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await startServer({
    themes: [],
    postRepo: new InMemoryPostRepo({}, { initialRows: [] }),
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [{
      workspaceId: deps.workspaceId, activeThemeId: NO_THEME_ID, updatedAt: "2026-11-20T00:00:00.000Z",
    }] }),
  });
  t.after(() => closeServer(server));

  const response = await fetch(`${baseUrl}/signin`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(MEMBER_PAGES["/signin"]!.body), "The virtual sign-in body must reach the generic page");
  assert.match(html, /<h1>Sign in<\/h1>/);
  assert.equal(html.match(/<script data-tovu-member-auth>/g)?.length, 1);
  // A theme document carries a `data-theme` attribute on a tag; the member-auth CSS's own
  // `:root[data-theme="light"]` selector is not one, so only the attribute form is refused.
  assert.doesNotMatch(html, /\sdata-theme=|No themes installed/);
});

/** The handler's 404 and render-failure arms are unreachable over HTTP with a working app, so call
 *  the registered handler directly (same technique as `pages.route.test.ts`'s `?? ""` guard). */
function captureHandler(
  deps: Partial<RouteDeps>,
  { incidents = createRouteIncidentReporter() }: { incidents?: RouteIncidentFixture } = {},
) {
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  registerMemberPageRoutes({ app: { get: ((_paths: string[], fn: typeof handler) => { handler = fn; }) as never }, deps: deps as RouteDeps });
  const sent: { status?: number; body?: string; ended?: boolean; cacheControl?: string; location?: string } = {};
  const res = {
    locals: { failureReporter: incidents.reporter },
    headersSent: false,
    getHeader(name: string) { return name.toLowerCase() === "cache-control" ? sent.cacheControl : undefined; },
    set(name: string, value: string) { if (name === "Cache-Control") sent.cacheControl = value; return res; },
    redirect(status: number, location: string) { sent.status = status; sent.location = location; return res; },
    status(code: number) { sent.status = code; return res; },
    type() { return res; },
    send(body: string) { sent.body = body; return res; },
    end() { sent.ended = true; return res; },
  };
  return {
    run: ({ path }: { path: string }, { cookie }: { cookie?: string } = {}): Promise<void> => {
      const headers: Record<string, string | undefined> = { cookie };
      return handler!({
        method: "GET", route: { path: Object.keys(MEMBER_PAGES) }, path, headers,
        header: (name: string): string | undefined => headers[name.toLowerCase()],
      }, res);
    },
    sent,
    incidents,
  };
}

test("registerMemberPageRoutes: an unknown path 404s and a trailing-slash render fault answers a recorded 500", async t => {
  const unknown = captureHandler({ workspaceId: "ws-1" });
  await unknown.run({ path: "/not-a-member-page" });
  assert.deepEqual(unknown.sent, { status: 404, ended: true });
  assert.deepEqual(unknown.incidents.entries, []);

  const deps = createRouteDeps();
  t.mock.method(deps.presentationRepo, "findByWorkspaceId", async () => { throw new Error("member page presentation unavailable"); });
  const broken = captureHandler(deps);
  await broken.run({ path: "/signin/" });
  assert.equal(broken.sent.status, 500, "the trailing slash still reaches the member page render");
  const [errorId] = assertIncidentDiagnostics({
    incidents: broken.incidents, step: "public.member.render", diagnostics: [/member page presentation unavailable/],
  });
  assert.ok(broken.sent.body);
  assertVisitorFailureHtml({ html: broken.sent.body, errorId: errorId! }, { message: "The member page could not be opened." });
});


test('static pages with consent off load theme and plugin declarations without the consent runtime', async (t) => {
  const theme = { ...starter, manifest: { ...starter.manifest, scripts: [{ src: '/theme-menu.js' }] } };
  const consent = consentOverrides(false);
  consent.cookieConsent!.scriptDeclarations = async () => ({ scripts: [{ src: '/plugin-menu.js' }], problems: [] });
  const { server, baseUrl } = await startServer({ ...authenticatedDeps(), ...consent,
    themes: [theme], postRepo: new InMemoryPostRepo({}, { initialRows: [] }) });
  t.after(() => closeServer(server));
  for (const route of ['/', '/signin', '/missing-page']) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, route === '/missing-page' ? 404 : 200, route);
    const html = await response.text();
    assert.match(html, /data-jini-declared-script src="\/theme-menu\.js"/, route);
    assert.match(html, /data-jini-declared-script src="\/plugin-menu\.js"/, route);
    assert.doesNotMatch(html, /data-jini-consent-loader|id="jini-consent"|\/_consent\//, route);
  }
});


test('account is private before the session lookup can deny it', async () => {
  const deps = authenticatedDeps();
  const current = captureHandler({ ...deps, memberSessionRepo: { ...deps.memberSessionRepo,
    findByTokenHash: async () => { assert.equal(current.sent.cacheControl, 'private, no-store'); return null; },
  } as RouteDeps['memberSessionRepo'] });
  await current.run({ path: "/account" }, { cookie: memberCookie });
  assert.deepEqual(current.sent, { cacheControl: 'private, no-store', status: 303, location: '/signin#redirect=%2Faccount' });
});

test("a failed account session lookup reports the original fault and returns a private HTML 500", async (t) => {
  const deps = authenticatedDeps();
  const failure = new Error("member session store unavailable");
  const lookups: unknown[] = [];
  const now = "2026-11-01T12:00:00.000Z";
  const incidents = createRouteIncidentReporter();
  const record = t.mock.fn(incidents.reporter.record.bind(incidents.reporter));
  const current = captureHandler({ ...deps, clock: { ...deps.clock, nowIso: () => now, nowMs: () => Date.parse(now) },
    memberSessionRepo: { ...deps.memberSessionRepo,
      findByTokenHash: async (input: Parameters<RouteDeps["memberSessionRepo"]["findByTokenHash"]>[0]) => {
        lookups.push(input);
        assert.equal(current.sent.cacheControl, "private, no-store");
        throw failure;
      },
    } as RouteDeps["memberSessionRepo"],
  }, { incidents: { ...incidents, reporter: { ...incidents.reporter, record } } });

  await current.run({ path: "/account" }, { cookie: memberCookie });

  assert.deepEqual(lookups, [{ workspaceId: deps.workspaceId,
    tokenHash: createHash("sha256").update(memberToken).digest("hex") }]);
  assert.equal(current.sent.status, 500);
  assert.equal(current.sent.cacheControl, "private, no-store");
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.member.render", diagnostics: [/member session store unavailable/] });
  assert.equal(record.mock.calls.length, 1);
  assert.equal(record.mock.calls[0]?.arguments[0].error, failure);
  assert.ok(current.sent.body);
  assertVisitorFailureHtml({ html: current.sent.body, errorId: errorId! }, { message: "The member page could not be opened." });
  assert.doesNotMatch(current.sent.body, /member session store unavailable/);
});
