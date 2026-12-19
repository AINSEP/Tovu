import { deferred } from "../../../contracts/core/deferred.js";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { membersMailTransport } from "#src/features/members/mail-transport";
/** Google login S3: real HTTP + real sealed state/JWT/link owners, entirely local protocol I/O.
 * Binding changes and owner 2026-10-24 require first-link inbox proof and member-only cookies.
 * Deliberately not executed by the shard worker; central commands are in the handoff.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import express from "express";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import type { ProductEvent } from "@jini-ai/core/contracts/observability";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { InMemoryMagicLinkTokenRepo, InMemoryMemberRepo, InMemoryMemberSessionRepo, InMemoryMemberSubscriptionRepo, InMemoryMemberTierRepo, InMemoryMemberExternalIdentityRepo } from "@jini-ai/user-management/members/repo.memory";
import { type MemberRecord } from "@jini-ai/user-management/members/types";
import type { OutboundEmail } from "@jini-ai/platform/mail";
import { issueMemberSession } from "@jini-ai/user-management/members/member-credentials";
import { cryptoFixture, oidcOperationsFixture, originFixture, provider } from "#src/features/member-login/__tests__/fixtures";
import type { MemberPublicRouteDeps } from "../../inbound/public-http/routes/members/deps.js";
import { toPublicMembersWriteServiceDeps } from "../../inbound/public-http/routes/members/deps.js";
import { registerMemberOidcStartRoute } from "../../inbound/public-http/routes/members/oidc-start.js";
import { registerMemberOidcCallbackRoute } from "../../inbound/public-http/routes/members/oidc-callback.js";
import { registerMemberOidcVerifyEmailRoute } from "../../inbound/public-http/routes/members/oidc-verify-email.js";
import { registerMemberUnlinkIdentityRoute } from "../../inbound/public-http/routes/members/unlink-identity.js";
import { registerMemberLoginProvidersRoute, registerPublicMemberMeRoute } from "#src/server/runtime/composition/modules/public-members";
import { MEMBER_OIDC_BINDING_COOKIE, MEMBER_OIDC_PROOF_COOKIE, type MemberOidcRouteDeps } from "../../inbound/public-http/routes/members/oidc-deps.js";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "../helpers/http-test-server.js";
import { reportServerFailure } from "#src/server/inbound/shared/admin-failure";

const BASE = "/api/members/v1/workspaces/ws";
const OIDC = `${BASE}/oidc/google`;
const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
const wrongKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...key.publicKey.export({ format: "jwk" }), kid: "key", alg: "RS256", use: "sig" };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const cookie = (response: globalThis.Response, name: string) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(";")[0] ?? "";

function fixture(claimOverrides: Record<string, unknown> = {}) {
  const routeErrors = createRouteIncidentReporter().errors;
  const crypto = cryptoFixture();
  const sent: OutboundEmail[] = [], locks: string[] = [];
  const claims = { email: "person@gmail.com", email_verified: true, ...claimOverrides };
  let sequence = 0, exchanges = 0, invalidSignature = false;
  let enabled = true, inTransaction = false;
  const usedCodes = new Set<string>();
  const codeNonces = new Map<string, string>();
  const limiter = { check: async () => ({ allowed: true as const }) };
  const members: MemberPublicRouteDeps = {
    workspaceId: "ws", clock: crypto.clock, idGen: { newId: () => { sequence++; return `id-${sequence}`; } },
    memberRepo: new InMemoryMemberRepo(), memberSessionRepo: new InMemoryMemberSessionRepo(),
    memberTierRepo: new InMemoryMemberTierRepo(), memberSubscriptionRepo: new InMemoryMemberSubscriptionRepo(),
    magicLinkRepo: new InMemoryMagicLinkTokenRepo(), principalRepo: new InMemoryPrincipalRepo({}), origin: originFixture(),
    membersMailTransport,
    passwordHasher: { hash: async ({ password }) => `hash:${password}`, verify: async ({ hash, password }) => hash === `hash:${password}` },
    mailer: { capabilities: () => ({ driver: "memory", supportsIdempotencyKey: true, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }),
      send: async message => { sent.push(message); return { ok: true, providerMessageId: "sent", acceptedAt: crypto.clock.nowIso() }; }, sendBatch: async () => [] },
    magicLinkPerEmailLimiter: limiter, magicLinkPerIpLimiter: limiter, magicLinkCompleteAttemptLimiter: limiter,
    passwordSignInPerEmailLimiter: limiter, passwordSignInPerIpLimiter: limiter, passwordSetPerMemberLimiter: limiter,
  };
  const identities = new InMemoryMemberExternalIdentityRepo({});
  const deps: MemberOidcRouteDeps = { members, listProviders: async () => enabled ? [provider] : [],
    links: { ...toPublicMembersWriteServiceDeps(members), identities,
      transaction: async body => { inTransaction = true; try { return await body(); } finally { inTransaction = false; } },
      lockKey: async value => { assert.equal(inTransaction, true); locks.push(value); },
      reportFailure: ({ operation, error }) => { reportServerFailure({ error, operation: `public:${operation}` }, { reporter: routeErrors.reporter }); } },
    protocol: { ...crypto, ...oidcOperationsFixture, origin: originFixture(),
      resolveProvider: async () => enabled ? provider : null,
      resolveClient: async () => ({ clientId: "client", clientSecret: "secret-never-returned", authMethod: "client_secret_post" }),
      httpPorts: { guard: { assertSafeUrl: ({ raw }) => new URL(raw) }, fetchFn: async ({ url }, init) => {
        if (String(url) === provider.jwksUri) return Response.json({ keys: [jwk] });
        assert.equal(String(url), provider.tokenEndpoint);
        exchanges++;
        const code = new URLSearchParams(String(init?.body)).get("code")!;
        if (usedCodes.has(code)) return Response.json({ error: "invalid_grant" }, { status: 400 });
        usedCodes.add(code);
        const now = Math.floor(crypto.clock.nowMs() / 1000);
        const payload = `${encode({ alg: "RS256", kid: "key" })}.${encode({ iss: provider.issuer, aud: "client", sub: "subject", iat: now, exp: now + 300, nonce: codeNonces.get(code), ...claims })}`;
        const signature = sign("RSA-SHA256", Buffer.from(payload), invalidSignature ? wrongKey.privateKey : key.privateKey).toString("base64url");
        return Response.json({ token_type: "Bearer", access_token: "transient-token", id_token: `${payload}.${signature}` });
      } } },
  };
  const app = express(); app.use(express.json());
  for (const register of [registerMemberLoginProvidersRoute, registerMemberOidcStartRoute, registerMemberOidcCallbackRoute,
    registerMemberOidcVerifyEmailRoute, registerMemberUnlinkIdentityRoute]) register({ errors: routeErrors, app, deps });
  registerPublicMemberMeRoute({ errors: routeErrors, app, deps: members }, { login: deps });
  async function start(base: string, memberCookie = "") {
    crypto.clock.advanceMs(1);
    const response = await fetch(`${base}${OIDC}/start`, { redirect: "manual", headers: { cookie: memberCookie } });
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get("location")!);
    const nonce = location.searchParams.get("nonce")!;
    sequence++;
    const params = new URLSearchParams({ state: location.searchParams.get("state")!, code: `code-${sequence}` });
    codeNonces.set(`code-${sequence}`, nonce);
    return { response, location, params, binding: cookie(response, MEMBER_OIDC_BINDING_COOKIE) };
  }
  async function seed(status: MemberRecord["status"] = "active", email = "person@gmail.com") {
    const record: MemberRecord = { id: "member", workspaceId: "ws", email, status,
      emailVerifiedAt: crypto.clock.nowIso(), createdAt: crypto.clock.nowIso(), updatedAt: crypto.clock.nowIso(), version: 1 };
    await members.memberRepo.save(record); return record;
  }
  async function memberCookie(record: MemberRecord) {
    const result = await issueMemberSession({ deps: deps.links, member: record, nowIso: crypto.clock.nowIso() });
    return `tovu_member_session=${result.rawSessionToken}`;
  }
  return { ...crypto, app, deps, members, identities, claims, locks, sent, start, seed, memberCookie,
    exchanges: () => exchanges, disable: () => { enabled = false; }, badSignature: () => { invalidSignature = true; } };
}

function callback(base: string, params: URLSearchParams, binding = "") {
  return fetch(`${base}${OIDC}/callback?${params}`, { redirect: "manual", headers: { cookie: binding } });
}

/** Start/callback are top-level pages: a refusal is a 303 back to /signin with the fixed code. */
function refusedTo(response: globalThis.Response, code = "LOGIN_INVALID") {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `/signin#oidcError=${code}`);
  assert.ok(!cookie(response, "tovu_member_session"));
}

