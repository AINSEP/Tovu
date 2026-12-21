import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { SIGN_IN_HANDOFF_MINT_PATH } from "@tovu/contracts/hosted-sign-in-links";
import { createRouteDeps } from "../../../runtime/composition/app.js";
import { setPathScopedSession } from "../dev-auth.js";
import { registerSignInHandoffRoutes } from "../sign-in-handoff.js";
import { SIGN_IN_HANDOFF_SESSION_TTL_MS, SIGN_IN_HANDOFF_TTL_MS } from "../sign-in-handoff-store.js";

/**
 * Regression (owner 2026-12-07, again 2026-12-10): the desktop opened hosted sign-in links in an app
 * window on the site's session, because the default browser has no admin session and the sign-in
 * routes refuse it. The handoff lets the default browser take exactly one sign-in hop instead.
 */
const MCP_SIGN_IN = "/api/admin/v1/workspaces/ws-1/mcp-servers/higgsfield/oauth/sign-in";

async function serve(t: { after: (fn: () => void) => void }, { kind = "session" }: { kind?: string } = {}) {
  let now = Date.parse("2026-12-10T12:00:00Z");
  const sessions: { principalId: string; path: string; ttlMs: number }[] = [];
  const app = express();
  app.use("/api/admin", express.json(), (_req, res, next) => { res.locals.principal = { id: "owner-1", kind: "user" }; res.locals.authCredentialKind = kind; next(); });
  registerSignInHandoffRoutes({ app, ports: {
    siteBinding: {}, workspaceId: "ws-1",
    nowMs: () => now,
    setPathScopedSession: async ({ res, principalId, path, ttlMs }) => {
      sessions.push({ principalId, path, ttlMs });
      res.cookie("tovu_session", "scoped", { path, maxAge: ttlMs, httpOnly: true, secure: true, sameSite: "strict" });
    },
  } });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const mint = (path: string) => fetch(root + SIGN_IN_HANDOFF_MINT_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
  const open = (link: string) => fetch(root + link, { redirect: "manual" });
  return { sessions, mint, open, advance: (ms: number) => { now += ms; } };
}

test("a minted link opens once in a cookie-less browser: scoped session, then the sign-in path", async (t) => {
  const { sessions, mint, open } = await serve(t);
  const minted = await mint(MCP_SIGN_IN);
  assert.equal(minted.status, 200);
  const { url } = await minted.json() as { url: string };
  assert.match(url, /^\/api\/sign-in-handoff\/[A-Za-z0-9_-]{43}$/);
  const first = await open(url);
  assert.equal(first.status, 302);
  assert.equal(first.headers.get("location"), MCP_SIGN_IN);
  assert.equal(first.headers.get("referrer-policy"), "no-referrer");
  assert.match(first.headers.get("set-cookie") ?? "", new RegExp(`Path=${MCP_SIGN_IN}`));
  assert.deepEqual(sessions, [{ principalId: "owner-1", path: MCP_SIGN_IN, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS }]);
  const replay = await open(url);
  assert.equal(replay.status, 400);
  assert.equal(sessions.length, 1);
});

test("the real path-scoped session uses the selected secure cookie name and a 120-second lifetime", async (t) => {
  for (const enabled of [false, true]) {
    const deps = createRouteDeps();
    await deps.identityReady;
    const principalId = await deps.ownerPrincipalId;
    const app = express();
    app.get("/set-scoped-session", (_req, res, next) => {
      void setPathScopedSession({
        deps, res, principalId, path: MCP_SIGN_IN, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS,
      }, { localOwnerSignIn: { enabled, routineDesktopEligible: false } })
        .then(() => res.status(204).end(), next);
    });
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/set-scoped-session`);
    assert.equal(response.status, 204);
    const cookie = response.headers.get("set-cookie") ?? "";
    const expectedName = enabled ? `tovu_session_local_${port}` : "tovu_session";
    assert.match(cookie, new RegExp(`^${expectedName}=[^;]+;`));
    for (const attribute of [`Path=${MCP_SIGN_IN}`, "HttpOnly", "Secure", "SameSite=Strict", "Max-Age=120"]) {
      assert.ok(cookie.split("; ").includes(attribute), `${expectedName}: ${attribute}`);
    }
  }
});

test("a preview path's query never becomes part of the cookie scope", async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const previewPath = "/api/admin/v1/workspaces/ws-1/posts/p-1/template-preview?templateChoice=article.html";
  const app = express();
  app.get("/set-scoped-session", (_req, res, next) => {
    void setPathScopedSession({ deps, res, principalId, path: previewPath, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS })
      .then(() => res.status(204).end(), next);
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/set-scoped-session`);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.ok(cookie.includes("Path=/api/admin/v1/workspaces/ws-1/posts/p-1/template-preview;"), cookie);
  assert.doesNotMatch(cookie, /templateChoice/);
});

test("an expired link sets no session", async (t) => {
  const { sessions, mint, open, advance } = await serve(t);
  const { url } = await (await mint(MCP_SIGN_IN)).json() as { url: string };
  advance(SIGN_IN_HANDOFF_TTL_MS);
  assert.equal((await open(url)).status, 400);
  assert.deepEqual(sessions, []);
});

test("only sign-in paths, and only session credentials, can mint", async (t) => {
  const { mint } = await serve(t);
  for (const path of ["/api/admin/v1/settings", `${MCP_SIGN_IN}/more`, "https://evil.example" + MCP_SIGN_IN]) {
    assert.equal((await mint(path)).status, 400, path);
  }
  const machine = await serve(t, { kind: "api_key" });
  assert.equal((await machine.mint(MCP_SIGN_IN)).status, 403);
});

test("an unknown token is refused", async (t) => {
  const { sessions, open } = await serve(t);
  assert.equal((await open(`/api/sign-in-handoff/${"x".repeat(43)}`)).status, 400);
  assert.deepEqual(sessions, []);
});

test("another site with the same workspace id cannot consume a link", async t => {
  const first = await serve(t);
  const other = await serve(t);
  const { url } = await (await first.mint(MCP_SIGN_IN)).json() as { url: string };
  assert.equal((await other.open(url)).status, 400);
  assert.deepEqual(other.sessions, []);
  assert.equal((await first.open(url)).status, 302);
});
