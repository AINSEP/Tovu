import { mintBootSessionToken } from "#src/features/identity/boot-session-token-binding";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { createRouteIncidentReporter } from "../../../__tests__/helpers/route-incident-reporter.js";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express, { type Request } from "express";
import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "../../../__tests__/helpers/http-test-server.js";
import { createRouteDeps } from "../../../runtime/composition/app.js";
import { registerAuthRoutes } from "../dev-auth.js";

const privateFact = "private identity table owner_482 unavailable; password=AUTH_SECRET_CANARY";

for (const fault of ["identity", "session", "logout"] as const) {
  test(`${fault} failure gives an anonymous-safe explanation and correlated report`, async t => {
    const deps = createRouteDeps();
    await deps.identityReady;
    const failure = new Error(privateFact);
    const failing = { ...deps };
    if (fault === "identity") Object.defineProperty(failing, "identityReady", { get: () => Promise.reject(failure) });
    if (fault === "session") t.mock.method(deps.sessionRepo, "save", async () => { throw failure; });
    if (fault === "logout") {
      t.mock.method(deps.sessionRepo, "findByTokenHash", async () => ({ id: "existing-session", revokedAt: null }));
      t.mock.method(deps.sessionRepo, "revoke", async () => { throw failure; });
    }
    const logs = t.mock.method(console, "error", () => {});
    const app = express();
    registerAuthRoutes({ app, deps: failing, errors: createRouteIncidentReporter().errors });
    const { res, capture } = createCapturingResponse();
    const { reporter, records, reports: tracked } = recordingComposedReporter();
    res.locals.failureReporter = reporter;
    const cookies: string[] = [];
    res.cookie = (name: string) => { cookies.push(name); return res; };
    res.clearCookie = (name: string) => { cookies.push(name); return res; };
    // The injected session lookup makes this bearer reach revoke without starting HTTP.
    const req = { body: { username: "admin", password: "tovu-dev" }, ip: "127.0.0.1",
      headers: { cookie: fault === "logout" ? "tovu_session=old-token" : "" },
      socket: { localPort: 408 }, get: () => undefined } as unknown as Request;
    await extractRouteHandler(app, "post", `/api/admin/v1/auth/${fault === "logout" ? "logout" : "login"}`)(req, res);
    assert.equal(capture.statusCode, 500);
    const body = capture.jsonBody as { code: string; error: string; errorId: string; details: { failure: { copyText: string; errorId: string; action: string } } };
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.match(body.error, fault === "logout" ? /Sign-out could not finish/ : /Sign-in could not finish/);
    assert.match(body.details.failure.action, /Try.*again/);
    assert.equal(body.errorId, body.details.failure.errorId);
    assert.ok(body.details.failure.copyText.includes(body.errorId));
    assert.doesNotMatch(JSON.stringify(body), /AUTH_SECRET_CANARY|owner_482|private identity|tovu-dev/);
    assert.equal(logs.mock.callCount(), 0);
    assert.equal(records.length, 1);
    assert.equal((records[0]![1] as { meta: { errorId: string } }).meta.errorId, body.errorId);
    assert.equal(tracked.length, 1);
    assert.ok(JSON.stringify(tracked[0]![1]).includes(body.errorId));
    assert.doesNotMatch(tracked[0]![0].error.message, /AUTH_SECRET_CANARY/);
    assert.deepEqual(cookies, [], "no cookie is issued or cleared after a failed session operation");
  });
}