function post(base: string, path: string, body: unknown, cookies = "", extra: Record<string, string> = {}) {
  return fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", cookie: cookies, ...extra }, body: JSON.stringify(body) });
}

test("S3 provider metadata and plain start expose no client secrets; callback cookie is host-only and scoped", async t => {
  const f = fixture(), base = await startTestServer(f.app, t);
  const response = await fetch(`${base}${BASE}/login-providers`);
  assert.deepEqual(await response.json(), { providers: [{ id: "google", label: "Google" }] });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const started = await f.start(base);
  const header = started.response.headers.get("set-cookie")!;
  for (const attribute of ["HttpOnly", "Secure", "SameSite=Lax", `Path=${OIDC}/callback`]) assert.ok(header.includes(attribute));
  assert.ok(!header.includes("Domain="));
  assert.ok(!started.location.href.includes(started.binding.split("=")[1]));
  assert.ok(!started.location.href.includes("secret-never-returned"));
  assert.equal(started.location.searchParams.get("redirect_uri"), `https://site.example${OIDC}/callback`);
});

test("OIDC start and callback bind consent to their own requests and report only bounded outcomes", { timeout: 5000 }, async t => {
  const f = fixture();
  const events: ProductEvent[] = [];
  const paths: string[] = [];
  const requested = deferred<void>();
  const failed = deferred<void>();
  f.members.visitorTracker = createTracker({ productAnalytics: {
    capture(event) {
      events.push(event);
      if (event.name === "member_sign_in_requested") requested.resolve();
      if (event.name === "member_sign_in_failed") failed.resolve();
    },
    identify() {},
  } });
  f.members.visitorAnalyticsProof = async ({ request }) => {
    paths.push(request.path);
    return { receiptId: "oidc-policy-receipt", policyVersion: "1" };
  };
  f.members.visitorAnalyticsDeliveryAllowed = async ({ proof }) =>
    proof.receiptId === "oidc-policy-receipt" && proof.policyVersion === "1";
  const base = await startTestServer(f.app, t);

  const started = await f.start(base);
  assert.ok(started.binding.startsWith("__Secure-tovu_member_login_binding="));
  await requested.promise;
  const denied = await callback(base, new URLSearchParams({ error: "access_denied" }), started.binding);
  refusedTo(denied, "LOGIN_CANCELLED");
  await failed.promise;

  assert.deepEqual(paths, [`${OIDC}/start`, `${OIDC}/callback`]);
  assert.deepEqual(events.map(({ name, properties }) => ({ name, properties })), [
    { name: "member_sign_in_requested", properties: { method: "oidc", realm: "member" } },
    { name: "member_sign_in_failed", properties: { method: "oidc", realm: "member", reasonClass: "authentication_failed" } },
  ]);
  assert.equal(f.exchanges(), 0);
});

