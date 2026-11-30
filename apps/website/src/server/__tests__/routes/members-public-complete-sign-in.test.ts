import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import http from "node:http";

import { createCapturingResponse, extractRouteHandler, startTestServer } from "../helpers/http-test-server.js";
import { memberAnalyticsProbe } from "../helpers/member-analytics-probe.js";

import express from "express";

import { requestSignInLink } from "@jini-ai/user-management/members/member-challenge-request";
import { toPublicMembersWriteServiceDeps } from "../../inbound/public-http/routes/members/deps.js";
import { createRouteDeps } from "../../runtime/composition/app.js";
import { createRateLimiter, LOGIN_STRICT, MAGIC_LINK_COMPLETE_ATTEMPT, MAGIC_LINK_PER_EMAIL, MAGIC_LINK_PER_IP } from "#src/contracts/core/rate-limit/rate-limit";
import type { MemberPublicRouteDeps } from "../../inbound/public-http/routes/members/deps.js";
import { registerPublicMemberCompleteSignInRoute } from "../../runtime/composition/modules/public-members.js";
import { registerPublicMemberSignInRequestRoute } from "../../runtime/composition/modules/public-members.js";

/**
 * @file FEAT-013 Phase 2 (ADR-PIPE-013 Decision §2-3) —
 * `registerPublicMemberCompleteSignInRoute`. INV-NEW-01 (cookie isolation):
 * sets ONLY `tovu_member_session`, never `tovu_session`; a request carrying
 * only the admin cookie (no token) is still treated as anonymous/rejected.
 * `MAGIC_LINK_COMPLETE_ATTEMPT` is enforced (T016/W-004).
 */

function buildPublicApp(upstreamCookie = false): { app: express.Express; deps: MemberPublicRouteDeps } {
  const routeErrors = createRouteIncidentReporter().errors;
  const routeDeps = createRouteDeps();
  const capabilities = routeDeps.mailer.capabilities();
  routeDeps.mailer.capabilities = () => ({ ...capabilities, driver: "memory" });
  const deps: MemberPublicRouteDeps = {
    workspaceId: routeDeps.workspaceId,
    memberRepo: routeDeps.memberRepo,
    memberTierRepo: routeDeps.memberTierRepo,
    memberSubscriptionRepo: routeDeps.memberSubscriptionRepo,
    memberSessionRepo: routeDeps.memberSessionRepo,
    magicLinkRepo: routeDeps.magicLinkRepo,
    membersMailTransport: routeDeps.membersMailTransport,
    mailer: routeDeps.mailer,
    origin: routeDeps.originRegistry,
    clock: routeDeps.clock,
    idGen: routeDeps.idGen,
    principalRepo: routeDeps.principalRepo,
    passwordHasher: routeDeps.passwordHasher,
    passwordSignInPerEmailLimiter: createRateLimiter({ profile: LOGIN_STRICT, clock: routeDeps.clock }),
    passwordSetPerMemberLimiter: createRateLimiter({ profile: LOGIN_STRICT, clock: routeDeps.clock }),
    passwordSignInPerIpLimiter: createRateLimiter({ profile: LOGIN_STRICT, clock: routeDeps.clock }),
    magicLinkPerEmailLimiter: createRateLimiter({ profile: MAGIC_LINK_PER_EMAIL, clock: routeDeps.clock }),
    magicLinkPerIpLimiter: createRateLimiter({ profile: MAGIC_LINK_PER_IP, clock: routeDeps.clock }),
    magicLinkCompleteAttemptLimiter: createRateLimiter({ profile: MAGIC_LINK_COMPLETE_ATTEMPT, clock: routeDeps.clock }),
  };
  const app = express();
  app.use(express.json());
  if (upstreamCookie) app.use((_req, res, next) => { res.cookie("upstream", "kept", { path: "/" }); next(); });
  registerPublicMemberSignInRequestRoute({ errors: routeErrors, app, deps, reporter: { record: () => ({ errorId: "ERR-0000-0000-0000-0000" }) } });
  registerPublicMemberCompleteSignInRoute({ errors: routeErrors, app, deps });
  return { app, deps };
}