test("boot owner and verification refusals disclose equivalent explanations and no backend facts", async t => {
  const deps = createRouteDeps();
  await deps.identityReady;
  const logs = t.mock.method(console, "error", () => {});
  const principal = deps.principalRepo.findById.bind(deps.principalRepo);
  let missingOwner = true;
  t.mock.method(deps.principalRepo, "findById", async (input: Parameters<typeof principal>[0]) => missingOwner ? null : principal(input));
  t.mock.method(deps.sessionRepo, "findByTokenHash", async () => null);
  const { reporter, records } = recordingComposedReporter();
  const app = express();
  registerAuthRoutes({ app, deps, errors: { ...createRouteIncidentReporter().errors, reporter } });
  const handler = extractRouteHandler(app, "post", "/api/admin/v1/auth/boot-session");
  const bodies: Array<{ error: string; errorId: string; code: string }> = [];
  for (const missing of [true, false]) {
    missingOwner = missing;
    const { res, capture } = createCapturingResponse();
    res.locals.failureReporter = reporter;
    res.cookie = () => { assert.fail("refused boot must not set cookies"); };
    const req = { method: "POST", route: { path: "/api/admin/v1/auth/boot-session" }, headers: {}, body: { token: mintBootSessionToken() },
      socket: { remoteAddress: "127.0.0.1", localPort: 408 }, get: () => undefined } as unknown as Request;
    res.req = req;
    await handler(req, res);
    assert.equal(capture.statusCode, 500);
    bodies.push(capture.jsonBody as typeof bodies[number]);
  }
  // Boot redemption is anonymous: the boundary intentionally omits the authenticated detail envelope.
  for (const [index, body] of bodies.entries()) {
    assert.deepEqual(Object.keys(body).sort(), ["code", "error", "errorId"]);
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.equal(body.error, `The sign-in operation could not be completed. Check the result before repeating this operation. Report this error ID. (error ${body.errorId})`);
    assert.equal((records[index]![1] as { meta: { errorId: string } }).meta.errorId, body.errorId);
  }
  assert.equal(logs.mock.callCount(), 0);
  assert.equal(records.length, 2);
  assert.equal(bodies[0]!.error.replace(bodies[0]!.errorId, "ID"), bodies[1]!.error.replace(bodies[1]!.errorId, "ID"));
  assert.doesNotMatch(JSON.stringify(bodies), /BOOT_SECRET_CANARY|principal|mint|validat|owner_482/);
});

test("sign-out still revokes the session when looking up who is leaving fails", async t => {
  const deps = createRouteDeps();
  await deps.identityReady;
  let lookups = 0;
  t.mock.method(deps.sessionRepo, "findByTokenHash", async () => {
    if (++lookups === 1) throw new Error(privateFact);
    return { id: "existing-session", revokedAt: null };
  });
  const revoke = t.mock.method(deps.sessionRepo, "revoke", async () => {});
  t.mock.method(console, "warn", () => {});
  const app = express();
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors }, { onAdminSignOut: { signedOut: () => {} } });
  const { res, capture } = createCapturingResponse();
  res.clearCookie = () => res;
  const req = { path: "/api/admin/v1/auth/logout", body: {}, ip: "127.0.0.1", headers: { cookie: "tovu_session=old-token" },
    socket: { localPort: 408 }, get: () => undefined } as unknown as Request;
  res.req = req;
  await extractRouteHandler(app, "post", "/api/admin/v1/auth/logout")(req, res);
  assert.equal(revoke.mock.callCount(), 1);
  assert.equal(capture.statusCode, 200);
});

test("sign-out succeeds when its cleanup hook throws before returning a promise", async t => {
  const deps = createRouteDeps();
  const app = express();
  app.use(express.json());
  const warnings = t.mock.method(console, "warn", () => {});
  const signedOut = t.mock.fn(() => { throw new Error(privateFact); });
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors }, { onAdminSignOut: { signedOut } });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}/api/admin/v1/auth/logout`, { method: "POST", headers: { cookie } });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.match(response.headers.get("set-cookie") ?? "", /^tovu_session=;/);
  assert.equal(signedOut.mock.callCount(), 1);
  assert.match(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /post-sign-out cleanup failed/);
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /AUTH_SECRET_CANARY/);
  const oldSession = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } });
  assert.equal(oldSession.status, 401);
});