for (const proof of ["missing", "wrong", "duplicate", "duplicate-spaced", "forwarded"] as const) {
  test(`S3 ${proof} callback binding refuses before exchange and clears cookie`, async t => {
    const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base);
    const wrong = `${MEMBER_OIDC_BINDING_COOKIE}=${Buffer.alloc(32, 7).toString("base64url")}`;
    const binding = { missing: "", wrong, duplicate: `${start.binding}; ${wrong}`,
      "duplicate-spaced": `${start.binding}; ${wrong.replace("=", " =")}`, forwarded: "tovu_session=staff-only" }[proof];
    const response = await callback(base, start.params, binding);
    refusedTo(response); assert.equal(f.exchanges(), 0);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.ok(response.headers.get("set-cookie")!.includes("Expires=Thu, 01 Jan 1970"));
    assert.ok(!cookie(response, "tovu_member_session"));
  });
}

for (const mode of ["tampered", "expired", "denied", "duplicate-state", "duplicate-code"] as const) {
  test(`S3 ${mode} callback is refused without revealing upstream diagnostics`, async t => {
    const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base);
    if (mode === "tampered") start.params.set("state", `${start.params.get("state")}x`);
    if (mode === "expired") f.clock.advanceMs(600001);
    if (mode === "denied") start.params.set("error", "access_denied");
    if (mode === "duplicate-state") start.params.append("state", "attacker");
    if (mode === "duplicate-code") start.params.append("code", "attacker");
    const response = await callback(base, start.params, start.binding);
    // Cancel at the provider gets its own message; every other refusal stays the uniform code.
    refusedTo(response, mode === "denied" ? "LOGIN_CANCELLED" : "LOGIN_INVALID"); assert.equal(f.exchanges(), 0);
    assert.doesNotMatch(await response.text(), /invalid_grant|secret|transient|attacker/, "no upstream diagnostics in the body");
  });
}

for (const override of [{ iss: "https://attacker.example" }, { aud: "wrong" }, { nonce: "wrong" }, { exp: 1 },
  { email_verified: undefined }, { email_verified: "true" }, { email_verified: false }]) {
  test(`S3 invalid OIDC claim ${JSON.stringify(override)} never creates a member session`, async t => {
    const f = fixture(override), base = await startTestServer(f.app, t), start = await f.start(base);
    const response = await callback(base, start.params, start.binding);
    refusedTo(response);
    assert.deepEqual((await f.members.memberRepo.list({ workspaceId: "ws" })).items, []);
  });
}

test("an OIDC start the provider cannot serve redirects to sign-in and reports one bounded failure, never a request", { timeout: 5000 }, async t => {
  const f = fixture();
  const events: ProductEvent[] = [];
  const failed = deferred<void>();
  f.members.visitorTracker = createTracker({ productAnalytics: {
    capture(event) { events.push(event); if (event.name === "member_sign_in_failed") failed.resolve(); },
    identify() {},
  } });
  f.members.visitorAnalyticsProof = async () => ({ receiptId: "start-receipt", policyVersion: "1" });
  f.members.visitorAnalyticsDeliveryAllowed = async ({ proof }) => proof.receiptId === "start-receipt";
  const base = await startTestServer(f.app, t);
  f.disable();

  const response = await fetch(`${base}${OIDC}/start`, { redirect: "manual" });
  refusedTo(response, "LOGIN_UNAVAILABLE");
  assert.equal(cookie(response, MEMBER_OIDC_BINDING_COOKIE), "", "no callback binding is issued");
  await failed.promise;
  assert.deepEqual(events.map(({ name, properties }) => ({ name, properties })), [
    { name: "member_sign_in_failed", properties: { method: "oidc", realm: "member", reasonClass: "authentication_failed" } },
  ]);
  assert.equal(f.exchanges(), 0);
});

test("S3 invalid signature fails closed", async t => {
  const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base); f.badSignature();
  refusedTo(await callback(base, start.params, start.binding));
});

test("S3 first auto-link activates pending and revokes active members' existing sessions", async t => {
  for (const status of ["pending", "active"] as const) {
    const f = fixture(), member = await f.seed(status), oldCookie = await f.memberCookie(member);
    const base = await startTestServer(f.app, t), start = await f.start(base);
    const response = await callback(base, start.params, start.binding);
    assert.equal(response.status, 303); assert.equal(response.headers.get("location"), "/account");
    assert.ok(cookie(response, "tovu_member_session"));
    const me = await fetch(`${base}${BASE}/me`, { headers: { cookie: cookie(response, "tovu_member_session") } });
    assert.deepEqual(await me.json(), { member: { id: member.id, email: member.email, status: "active" }, identities: [{ providerId: "google", label: "Google" }] });
    const old = await fetch(`${base}${BASE}/me`, { headers: { cookie: oldCookie } });
    assert.deepEqual(await old.json(), { member: null, identities: [] });
    assert.deepEqual(f.locks.slice(0, 2), ["members:external-identities:ws", "trash:member:ws:member"]);
    refusedTo(await callback(base, start.params, start.binding)); // provider code is single-use
  }
});

