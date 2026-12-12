import { request as httpRequest } from "node:http";
import { parsePublicJsonBody } from "../inbound/shared/json-body-parsers.js";
import { createSiteLocalAccess } from "../runtime/boot/local-access.js";
import { applyLocalAdmission } from "../inbound/shared/local-admission.js";
import { resolveLocalOwnerSignIn } from "../runtime/boot/local-owner-signin.js";
import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { loginAsBarePrincipal, bootAuthenticated, extractRouteHandler, startTestServer } from "./helpers/http-test-server.js";
import { createRouteDeps } from "../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../inbound/admin-http/dev-auth.js";
import { mintBootSessionToken } from "../../features/identity/boot-session-token-binding.js";
import type { RouteDeps } from "../routes/types.js";
import { assertAdminResponse } from "../inbound/admin-http/http/__tests__/assert-admin-response.js";

const SIGN_IN_FAILURE = {
  code: "INTERNAL_ERROR",
  error: "The sign-in operation could not be completed. Check the result before repeating this operation. Report this error ID.",
};

/**
 * @file Route-level tests for `POST /api/admin/v1/auth/boot-session` (desktop sign-in, see
 * `apps/desktop/src/desktop-auth.cjs`'s header for the client half). Before this file, the route was
 * exercised only indirectly: `boot-session-token.test.ts` covers the token STORE in isolation, and
 * `apps/desktop/src/desktop-auth.test.cjs` covers the desktop CLIENT against a fake `net`. Neither
 * proves the route itself — that a valid token actually mints an authenticating session, that a
 * spent/invalid one gets the exact documented 401 body, or that the loopback guard runs first.
 *
 * `boot-session-token.ts`'s own header used to claim the CLI's mint call and this route's redeem call
 * "have no dependency path between them". That is not true at the module level: `cli/commands/
 * serve.ts` builds the very `RouteDeps` bag `createApp(deps)` uses to register this route
 * (`registerAuthRoutes`) in the SAME function that calls `mintBootSessionToken()` — see that file's
 * corrected header. This suite is the real proof the route the composition root wires up actually
 * works end to end, which is what makes that correction safe to make.
 */

function buildTestApp(): { app: express.Express; deps: RouteDeps } {
  const deps: RouteDeps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  return { app, deps };
}

test("boot-session: a spent or invalid token gets the exact documented 401 body", async (t) => {
  const { app } = buildTestApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "not-a-real-token" }),
  });

  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "invalid or spent boot token", code: "UNAUTHENTICATED" });
  assert.equal(res.headers.get("set-cookie"), null, "a rejected redemption must not set a cookie");
});

test("boot-session: a freshly minted token mints a real, authenticating session", async (t) => {
  const { app, deps } = buildTestApp();
  const baseUrl = await startTestServer(app, t);
  const ownerId = await deps.ownerPrincipalId;
  const token = mintBootSessionToken();

  const res = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });

  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await res.json(), { user: { id: ownerId } });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie ?? "", /^tovu_session=\S+$/, "expected a real tovu_session cookie");

  // 2026-09-06: `mintSessionForPrincipal` now delegates to `@jini-ai/cms/identity`'s shared
  // `createSessionForPrincipal` minter instead of hand-rolling its own base64url token here --
  // closing the hash-drift/encoding-drift risk this route's own doc used to flag. The raw token
  // is now hex-encoded, the same shape `newRawToken()` produces for a password login.
  const rawToken = decodeURIComponent((cookie ?? "").split("=")[1] ?? "");
  assert.match(rawToken, /^[0-9a-f]{64}$/, "expected a 64-char lowercase hex raw token (shared minter's shape)");

  // The proof this is an ORDINARY session, not a bypass (see `dev-auth.ts`'s own doc): the cookie
  // this route set must authenticate exactly like a password login's would, through the same
  // `requireAdminSession` gate every other admin route sits behind.
  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie: cookie as string } });
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as { user: { id: string } }).user.id, ownerId);
});