/** Requests a sign-in link and extracts the raw token straight from the console-mailer test double's outbound message. */
async function requestAndExtractToken(
  baseUrl: string,
  deps: MemberPublicRouteDeps,
  email: string
): Promise<string> {
  let capturedBody = "";
  const send = deps.mailer.send.bind(deps.mailer);
  deps.mailer.send = async (message, options) => { capturedBody = message.text ?? ""; return send(message, options); };
  try {
    // Completion tests arrange a fully persisted challenge; detached HTTP acceptance is covered separately.
    await requestSignInLink({ deps: toPublicMembersWriteServiceDeps(deps), input: { workspaceId: deps.workspaceId, email } });
  } finally { deps.mailer.send = send; }
  const match = capturedBody.match(/#magic=([a-f0-9]+)/);
  assert.ok(match, "expected the sign-in secret in a URL fragment");
  return match[1];
}

/**
 * A raw `node:http` POST with NO default headers at all — unlike `fetch`/undici, which always adds
 * a `User-Agent: node` header even when the caller sets none. This is the only way to exercise
 * `req.get("user-agent") ?? undefined`'s undefined side; every `fetch`-based request in this file
 * (and every other member route test) unavoidably takes the defined side.
 */
function postCompleteNoDefaultHeaders(
  baseUrl: string,
  workspaceId: string,
  token: string
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}/api/members/v1/workspaces/${workspaceId}/sign-in/complete`);
    const payload = JSON.stringify({ token });
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(data) }));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

test("overlapping completion mounts attribute registration and sign-in to the completing request after async work", { timeout: 10000 }, async t => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const firstToken = await requestAndExtractToken(baseUrl, deps, "scope-first@example.com");
  const secondToken = await requestAndExtractToken(baseUrl, deps, "scope-second@example.com");
  const probe = memberAnalyticsProbe({ deps, expectedEvents: 4 });
  const entered = Promise.withResolvers<void>();
  const admit = Promise.withResolvers<void>();
  const check = deps.magicLinkCompleteAttemptLimiter.check.bind(deps.magicLinkCompleteAttemptLimiter);
  let attempts = 0;
  deps.magicLinkCompleteAttemptLimiter = { check: async input => {
    if (++attempts === 1) { entered.resolve(); await admit.promise; }
    return check(input);
  } };
  const post = ({ token, marker }: { token: string; marker: string }, _optional = {}) => fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST", signal: t.signal,
    headers: { "content-type": "application/json", "x-test-request": marker }, body: JSON.stringify({ token }),
  });
  try {
    const first = post({ token: firstToken, marker: "first" });
    await entered.promise;
    const second = await post({ token: secondToken, marker: "second" });
    assert.equal(second.status, 200);
    const secondBody = await second.json() as { member: { id: string; email: string } };
    admit.resolve();
    const response = await first;
    assert.equal(response.status, 200);
    const firstBody = await response.json() as { member: { id: string; email: string } };
    await probe.captured;
    assert.deepEqual([firstBody.member.email, secondBody.member.email], ["scope-first@example.com", "scope-second@example.com"]);
    assert.deepEqual(probe.requests.map(request => request.get("x-test-request")), ["second", "second", "first", "first"]);
    assert.ok(probe.requests.every(request => request.path.endsWith("/sign-in/complete")));
    assert.deepEqual(probe.events.map(event => event.name), ["member_registered", "member_signed_in", "member_registered", "member_signed_in"]);
    assert.deepEqual(probe.events.map(event => event.userId),
      [secondBody.member.id, secondBody.member.id, firstBody.member.id, firstBody.member.id].map(id => `member:${deps.workspaceId}:${id}`));
    assert.match(response.headers.get("set-cookie") ?? "", /^tovu_member_session=/);
    assert.match(second.headers.get("set-cookie") ?? "", /^tovu_member_session=/);
  } finally { admit.resolve(); }
});

test("T016/INV-NEW-01: complete-sign-in sets ONLY tovu_member_session, never tovu_session", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "cookie-isolation@example.com");

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /^tovu_member_session=/);
  assert.equal(setCookie.includes("tovu_session="), false);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /HttpOnly/);

  const body = (await res.json()) as { member: { id: string; email: string } };
  assert.equal(body.member.email, "cookie-isolation@example.com");
  const rawSessionToken = decodeURIComponent(setCookie.split(";")[0].slice("tovu_member_session=".length));
  const tokenHash = createHash("sha256").update(rawSessionToken).digest("hex");
  const session = await deps.memberSessionRepo.findByTokenHash({ workspaceId: deps.workspaceId, tokenHash });
  assert.ok(session, "the returned bearer cookie must resolve to a persisted session");
  assert.equal(session.memberId, body.member.id);
  assert.notEqual(rawSessionToken, session.tokenHash);
});

test("INV-NEW-01: a request carrying only a tovu_session (admin) cookie, no token, is rejected — the admin cookie has zero effect here", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "tovu_session=some-admin-session-value" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});

test("PublicMemberResponse excludes emailVerifiedAt/workspaceId/version/note/fields", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "serializer-check@example.com");

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { member: Record<string, unknown> };
  // `name` is optional and unset for this member (never provided at signup), so JSON.stringify
  // drops it — only assert the always-present fields plus the absence of every forbidden one.
  const keys = Object.keys(body.member).sort();
  assert.deepEqual(keys, ["email", "id", "status"]);
  for (const forbidden of ["emailVerifiedAt", "workspaceId", "version", "note", "fields"]) {
    assert.equal(forbidden in body.member, false, `must not expose '${forbidden}'`);
  }
});

test("T016/W-004: MAGIC_LINK_COMPLETE_ATTEMPT — the 26th completion attempt from this IP within 60s is denied 429", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);

  const effectiveMax = MAGIC_LINK_COMPLETE_ATTEMPT.max + MAGIC_LINK_COMPLETE_ATTEMPT.burst;
  for (let i = 0; i < effectiveMax; i++) {
    const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "bogus-token" }),
    });
    assert.equal(res.status, 401, `attempt ${i + 1} should be a 401 (invalid token), not rate-limited yet`);
  }

  const overLimit = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "bogus-token" }),
  });
  assert.equal(overLimit.status, 429);
  const body = (await overLimit.json()) as { code: string };
  assert.equal(body.code, "RATE_LIMIT_EXCEEDED");
});

test("404s on a workspace id that does not match the deployed workspace", async (t) => {
  const { app } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/some-other-workspace/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "whatever" }),
  });
  assert.equal(res.status, 404);
});

test("a user-agent header on the completing request is recorded on the minted session", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "user-agent-recorded@example.com");

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "regression-test-agent/1.0" },
    body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { member: { id: string } };

  const sessions = await deps.memberSessionRepo.listByMember({
    workspaceId: deps.workspaceId,
    memberId: body.member.id,
  });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.userAgent, "regression-test-agent/1.0");
});

test("a vanished legacy member is refused with the uniform 401", async (t) => {
  // An existing-member link remains bound to its row: a later deletion must not recreate it.
  // Wrap findById only so this exercises the legacy member-bound path at the route boundary.
  const { app, deps } = buildPublicApp();
  const realFindById = deps.memberRepo.findById.bind(deps.memberRepo);
  let suppressFindById = false;
  deps.memberRepo.findById = async (required) => {
    if (suppressFindById) return null;
    return realFindById(required);
  };
  const baseUrl = await startTestServer(app, t);
  await deps.memberRepo.save({ id: "vanished", workspaceId: deps.workspaceId, email: "vanished-member@example.com", status: "active", createdAt: "2026-10-24T00:00:00.000Z", updatedAt: "2026-10-24T00:00:00.000Z", version: 1 });
  const token = await requestAndExtractToken(baseUrl, deps, "vanished-member@example.com");
  const findToken = deps.magicLinkRepo.findByTokenHash.bind(deps.magicLinkRepo);
  deps.magicLinkRepo.findByTokenHash = async input => {
    const record = await findToken(input);
    return record ? { ...record, email: undefined } : null;
  };
  suppressFindById = true;

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "invalid credentials", code: "INVALID_CREDENTIALS" });
});

test("a session-repo failure surfaces as the redacted member-auth 500, past a valid token", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "session-save-failure@example.com");
  deps.memberSessionRepo.save = async () => {
    throw new Error("session store unavailable");
  };

  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  // The redacted member-auth copy, never the raw cause.
  assert.equal(body.error, "The site couldn’t complete sign-in. Try the original action again and report this error ID if it keeps happening.");
  assert.equal(JSON.stringify(body).includes("session store unavailable"), false);
});

test("no user-agent header at all leaves the session's userAgent field unset", async (t) => {
  const { app, deps } = buildPublicApp();
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "no-user-agent@example.com");

  const { status, json } = await postCompleteNoDefaultHeaders(baseUrl, deps.workspaceId, token);
  assert.equal(status, 200);
  const body = json as { member: { id: string } };

  const sessions = await deps.memberSessionRepo.listByMember({
    workspaceId: deps.workspaceId,
    memberId: body.member.id,
  });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.userAgent, undefined);
});

// The two tests below deliberately bypass real HTTP dispatch — see the identical note in
// `members-public-sign-in.test.ts`: Express guarantees `req.params.workspaceId` is always a
// populated string for any request that reaches this handler, and `body-parser`'s `express.json()`
// unconditionally sets `req.body = req.body || {}` before this handler ever runs, so neither
// fallback below is reachable through any real request.
test("req.params.workspaceId ?? \"\": an unpopulated param (impossible via real Express routing) still 404s rather than throwing", async () => {
  const { app } = buildPublicApp();
  const handler = extractRouteHandler(app, "post", "/api/members/v1/workspaces/:workspaceId/sign-in/complete");
  const { res, capture } = createCapturingResponse();
  const req = { params: { workspaceId: undefined }, body: { token: "whatever" } } as unknown as Parameters<
    typeof handler
  >[0];

  await handler(req, res);
  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("req.body ?? {}: an undefined body (impossible with express.json() mounted) still resolves to a body-validation 400 rather than throwing", async () => {
  const { app, deps } = buildPublicApp();
  const handler = extractRouteHandler(app, "post", "/api/members/v1/workspaces/:workspaceId/sign-in/complete");
  const { res, capture } = createCapturingResponse();
  const req = {
    params: { workspaceId: deps.workspaceId },
    headers: {},
    body: undefined,
    get: () => undefined,
    is: () => "application/json",
  } as unknown as Parameters<typeof handler>[0];

  // The raw mount watches the response for a client disconnect.
  Object.assign(res, { on: () => res, off: () => res });
  await handler(req, res);
  assert.equal(capture.statusCode, 400);
});

test("member sign-in appends its cookie without replacing an earlier cookie", async t => {
  const { app, deps } = buildPublicApp(true);
  const baseUrl = await startTestServer(app, t);
  const token = await requestAndExtractToken(baseUrl, deps, "cookie-append@example.com");
  const response = await fetch(`${baseUrl}/api/members/v1/workspaces/${deps.workspaceId}/sign-in/complete`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies[0], "upstream=kept; Path=/");
  assert.ok(cookies[1].startsWith("tovu_member_session="));
  const maxAge = Number(/Max-Age=(\d+)/.exec(cookies[1])?.[1]);
  assert.ok(maxAge > 60 && maxAge < 366 * 24 * 60 * 60, "Express maxAge input must be milliseconds");
});