for (const status of ["disabled", "trash"] as const) {
  test(`S3 ${status} member cannot link or mint a session`, async t => {
    const f = fixture(); await f.seed(status);
    const base = await startTestServer(f.app, t), start = await f.start(base);
    refusedTo(await callback(base, start.params, start.binding), "LOGIN_BLOCKED");
    assert.deepEqual(await f.identities.listByMember({ workspaceId: "ws", memberId: "member" }), []);
  });
}

test("S3 signed-in connect binds to that member on both legs and /me rejects duplicate member cookies", async t => {
  const f = fixture({ email: "different@custom.example" }); const member = await f.seed();
  const memberCookie = await f.memberCookie(member), base = await startTestServer(f.app, t), start = await f.start(base, memberCookie);
  refusedTo(await callback(base, start.params, start.binding));
  const response = await callback(base, start.params, `${start.binding}; ${memberCookie}`);
  assert.equal(response.status, 303); assert.equal(response.headers.get("location"), "/account");
  assert.equal(f.sent.length, 0, "deliberate connect does not auto-link by mailbox");
  const identity = await f.identities.findBySubject({ workspaceId: "ws", issuer: provider.issuer, subject: "subject" });
  assert.equal(identity?.memberId, member.id);
  const duplicate = await fetch(`${base}${BASE}/me`, { headers: { cookie: `${memberCookie}; ${memberCookie}` } });
  assert.equal(duplicate.status, 401);
});

test("/me answers a session-store outage with the redacted member-auth 500, not a login refusal or the raw cause", async t => {
  const f = fixture(); const member = await f.seed();
  const memberCookie = await f.memberCookie(member), base = await startTestServer(f.app, t);
  f.members.memberSessionRepo.findByTokenHash = async () => { throw new Error("PRIVATE_SESSION_STORE_DOWN"); };
  const response = await fetch(`${base}${BASE}/me`, { headers: { cookie: memberCookie } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "The site couldn’t complete sign-in. Try the original action again and report this error ID if it keeps happening.", errorId: "ERR-7E57-0000-0000-0000" });
});

async function emailContinuation(f: ReturnType<typeof fixture>, base: string) {
  const start = await f.start(base), response = await callback(base, start.params, start.binding);
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location")!, "https://site.example");
  assert.equal(location.pathname, "/signin");
  const params = new URLSearchParams(location.hash.slice(1));
  const code = /\b(\d{6})\b/.exec(f.sent.at(-1)!.text!)![1];
  const body = { continuation: params.get("continuation")!, challengeId: params.get("challengeId")!, code };
  assert.equal(params.get("oidc"), "google");
  assert.ok(!JSON.stringify(body).includes("transient-token"));
  assert.ok(!cookie(response, "tovu_member_session"));
  assert.ok(response.headers.getSetCookie().some(value => value.includes(`Path=${OIDC}/verify-email`)));
  return { body, binding: cookie(response, MEMBER_OIDC_PROOF_COOKIE) };
}

test("S3 custom domain requires one browser-bound emailed code; retries spend budget, success clears proof and replay fails", async t => {
  const f = fixture({ email: "person@custom.example" }), base = await startTestServer(f.app, t);
  const proof = await emailContinuation(f, base);
  const wrongCode = proof.body.code === "000000" ? "999999" : "000000";
  assert.equal((await post(base, `${OIDC}/verify-email`, { ...proof.body, code: wrongCode }, proof.binding)).status, 401);
  const challenge = await f.members.magicLinkRepo.findById({ workspaceId: "ws", id: proof.body.challengeId });
  assert.equal(challenge?.failedAttempts, 1);
  const success = await post(base, `${OIDC}/verify-email`, proof.body, proof.binding);
  assert.equal(success.status, 200); assert.ok(cookie(success, "tovu_member_session"));
  assert.ok(success.headers.getSetCookie()[0].startsWith(`${MEMBER_OIDC_PROOF_COOKIE}=`));
  assert.ok(success.headers.getSetCookie()[1].startsWith('tovu_member_session='));
  assert.ok(success.headers.getSetCookie().some(value => value.startsWith(`${MEMBER_OIDC_PROOF_COOKIE}=`) && value.includes("Expires=Thu, 01 Jan 1970")));
  assert.equal((await post(base, `${OIDC}/verify-email`, proof.body, proof.binding)).status, 401);
  const again = await f.start(base), login = await callback(base, again.params, again.binding);
  assert.equal(login.headers.get("location"), "/account"); assert.equal(f.sent.length, 1);
});