// Pins dev-auth.ts:489 — do not set a cookie if the freshly minted session fails library validation.
test("boot-session: an unreadable freshly minted session gets the exact 500 and no cookie", async (t) => {
  const { app, deps } = buildTestApp();
  await deps.identityReady;
  const ownerId = await deps.ownerPrincipalId;
  const findByTokenHash = deps.sessionRepo.findByTokenHash;
  t.after(() => { deps.sessionRepo.findByTokenHash = findByTokenHash; });
  deps.sessionRepo.findByTokenHash = async (required) => {
    assert.equal(required.workspaceId, deps.workspaceId);
    const stored = await findByTokenHash.call(deps.sessionRepo, required);
    assert.equal(stored?.principalId, ownerId, "validation must look up the real session just written for the owner");
    return null;
  };
  const baseUrl = await startTestServer(app, t);
  const token = mintBootSessionToken();

  const res = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });

  assert.equal(res.status, 500);
  assertAdminResponse({ actual: await res.json(), expected: SIGN_IN_FAILURE });
  assert.equal(res.headers.has("set-cookie"), false);
});

test("boot-session: single-use survives the ROUTE, not just the token store — a replay gets the same 401", async (t) => {
  const { app } = buildTestApp();
  const baseUrl = await startTestServer(app, t);
  const token = mintBootSessionToken();

  const first = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(first.status, 200);

  const replay = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(replay.status, 401);
  assert.deepEqual(await replay.json(), { error: "invalid or spent boot token", code: "UNAUTHENTICATED" });
});

test("boot-session: the loopback guard runs BEFORE the token is even looked at", async (t) => {
  // Unreachable through a real HTTP request in this test environment — `fetch` against `127.0.0.1`
  // always arrives as a loopback peer, so there is no way to make a REAL request that fails this
  // check. Same accepted exception `extractRouteHandler`'s own doc names: invoke the real, registered
  // handler directly with a hand-built non-loopback `req`, exactly as it documents as the one narrow
  // case where bypassing real HTTP is correct rather than a shortcut.
  const { app, deps } = buildTestApp();
  const handler = extractRouteHandler(app, "post", "/api/admin/v1/auth/boot-session");
  const token = mintBootSessionToken();

  const jsonCalls: unknown[] = [];
  let statusCode = 200;
  const fakeRes = {
    status(code: number) {
      statusCode = code;
      return fakeRes;
    },
    json(body: unknown) {
      jsonCalls.push(body);
      return fakeRes;
    },
  };
  const fakeReq = { socket: { remoteAddress: "203.0.113.5" }, body: { token } };

  // Express sets `res.req`; the K1 route reads the request only through it (U-AUTH-T1).
  await handler(fakeReq, Object.assign(fakeRes, { req: fakeReq }));

  assert.equal(statusCode, 403);
  assert.deepEqual(jsonCalls, [{ error: "boot-session is loopback-only", code: "FORBIDDEN" }]);
  const baseUrl = await startTestServer(app, t);
  const redemption = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(redemption.status, 200, "the remote caller must not consume the token");
  const cookie = redemption.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie ?? "", /^tovu_session=\S+$/);
  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie: cookie! } });
  assert.equal(me.status, 200);
  assert.equal((await me.json() as { user: { id: string } }).user.id, await deps.ownerPrincipalId);
});

// Sanity-check that `bootAuthenticated`/a password login is completely unaffected by this route
// existing (SPEC-006's pre-existing login path) — cheap regression guard for the composition change
// `buildTestApp` mirrors from `admin-widgets-routes.test.ts`.
test("boot-session route coexisting with the login route changes nothing about ordinary login", async (t) => {
  const { app } = buildTestApp();
  const { cookie } = await bootAuthenticated(app, t);
  assert.match(cookie, /^tovu_session=\S+$/);
});

test("fxdev: desktop boot exchange refuses a disabled or member owner before minting", async (t) => {
  // The shared browser/desktop redeemer deliberately tightens desktop auth too: a member must
  // never receive an operator cookie, even if a corrupt owner binding points at that principal.
  for (const override of [{ status: "disabled" as const }, { kind: "member" as const }]) {
    const { app, deps } = buildTestApp();
    await deps.identityReady;
    const id = await deps.ownerPrincipalId;
    const owner = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id });
    assert.ok(owner);
    await deps.principalRepo.save({ ...owner, ...override });
    const saves = t.mock.method(deps.sessionRepo, "save");
    const base = await startTestServer(app, t);
    const token = mintBootSessionToken();
    const res = await fetch(`${base}/api/admin/v1/auth/boot-session`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
    });
    assert.equal(res.status, 500);
    assertAdminResponse({ actual: await res.json(), expected: SIGN_IN_FAILURE });
    assert.equal(res.headers.has("set-cookie"), false);
    assert.equal(saves.mock.callCount(), 0, "an unavailable operator must not mint a session");
    const replay = await fetch(`${base}/api/admin/v1/auth/boot-session`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
    });
    assert.equal(replay.status, 401);
  }
});