for (const budget of ["ip", "email"] as const) {
  test(`OIDC callback: exhausted continuation ${budget} budget redirects without sending mail or creating an identity`, async t => {
    const f = fixture({ email: "person@custom.example" });
    f.app.set("trust proxy", 1);
    const base = await startTestServer(f.app, t);
    const started = await f.start(base);
    const ipKeys: string[] = [], emailKeys: string[] = [];
    // Swap after mounting: the callback must consult the current delivery budgets.
    f.members.magicLinkPerIpLimiter = { check: async ({ key }) => {
      ipKeys.push(key);
      return budget === "ip" ? { allowed: false, retryAfterSeconds: 37 } : { allowed: true };
    } };
    f.members.magicLinkPerEmailLimiter = { check: async ({ key }) => {
      emailKeys.push(key);
      return { allowed: false, retryAfterSeconds: 53 };
    } };
    const response = await fetch(`${base}${OIDC}/callback?${started.params}`, {
      redirect: "manual", headers: { cookie: started.binding, "x-forwarded-for": "198.51.100.17" },
    });
    assert.equal(f.exchanges(), 1, "the verified provider identity reaches the delivery gate exactly once");
    assert.deepEqual(ipKeys, ["198.51.100.17"]);
    assert.deepEqual(emailKeys, budget === "ip" ? [] : ["person@custom.example"]);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/signin#oidcError=LOGIN_UNAVAILABLE");
    assert.equal(response.headers.get("retry-after"), null, "the internal 429 is discarded");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.doesNotMatch(response.headers.get("content-type") ?? "", /json/);
    assert.deepEqual(response.headers.getSetCookie(), [
      `${MEMBER_OIDC_BINDING_COOKIE}=; Path=${OIDC}/callback; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`,
    ]);
    assert.deepEqual(f.sent, []);
    assert.deepEqual((await f.members.memberRepo.list({ workspaceId: "ws" })).items, []);
    assert.equal(await f.identities.findBySubject({ workspaceId: "ws", issuer: provider.issuer, subject: "subject" }), null);

    // A fresh authorization after the budget recovers must reach the same email delivery path.
    f.members.magicLinkPerIpLimiter = { check: async () => ({ allowed: true }) };
    f.members.magicLinkPerEmailLimiter = { check: async () => ({ allowed: true }) };
    await emailContinuation(f, base);
    assert.equal(f.exchanges(), 2);
    assert.equal(f.sent.length, 1);
  });
}

test("OIDC email verification reports the committed member session without including the email or proof", { timeout: 5000 }, async t => {
  const f = fixture({ email: "person@custom.example" });
  const base = await startTestServer(f.app, t);
  const proof = await emailContinuation(f, base);
  const captured = deferred<void>();
  const events: ProductEvent[] = [];
  const proofPaths: string[] = [];
  f.members.visitorTracker = createTracker({ productAnalytics: {
    capture(event) {
      if (event.name === "member_signed_in") { events.push(event); captured.resolve(); }
    },
    identify() {},
  } });
  f.members.visitorAnalyticsProof = async ({ request }) => {
    proofPaths.push(request.path);
    return { receiptId: "verify-receipt", policyVersion: "1" };
  };
  f.members.visitorAnalyticsDeliveryAllowed = async ({ proof: consent }) =>
    consent.receiptId === "verify-receipt" && consent.policyVersion === "1";

  const response = await post(base, `${OIDC}/verify-email`, proof.body, proof.binding);
  assert.equal(response.status, 200);
  const { member, returnPath } = await response.json() as { member: { id: string }; returnPath: string };
  assert.equal(returnPath, "/account");
  assert.ok(cookie(response, "tovu_member_session").startsWith("tovu_member_session="));
  const sessions = (await f.members.memberSessionRepo.listByMember({ workspaceId: "ws", memberId: member.id }))
    .filter(session => !session.revokedAt);
  assert.equal(sessions.length, 1);
  const [session] = sessions;
  await captured.promise;
  assert.deepEqual([...new Set(proofPaths)], [`${OIDC}/verify-email`]);
  assert.deepEqual(events, [{
    name: "member_signed_in", userId: `member:ws:${member.id}`,
    properties: { eventId: `member-signed-in:${session!.id}`, method: "oidc", realm: "member", isNewMember: true },
  }]);
});

for (const mode of ["missing", "wrong", "duplicate", "tamper", "expire", "disable", "csrf", "inject"] as const) {
  test(`S3 continuation ${mode} refuses before consuming inbox code`, async t => {
    const f = fixture({ email: "person@custom.example" }), base = await startTestServer(f.app, t), proof = await emailContinuation(f, base);
    let binding = proof.binding;
    if (mode === "missing") binding = "";
    if (mode === "wrong") binding = `${MEMBER_OIDC_PROOF_COOKIE}=${Buffer.alloc(32, 8).toString("base64url")}`;
    if (mode === "duplicate") binding = `${binding}; ${binding}`;
    if (mode === "tamper") proof.body.continuation += "x";
    if (mode === "expire") f.clock.advanceMs(600001);
    if (mode === "disable") f.disable();
    const response = await post(base, `${OIDC}/verify-email`, mode === "inject" ? { ...proof.body, emailProofVerified: true } : proof.body,
      binding, mode === "csrf" ? { origin: "https://attacker.example" } : {});
    assert.equal(response.status, mode === "csrf" ? 403 : 401);
    assert.ok(!cookie(response, "tovu_member_session"));
    const challenge = await f.members.magicLinkRepo.findById({ workspaceId: "ws", id: proof.body.challengeId });
    assert.equal(challenge?.failedAttempts, 0); assert.ok(!challenge?.consumedAt);
    assert.deepEqual((await f.members.memberRepo.list({ workspaceId: "ws" })).items, []);
  });
}

test("S3 linked subject keeps original member when its provider email changes", async t => {
  const f = fixture(), base = await startTestServer(f.app, t), first = await f.start(base);
  const login = await callback(base, first.params, first.binding), original = await (await fetch(`${base}${BASE}/me`, { headers: { cookie: cookie(login, "tovu_member_session") } })).json();
  f.claims.email = "changed@custom.example";
  const second = await f.start(base), result = await callback(base, second.params, second.binding);
  assert.equal(result.headers.get("location"), "/account");
  const current = await (await fetch(`${base}${BASE}/me`, { headers: { cookie: cookie(result, "tovu_member_session") } })).json();
  assert.deepEqual(current, original); assert.equal(f.sent.length, 0);
});

test("S3 unlink marks identity, revokes all old sessions, reissues current, blocks auto-link and permits deliberate reconnect", async t => {
  const f = fixture(), member = await f.seed();
  await f.members.memberRepo.setPasswordHash({ workspaceId: "ws", memberId: member.id, passwordHash: "hash:x" });
  const base = await startTestServer(f.app, t), start = await f.start(base), login = await callback(base, start.params, start.binding);
  const oldCookie = cookie(login, "tovu_member_session"); f.clock.advanceMs(1);
  const response = await post(base, `${BASE}/identities/google/unlink`, {}, oldCookie);
  assert.equal(response.status, 200);
  const replacement = cookie(response, "tovu_member_session"); assert.ok(replacement && replacement !== oldCookie);
  const old = await fetch(`${base}${BASE}/me`, { headers: { cookie: oldCookie } });
  assert.deepEqual(await old.json(), { member: null, identities: [] });
  const current = await fetch(`${base}${BASE}/me`, { headers: { cookie: replacement } });
  assert.deepEqual(await current.json(), { member: { id: member.id, email: member.email, status: "active" }, identities: [] });
  assert.ok((await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
  const anonymous = await f.start(base); refusedTo(await callback(base, anonymous.params, anonymous.binding), "LOGIN_BLOCKED");
  const connect = await f.start(base, replacement);
  assert.equal((await callback(base, connect.params, `${connect.binding}; ${replacement}`)).status, 303);
  assert.ok(!(await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
});

for (const mode of ["stale", "no-alternative", "csrf", "duplicate", "staff", "foreign-workspace"] as const) {
  test(`S3 unlink refuses ${mode} without altering association or issuing a session`, async t => {
    const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base), login = await callback(base, start.params, start.binding);
    let sessionCookie = cookie(login, "tovu_member_session");
    if (mode === "stale") f.clock.advanceMs(900001);
    if (mode === "no-alternative") f.members.mailer.capabilities = () => ({ driver: "console", supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false });
    if (mode === "duplicate") sessionCookie = `${sessionCookie}; ${sessionCookie}`;
    if (mode === "staff") sessionCookie = "tovu_session=staff-only";
    const path = `${BASE}/identities/google/unlink`.replace("/workspaces/ws/", mode === "foreign-workspace" ? "/workspaces/other/" : "/workspaces/ws/");
    const response = await post(base, path, {}, sessionCookie, mode === "csrf" ? { origin: "https://attacker.example" } : {});
    const expected = new Map<string, number>([["csrf", 403], ["foreign-workspace", 404]]).get(mode) ?? 401;
    assert.equal(response.status, expected);
    assert.ok(!cookie(response, "tovu_member_session"));
    const { items: [member] } = await f.members.memberRepo.list({ workspaceId: "ws" });
    assert.ok(!(await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
  });
}

test("S3 strict IP limiter stops start and callback before protocol I/O", async t => {
  const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base);
  const deny = { check: async () => ({ allowed: false as const, retryAfterSeconds: 42 }) };
  f.members.passwordSignInPerIpLimiter = deny;
  assert.equal((await fetch(`${base}${OIDC}/start`, { redirect: "manual" })).status, 429);
  f.members.magicLinkCompleteAttemptLimiter = deny;
  const response = await callback(base, start.params, start.binding);
  assert.equal(response.status, 429); assert.equal(response.headers.get("retry-after"), "42"); assert.equal(f.exchanges(), 0);
});

test("S3 cross-site start is refused before a binding cookie; a revoked member cookie starts anonymously", async t => {
  const f = fixture(), member = await f.seed(), stale = await f.memberCookie(member), base = await startTestServer(f.app, t);
  const forced = await fetch(`${base}${OIDC}/start`, { redirect: "manual", headers: { cookie: stale, "sec-fetch-site": "cross-site" } });
  refusedTo(forced);
  assert.ok(!cookie(forced, MEMBER_OIDC_BINDING_COOKIE));
  await f.members.memberSessionRepo.revokeAllForMember({ workspaceId: "ws", memberId: member.id, revokedAt: f.clock.nowIso() });
  const start = await f.start(base, stale), login = await callback(base, start.params, `${start.binding}; ${stale}`);
  assert.equal(login.status, 303); assert.equal(login.headers.get("location"), "/account");
  assert.ok(cookie(login, "tovu_member_session"));
});

test("S3 unlink fences outstanding anonymous redirects and signed-in connects", async t => {
  const f = fixture(), member = await f.seed();
  await f.members.memberRepo.setPasswordHash({ workspaceId: "ws", memberId: member.id, passwordHash: "hash:x" });
  const base = await startTestServer(f.app, t), first = await f.start(base), login = await callback(base, first.params, first.binding);
  const sessionCookie = cookie(login, "tovu_member_session");
  const anonymous = await f.start(base), connect = await f.start(base, sessionCookie);
  f.clock.advanceMs(1);
  assert.equal((await post(base, `${BASE}/identities/google/unlink`, {}, sessionCookie)).status, 200);
  refusedTo(await callback(base, anonymous.params, anonymous.binding), "LOGIN_BLOCKED");
  refusedTo(await callback(base, connect.params, `${connect.binding}; ${sessionCookie}`));
  assert.ok((await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
});

test("S3 provider disable after start and workspace mismatch refuse completion before exchange", async t => {
  const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base);
  f.disable();
  refusedTo(await callback(base, start.params, start.binding));
  refusedTo(await fetch(`${base}${OIDC}/start`, { redirect: "manual" }), "LOGIN_UNAVAILABLE");
  const foreign = await fetch(`${base}${OIDC.replace("/workspaces/ws/", "/workspaces/other/")}/callback?${start.params}`, { headers: { cookie: start.binding } });
  assert.equal(foreign.status, 404); assert.equal(f.exchanges(), 0);
  assert.deepEqual(await (await fetch(`${base}${BASE}/login-providers`)).json(), { providers: [] });
});

test("S3 a pending member's provisioned password is not a usable alternative for unlink", async t => {
  const f = fixture({ email: "different@custom.example" }), member = await f.seed("pending");
  await f.members.memberRepo.setPasswordHash({ workspaceId: "ws", memberId: member.id, passwordHash: "hash:x" });
  const sessionCookie = await f.memberCookie(member), base = await startTestServer(f.app, t), start = await f.start(base, sessionCookie);
  const login = await callback(base, start.params, `${start.binding}; ${sessionCookie}`);
  assert.equal(login.status, 303);
  f.members.mailer.capabilities = () => ({ driver: "console", supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false });
  const response = await post(base, `${BASE}/identities/google/unlink`, {}, cookie(login, "tovu_member_session"));
  assert.equal(response.status, 401);
  assert.ok(!(await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
});

// F6 fix wave (L12 Stryker top-4, unlink-identity.ts): the 15-minute recent-auth window at both edges,
// the empty-body contract and the already-unlinked refusal, each with its fixed code.
async function unlinkAfter(t: test.TestContext, advanceMs: number, body: unknown = {}) {
  const f = fixture(), base = await startTestServer(f.app, t), start = await f.start(base), login = await callback(base, start.params, start.binding);
  const sessionCookie = cookie(login, "tovu_member_session");
  f.clock.advanceMs(advanceMs);
  const response = await post(base, `${BASE}/identities/google/unlink`, body, sessionCookie);
  const { items: [member] } = await f.members.memberRepo.list({ workspaceId: "ws" });
  const unlinked = Boolean((await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
  return { f, base, response, unlinked };
}

test("S3 unlink accepts a session exactly 15 minutes old", async t => {
  const { response, unlinked } = await unlinkAfter(t, 900000);
  assert.equal(response.status, 200);
  assert.equal(unlinked, true);
});

for (const [label, advanceMs] of [["15 minutes and 1 ms old", 900001], ["dated 1 ms in the future", -1]] as const) {
  test(`S3 unlink refuses a session ${label} as LOGIN_BLOCKED`, async t => {
    const { response, unlinked } = await unlinkAfter(t, advanceMs);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "member login failed", code: "LOGIN_BLOCKED" });
    assert.equal(unlinked, false);
  });
}

for (const body of [[], ["google"], { providerId: "google" }]) {
  test(`S3 unlink refuses a non-empty or non-object body ${JSON.stringify(body)} as LOGIN_INVALID`, async t => {
    const { response, unlinked } = await unlinkAfter(t, 1, body);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "member login failed", code: "LOGIN_INVALID" });
    assert.equal(unlinked, false);
  });
}

test("S3 unlinking an already-unlinked provider is LOGIN_INVALID and issues no session", async t => {
  const { base, response } = await unlinkAfter(t, 1);
  assert.equal(response.status, 200);
  const again = await post(base, `${BASE}/identities/google/unlink`, {}, cookie(response, "tovu_member_session"));
  assert.equal(again.status, 401);
  assert.deepEqual(await again.json(), { error: "member login failed", code: "LOGIN_INVALID" });
  assert.ok(!cookie(again, "tovu_member_session"));
});

// F6 fix wave (Stryker re-score of unlink-identity.ts / oidc-verify-email.ts / me.ts): the alternative
// sign-in rule's two arms, the strict per-IP limiters, the success body and the provider-list fallback.
async function linkedLogin(t: test.TestContext) {
  const f = fixture(), member = await f.seed(), base = await startTestServer(f.app, t), start = await f.start(base);
  const login = await callback(base, start.params, start.binding);
  return { f, member, base, sessionCookie: cookie(login, "tovu_member_session") };
}
const unverified = async (f: ReturnType<typeof fixture>) => {
  const { items: [current] } = await f.members.memberRepo.list({ workspaceId: "ws" });
  await f.members.memberRepo.save({ ...current!, emailVerifiedAt: undefined, version: current!.version + 1 });
};

test("S3 unlink: an active member with a password needs no verified inbox, and the reply is exactly {ok:true}", async t => {
  const { f, member, base, sessionCookie } = await linkedLogin(t);
  await f.members.memberRepo.setPasswordHash({ workspaceId: "ws", memberId: member.id, passwordHash: "hash:x" });
  await unverified(f);
  const response = await post(base, `${BASE}/identities/google/unlink`, {}, sessionCookie);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("S3 unlink: with no password and no verified inbox there is no alternative sign-in (LOGIN_BLOCKED)", async t => {
  const { f, member, base, sessionCookie } = await linkedLogin(t);
  await unverified(f);
  const response = await post(base, `${BASE}/identities/google/unlink`, {}, sessionCookie);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "member login failed", code: "LOGIN_BLOCKED" });
  assert.ok(!(await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
});

test("S3 unlink and verify-email stop at their strict limiters with 429 and change nothing", async t => {
  const { f, member, base, sessionCookie } = await linkedLogin(t);
  const deny = { check: async () => ({ allowed: false as const, retryAfterSeconds: 7 }) };
  f.members.passwordSignInPerIpLimiter = deny;
  const unlink = await post(base, `${BASE}/identities/google/unlink`, {}, sessionCookie);
  assert.equal(unlink.status, 429);
  assert.equal(unlink.headers.get("retry-after"), "7");
  assert.ok(!(await f.identities.findByMemberAndProvider({ workspaceId: "ws", memberId: member.id, providerId: "google" }))?.unlinkedAt);
  f.members.magicLinkCompleteAttemptLimiter = deny;
  const verify = await post(base, `${OIDC}/verify-email`, { continuation: "c", challengeId: "ch", code: "123456" });
  assert.equal(verify.status, 429);
  assert.equal((await verify.json() as { code: string }).code, "RATE_LIMIT_EXCEEDED");
});

test("S3 /me still lists linked identities (labelled by provider id) when the provider list cannot load", async t => {
  const { f, base, sessionCookie } = await linkedLogin(t);
  f.deps.listProviders = async () => { throw new Error("plugin registry down"); };
  const me = await fetch(`${base}${BASE}/me`, { headers: { cookie: sessionCookie } });
  assert.deepEqual((await me.json() as { identities: unknown }).identities, [{ providerId: "google", label: "google" }]);
});

test("/me labels only this member's current links and keeps a disconnected provider available for unlink", async t => {
  const f = fixture();
  const member = await f.seed();
  const sessionCookie = await f.memberCookie(member);
  for (const [providerId, memberId, unlinked] of [
    ["google", member.id, false], ["retired", member.id, true],
    ["disconnected", member.id, false], ["email", member.id, false], ["foreign", "another-member", false],
  ] as const) {
    await f.identities.save({ id: `identity-${providerId}`, workspaceId: "ws", memberId, providerId,
      issuer: `https://${providerId}.example`, subject: `private-subject-${providerId}`, linkedAt: f.clock.nowIso(),
      ...(unlinked ? { unlinkedAt: f.clock.nowIso() } : {}),
    });
  }
  const providerReads: unknown[] = [];
  f.deps.listProviders = async input => {
    providerReads.push(input);
    return [{ ...provider, label: "Current Google label" }, { ...provider, id: "email", label: "Email provider" }];
  };
  const base = await startTestServer(f.app, t);
  const response = await fetch(`${base}${BASE}/me`, { headers: { cookie: sessionCookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    member: { id: "member", email: "person@gmail.com", status: "active" },
    identities: [{ providerId: "disconnected", label: "disconnected" }, { providerId: "email", label: "Email provider" },
      { providerId: "google", label: "Current Google label" }],
  });
  assert.deepEqual(providerReads, [{ workspaceId: "ws" }]);
});


test('S3 a session lost after the unlink lock refuses without a replacement cookie or identity change', async t => {
  const f = fixture(), member = await f.seed(), base = await startTestServer(f.app, t);
  const start = await f.start(base), login = await callback(base, start.params, start.binding);
  const currentCookie = cookie(login, 'tovu_member_session');
  assert.equal(login.status, 303);
  assert.match(currentCookie, /^tovu_member_session=.+/);
  const lock = f.deps.links.lockKey.bind(f.deps.links);
  t.mock.method(f.deps.links, 'lockKey', async (value: Parameters<typeof lock>[0]) => {
    await lock(value);
    if (value === `trash:member:ws:${member.id}`) await f.members.memberSessionRepo.revokeAllForMember({ workspaceId: 'ws', memberId: member.id, revokedAt: f.clock.nowIso() });
  });
  const response = await post(base, `${BASE}/identities/google/unlink`, {}, currentCookie);
  assert.equal(response.status, 401);
  assert.ok(!cookie(response, 'tovu_member_session'));
  const link = await f.identities.findByMemberAndProvider({ workspaceId: 'ws', memberId: member.id, providerId: 'google' });
  assert.ok(link, 'the original identity link still exists');
  assert.equal(link.unlinkedAt ?? null, null);
});

test('S3 failed callback and continuation protocols never read the identity-link binding', async t => {
  const f = fixture({ email: 'person@custom.example' }), base = await startTestServer(f.app, t);
  const proof = await emailContinuation(f, base);
  const started = await f.start(base);
  let linkReads = 0;
  const links = f.deps.links;
  Object.defineProperty(f.deps, 'links', { get: () => { linkReads++; return links; } });
  f.badSignature();
  refusedTo(await callback(base, started.params, started.binding));
  assert.equal(linkReads, 0);
  const response = await post(base, `${OIDC}/verify-email`, { ...proof.body, continuation: 'invalid-sealed-continuation' }, proof.binding);
  assert.equal(response.status, 401);
  assert.equal(linkReads, 0);
  assert.ok(!cookie(response, 'tovu_member_session'));
});

test("memory-only members publish no login providers and refuse OIDC without disclosing foreign workspaces", async (t) => {
  const deps = createRouteDeps();
  assert.equal(deps.contentKernel, undefined);
  const base = await startTestServer(createApp(deps), t);
  const workspace = `${base}/api/members/v1/workspaces/${encodeURIComponent(deps.workspaceId)}`;
  const foreign = `${base}/api/members/v1/workspaces/not-this-workspace`;
  const providers = await fetch(`${workspace}/login-providers`);
  assert.equal(providers.status, 200);
  assert.equal(providers.headers.get("cache-control"), "no-store");
  assert.equal(providers.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await providers.json(), { providers: [] });

  const startPath = "/oidc/google/start";
  const choice = await fetch(workspace + startPath, { redirect: "manual" });
  assert.equal(choice.status, 503);
  assert.equal(choice.headers.get("location"), null);
  assert.equal(choice.headers.get("cache-control"), "no-store");
  assert.deepEqual(await choice.json(), { error: "member login failed", code: "LOGIN_UNAVAILABLE" });
  for (const path of ["/login-providers", startPath]) {
    const refused = await fetch(foreign + path, { redirect: "manual" });
    assert.equal(refused.status, 404);
    assert.equal(refused.headers.get("cache-control"), "no-store");
    assert.deepEqual(await refused.json(), { error: "workspace was not found" });
  }
});