test("fxdev: desktop exchange forwards a revocation failure and never issues a replacement cookie", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const failure = new Error("session storage unavailable");
  deps.sessionRepo.revoke = async () => { throw failure; };
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    assert.equal(error, failure);
    res.status(500).json({ error: "internal error" });
  });
  const token = mintBootSessionToken();
  const res = await fetch(`${baseUrl}/api/admin/v1/auth/boot-session`, { method: "POST",
    headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "internal error" });
  assert.equal(res.headers.has("set-cookie"), false);
});

function desktopBoot(mode: "open" | "locked") {
  const deps = createRouteDeps();
  const app = express();
  const localOwnerSignIn = resolveLocalOwnerSignIn({ env: {
    TOVU_DESKTOP_OWNER_SIGNIN: "a".repeat(64), TOVU_DESKTOP_OWNER_PID: String(process.ppid), TOVU_HOST: "127.0.0.1",
  } }, { pathExists: () => false });
  const localAccess = createSiteLocalAccess({ secret: () => "c".repeat(64) });
  localAccess.bind({ send: async () => undefined });
  localAccess.apply({ localAccess: mode });
  applyLocalAdmission({ app, localAccess });
  let signIns = 0;
  app.use(parsePublicJsonBody);
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors }, {
    localAccess, localOwnerSignIn, onAdminSignIn: { signedIn: () => { signIns++; } },
  });
  return { app, deps, signIns: () => signIns };
}

function exchange(base: string, body = "{}", headers: Record<string, string> = {}) {
  return fetch(`${base}/api/admin/v1/auth/boot-session`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
}

test("Open native bootstrap requires explicit {} and preserves the pending one-use token", async (t) => {
  const { app, deps } = desktopBoot("open");
  const base = await startTestServer(app, t);
  const token = mintBootSessionToken();
  for (const body of ["", "[]", '{"token":null}', '{"ignored":1}']) {
    assert.equal((await exchange(base, body)).status, 401);
  }
  const proxy = await exchange(base, "{}", { forwarded: "for=127.0.0.1" });
  assert.equal(proxy.status, 403);
  const fresh = await exchange(base);
  assert.equal(fresh.status, 200);
  assert.deepEqual(await fresh.json(), { user: { id: await deps.ownerPrincipalId } });
  assert.match(fresh.headers.get("set-cookie") ?? "", /^tovu_session=/);
  const stale = await exchange(base, "{}", { cookie: "tovu_session=stale" });
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.has("set-cookie"), false);
  assert.equal((await exchange(base, JSON.stringify({ token }))).status, 200);
});

test("Open native bootstrap preserves a valid non-owner without minting or announcing a sign-in", async (t) => {
  const { app, deps, signIns } = desktopBoot("open");
  const base = await startTestServer(app, t);
  const cookie = await loginAsBarePrincipal(deps, base, { username: "editor" });
  const save = t.mock.method(deps.sessionRepo, "save");
  const kept = await exchange(base, "{}", { cookie });
  assert.equal(kept.status, 200);
  assert.deepEqual(await kept.json(), { user: { id: "bare-editor" } });
  assert.equal(kept.headers.has("set-cookie"), false);
  assert.equal(save.mock.callCount(), 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signIns(), 0);
  assert.equal((await exchange(base, '{"token":""}', { cookie })).status, 401);
});

test("Locked native bootstrap appends a launch cookie only on successful redemption", async (t) => {
  const { app } = desktopBoot("locked");
  const base = await startTestServer(app, t);
  assert.equal((await exchange(base)).status, 401);
  const body = JSON.stringify({ token: mintBootSessionToken() });
  const trusted = await exchange(base, body);
  assert.equal(trusted.status, 200);
  assert.equal(trusted.headers.getSetCookie().length, 2);
  const replay = await exchange(base, body);
  assert.equal(replay.status, 401);
  assert.equal(replay.headers.has("set-cookie"), false);
});

test("Open native bootstrap distinguishes an empty chunked request from an explicit JSON object", async (t) => {
  const { app } = desktopBoot("open");
  const base = await startTestServer(app, t);
  for (const [body, status] of [["", 401], ["{}", 200]] as const) {
    const result = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(`${base}/api/admin/v1/auth/boot-session`, {
        method: "POST", headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
      }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
      req.end(body);
    });
    assert.equal(result, status);
  }
});
