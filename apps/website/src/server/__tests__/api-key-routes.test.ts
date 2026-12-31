import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { loginAsOwner } from "./helpers/http-test-server.js";

/**
 * @file Route-level proof of SPEC-006 REQ-08 (API keys) — the three admin endpoints
 * `openapi/006-identity-and-authorization.yaml` documents, plus the Bearer credential path they
 * exist to enable. Mirrors `identity-crud-routes.test.ts`'s harness (`bootServer`/`loginAs`) and
 * dev-seed credentials (`admin`/`tovu-dev`, `deps.workspaceId === "workspace-local"`).
 *
 * What each block proves, in the order a real caller would hit them: mint a machine principal →
 * issue a key against it → authenticate a real gated mutation with that key → revoke → confirm the
 * key is dead. The three refusal blocks at the end are the ones that matter most: an unknown key,
 * an expired key, and — the escalation guard — a key that DOES hold `apikey.manage` and still
 * cannot mint, issue, or revoke, proving the refusal is about the credential type and not about a
 * missing permission.
 */

const WORKSPACE = "workspace-local";

async function bootServer(deps: ReturnType<typeof createRouteDeps>, options?: Parameters<typeof createApp>[1]) {
  const server = createServer(createApp(deps, options));
  server.listen(0);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function loginAs(baseUrl: string, username: string, password: string) {
  const res = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return { res, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

/** The seeded built-in policies, by their seed names (`identity/seed.ts`). */
async function builtinPolicyId(baseUrl: string, cookie: string, name: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/policies`, { headers: { cookie } });
  const body = (await res.json()) as { policies: Array<{ id: string; name: string }> };
  const policy = body.policies.find((row) => row.name === name);
  assert.ok(policy, `seed created the ${name} policy`);
  return policy.id;
}

async function mintPrincipal(baseUrl: string, cookie: string, displayName: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/admin/v1/api-keys/principals`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ displayName }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { principal: { id: string } };
  return body.principal.id;
}

interface IssueInput {
  principalId: string;
  label: string;
  policyIds: string[];
  expiresAt?: string;
}

async function issueKey(baseUrl: string, cookie: string, input: IssueInput) {
  const res = await fetch(`${baseUrl}/api/admin/v1/api-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { apiKey?: { id: string; rawKey: string }; code?: string; error?: string };
  return { res, body };
}

/** `issueKey` for the happy path: asserts 201 and hands back the key itself, so the success tests
 *  below read `key.rawKey` rather than re-checking a status and unwrapping an optional each time. */
async function issuedKey(baseUrl: string, cookie: string, input: IssueInput) {
  const { res, body } = await issueKey(baseUrl, cookie, input);
  assert.equal(res.status, 201);
  const apiKey = body.apiKey;
  assert.ok(apiKey, "issue returned an apiKey");
  return apiKey;
}

/** Read a persisted key row, asserting it exists — the tests that call this just wrote it. */
async function storedKey(deps: ReturnType<typeof createRouteDeps>, id: string) {
  const stored = await deps.apiKeyRepo.findById({ workspaceId: WORKSPACE, id });
  assert.ok(stored, `key row ${id} was persisted`);
  return stored;
}

/** A logged-in principal holding no roles and no policies — the "authenticated but ungranted" case. */
async function loginBarePrincipal(deps: ReturnType<typeof createRouteDeps>, baseUrl: string) {
  await deps.identityReady;
  const principalId = "bare-principal-apikeys";
  await deps.principalRepo.save({
    id: principalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Bare",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId,
    workspaceId: deps.workspaceId,
    username: "bare-apikeys",
    passwordHash: await deps.passwordHasher.hash({ password: "bare-p4ssw0rd!" }),
  });
  const { cookie } = await loginAs(baseUrl, "bare-apikeys", "bare-p4ssw0rd!");
  return cookie;
}

test("APIKEY_PRINCIPAL_CREATE mints an active, grantless api_key principal", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const res = await fetch(`${baseUrl}/api/admin/v1/api-keys/principals`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ displayName: "Tovu-Runner" }),
  });

  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    principal: { id: string; kind: string; status: string; workspaceId: string; displayName: string };
  };
  assert.equal(body.principal.kind, "api_key");
  assert.equal(body.principal.status, "active");
  assert.equal(body.principal.workspaceId, WORKSPACE);
  assert.equal(body.principal.displayName, "Tovu-Runner");

  // Grantless is the precondition ISSUE_API_KEY re-verifies — assert it directly, not by proxy.
  const roles = await deps.principalRoleRepo.listByPrincipalId({
    workspaceId: WORKSPACE,
    principalId: body.principal.id,
  });
  const policies = await deps.principalPolicyRepo.listByPrincipalId({
    workspaceId: WORKSPACE,
    principalId: body.principal.id,
  });
  assert.deepEqual([roles.length, policies.length], [0, 0]);
});

test("APIKEY_PRINCIPAL_CREATE refuses a blank displayName and any kind other than api_key", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const headers = { "content-type": "application/json", cookie };

  const blank = await fetch(`${baseUrl}/api/admin/v1/api-keys/principals`, {
    method: "POST",
    headers,
    body: JSON.stringify({ displayName: "   " }),
  });
  assert.equal(blank.status, 400);
  assert.equal(((await blank.json()) as { code: string }).code, "VALIDATION_ERROR");

  // 'user' would otherwise be a second creation path for a privileged kind.
  const wrongKind = await fetch(`${baseUrl}/api/admin/v1/api-keys/principals`, {
    method: "POST",
    headers,
    body: JSON.stringify({ displayName: "Sneaky", kind: "user" }),
  });
  assert.equal(wrongKind.status, 400);
  assert.equal(((await wrongKind.json()) as { code: string }).code, "VALIDATION_ERROR");
});

test("APIKEY_ISSUE returns the raw key once and persists only a hash of it", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");

  const { id, rawKey } = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "runner-key",
    policyIds: [editorPolicyId],
  });
  assert.match(rawKey, /^tovu_ak_[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/);

  // INV-05: the stored row must contain neither the raw key nor its secret half.
  const stored = await storedKey(deps, id);
  const secret = rawKey.split(".")[1];
  assert.ok(!stored.keyHash.includes(secret), "keyHash does not embed the secret");
  assert.ok(!JSON.stringify(stored).includes(secret), "no field on the row embeds the secret");
  assert.equal(stored.prefix, rawKey.split(".")[0]);

  // The snapshot is frozen and 1:1 with the key (F-054-01).
  const snapshotId = stored.issuedPolicyId;
  assert.ok(snapshotId, "the key records its issuance snapshot");
  const snapshot = await deps.policyRepo.findById({ workspaceId: WORKSPACE, id: snapshotId });
  assert.equal(snapshot?.isFrozen, true);
  const beforePermissions = await deps.policyPermissionRepo.listByPolicyId({ workspaceId: WORKSPACE, policyId: snapshotId });
  assert.ok(beforePermissions.length > 0);
  const bearer = { authorization: `Bearer ${rawKey}` };
  const beforeMe = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer });
  assert.equal(beforeMe.status, 200);
  const beforeEffective = ((await beforeMe.json()) as { effectivePermissions: string[] }).effectivePermissions;
  const permissionUrl = `${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/policies/${snapshotId}/permissions`;
  const addition = await fetch(permissionUrl, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ permission: "apikey.manage" }) });
  assert.equal(addition.status, 400);
  assert.deepEqual(await addition.json(), { error: "cannot write a permission onto a built-in or frozen policy", code: "VALIDATION_ERROR" });
  assert.deepEqual(await deps.policyPermissionRepo.listByPolicyId({ workspaceId: WORKSPACE, policyId: snapshotId }), beforePermissions);
  const removal = await fetch(`${permissionUrl}/${beforePermissions[0].id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(removal.status, 400);
  assert.deepEqual(await removal.json(), { error: "cannot remove a permission from a built-in or frozen policy", code: "VALIDATION_ERROR" });
  assert.deepEqual(await deps.policyPermissionRepo.listByPolicyId({ workspaceId: WORKSPACE, policyId: snapshotId }), beforePermissions);
  const afterMe = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer });
  assert.equal(afterMe.status, 200);
  assert.deepEqual(((await afterMe.json()) as { effectivePermissions: string[] }).effectivePermissions, beforeEffective);
});

test("a request authenticates with Authorization: Bearer <raw-key> and performs a gated mutation", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");
  const key = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "runner-key",
    policyIds: [editorPolicyId],
  });
  const bearer = { authorization: `Bearer ${key.rawKey}` };

  // AUTH_ME resolves the key to its bound principal and its snapshotted permissions.
  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer });
  assert.equal(me.status, 200);
  const meBody = (await me.json()) as { user: { id: string }; effectivePermissions: string[] };
  assert.equal(meBody.user.id, principalId);
  assert.ok(meBody.effectivePermissions.includes("content.write"));
  assert.ok(!meBody.effectivePermissions.includes("*"), "a key snapshot never carries the wildcard");

  // The real point: an existing authorize()-gated route works unchanged for this principal.
  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/posts`, {
    method: "POST",
    headers: { ...bearer, "content-type": "application/json" },
    body: JSON.stringify({ title: "Written by an API key" }),
  });
  assert.equal(created.status, 201);

  // `ApiKey <raw-key>` (the spelling api.spec §2 uses) is accepted too.
  const viaApiKeyScheme = await fetch(`${baseUrl}/api/admin/v1/auth/me`, {
    headers: { authorization: `ApiKey ${key.rawKey}` },
  });
  assert.equal(viaApiKeyScheme.status, 200);
});

// Pins dev-auth.ts:668 — an API-key principal without a user row uses displayName as its username.
test("AUTH_ME returns the API-key principal's displayName as username when no user row exists", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Display Name Fallback Probe");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");
  const key = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "display-name-fallback-key",
    policyIds: [editorPolicyId],
  });
  assert.strictEqual(await deps.userRepo.findByPrincipalId({ workspaceId: WORKSPACE, principalId }), null);

  const res = await fetch(`${baseUrl}/api/admin/v1/auth/me`, {
    headers: { authorization: `Bearer ${key.rawKey}` },
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as { user: { id: string; username: string } };
  assert.deepEqual(body.user, { id: principalId, username: "Display Name Fallback Probe" });
});

test("APIKEY_REVOKE is 204 and the revoked key is rejected on the very next request", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");
  const key = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "runner-key",
    policyIds: [editorPolicyId],
  });
  const bearer = { authorization: `Bearer ${key.rawKey}` };

  assert.equal((await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer })).status, 200);

  const revoked = await fetch(`${baseUrl}/api/admin/v1/api-keys/${key.id}/revoke`, {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(revoked.status, 204);
  assert.equal(await revoked.text(), "");

  assert.equal((await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer })).status, 401);
  const afterRevoke = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/posts`, {
    method: "POST",
    headers: { ...bearer, "content-type": "application/json" },
    body: JSON.stringify({ title: "Should never be written" }),
  });
  assert.equal(afterRevoke.status, 401);

  // The issuance snapshot is emptied, so the bound principal is left holding nothing.
  const stored = await storedKey(deps, key.id);
  assert.ok(stored.issuedPolicyId, "the key records its issuance snapshot");
  const snapshotRows = await deps.policyPermissionRepo.listByPolicyId({
    workspaceId: WORKSPACE,
    policyId: stored.issuedPolicyId,
  });
  assert.equal(snapshotRows.length, 0);

  // Idempotent: revoking again is still a 204, not a 409.
  const again = await fetch(`${baseUrl}/api/admin/v1/api-keys/${key.id}/revoke`, {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(again.status, 204);
});

test("an unknown, malformed, or expired key is rejected 401", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");

  // Well-formed but never issued; well-formed prefix with a wrong secret; and outright garbage.
  const live = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "runner-key",
    policyIds: [editorPolicyId],
  });
  const realPrefix = live.rawKey.split(".")[0];
  const candidates = [
    "tovu_ak_000000000000.QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY",
    `${realPrefix}.QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY`,
    "garbage",
    "Bearer",
    "",
  ];
  for (const candidate of candidates) {
    const res = await fetch(`${baseUrl}/api/admin/v1/auth/me`, {
      headers: { authorization: `Bearer ${candidate}` },
    });
    assert.equal(res.status, 401, `rejected: ${JSON.stringify(candidate)}`);
  }

  // An expiry already in the past is rejected even though the key is neither unknown nor revoked.
  const expiredPrincipalId = await mintPrincipal(baseUrl, cookie, "Expired runner");
  const expired = await issuedKey(baseUrl, cookie, {
    principalId: expiredPrincipalId,
    label: "expired-key",
    policyIds: [editorPolicyId],
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const expiredRes = await fetch(`${baseUrl}/api/admin/v1/auth/me`, {
    headers: { authorization: `Bearer ${expired.rawKey}` },
  });
  assert.equal(expiredRes.status, 401);
});

test("an api_key-authenticated caller cannot mint, issue, or revoke — even holding apikey.manage", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Escalation probe");
  // The admin built-in policy carries `apikey.manage` (identity/seed.ts), so the key below holds
  // the exact permission these three routes gate on. Any refusal is therefore about the CREDENTIAL
  // TYPE, not about a missing grant — which is the whole point of this test.
  const adminPolicyId = await builtinPolicyId(baseUrl, cookie, "admin-builtin-policy");
  const probeKey = await issuedKey(baseUrl, cookie, {
    principalId,
    label: "escalation-probe",
    policyIds: [adminPolicyId],
  });
  const bearer = { authorization: `Bearer ${probeKey.rawKey}` };

  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer });
  const meBody = (await me.json()) as { effectivePermissions: string[] };
  assert.ok(meBody.effectivePermissions.includes("apikey.manage"), "the key really does hold apikey.manage");

  const attempts = [
    { url: `${baseUrl}/api/admin/v1/api-keys/principals`, body: { displayName: "Successor" } },
    { url: `${baseUrl}/api/admin/v1/api-keys`, body: { principalId, label: "successor", policyIds: [adminPolicyId] } },
    { url: `${baseUrl}/api/admin/v1/api-keys/${probeKey.id}/revoke`, body: {} },
  ];
  for (const attempt of attempts) {
    const res = await fetch(attempt.url, {
      method: "POST",
      headers: { ...bearer, "content-type": "application/json" },
      body: JSON.stringify(attempt.body),
    });
    assert.equal(res.status, 403, `refused: ${attempt.url}`);
    const refusal = (await res.json()) as { code: string; details: { reason: string } };
    assert.equal(refusal.code, "FORBIDDEN");
    assert.equal(refusal.details.reason, "credential_kind_not_permitted");
  }

  // And the key it tried to revoke is still live — the 403 was a refusal, not a partial apply.
  assert.equal((await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: bearer })).status, 200);
});

test("all three routes are 401 without a credential and 403 for an authenticated caller lacking apikey.manage", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const bareCookie = await loginBarePrincipal(deps, baseUrl);
  const routes = [
    "/api/admin/v1/api-keys/principals",
    "/api/admin/v1/api-keys",
    "/api/admin/v1/api-keys/some-id/revoke",
  ];

  for (const route of routes) {
    const anonymous = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(anonymous.status, 401, `401 without a credential: ${route}`);

    const ungranted = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: bareCookie },
      body: "{}",
    });
    assert.equal(ungranted.status, 403, `403 without apikey.manage: ${route}`);
    assert.equal(((await ungranted.json()) as { code: string }).code, "FORBIDDEN");
  }
});

test("APIKEY_ISSUE refuses a wildcard source policy, a non-api_key target, and a non-grantless target", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");
  const ownerPolicyId = await builtinPolicyId(baseUrl, cookie, "owner-builtin-policy");

  // AC-26: a snapshot may never carry `*`, even when the issuer holds it.
  const wildcard = await issueKey(baseUrl, cookie, {
    principalId,
    label: "wildcard",
    policyIds: [ownerPolicyId],
  });
  assert.equal(wildcard.res.status, 400);
  assert.equal(wildcard.body.code, "VALIDATION_ERROR");
  assert.equal(wildcard.body.error, `policy '${ownerPolicyId}' carries the owner wildcard '*'; an API-key snapshot may never carry it`);
  assert.deepEqual(await deps.apiKeyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId }), []);

  // AC-23: binding to a human principal would let the key inherit that principal's grants.
  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } });
  const ownerPrincipalId = ((await me.json()) as { user: { id: string } }).user.id;
  const humanTarget = await issueKey(baseUrl, cookie, {
    principalId: ownerPrincipalId,
    label: "human-target",
    policyIds: [editorPolicyId],
  });
  assert.equal(humanTarget.res.status, 400);
  assert.equal(humanTarget.body.code, "VALIDATION_ERROR");
  assert.equal(humanTarget.body.error, "ISSUE_API_KEY target must be a machine (kind='api_key') principal, got kind='user'");
  assert.deepEqual(await deps.apiKeyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId: ownerPrincipalId }), []);
  assert.deepEqual(await deps.apiKeyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId }), []);

  // 404, not 400, for a target that simply does not exist.
  const missing = await issueKey(baseUrl, cookie, {
    principalId: "no-such-principal",
    label: "missing",
    policyIds: [editorPolicyId],
  });
  assert.equal(missing.res.status, 404);

  // AC-25: the first issuance makes the principal non-grantless, so a second is refused.
  const first = await issueKey(baseUrl, cookie, { principalId, label: "first", policyIds: [editorPolicyId] });
  assert.equal(first.res.status, 201);
  const beforeSecond = await deps.apiKeyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId });
  assert.equal(beforeSecond.length, 1);
  const second = await issueKey(baseUrl, cookie, { principalId, label: "second", policyIds: [editorPolicyId] });
  assert.equal(second.res.status, 400);
  assert.equal(second.body.code, "VALIDATION_ERROR");
  assert.equal(second.body.error, `principal '${principalId}' already carries grants; ISSUE_API_KEY requires a grantless principal so the key's authority equals exactly the policies attached here`);
  assert.deepEqual(await deps.apiKeyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId }), beforeSecond);
});

test("INV-07: an issuer cannot snapshot a permission it does not hold unconstrained", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie: ownerCookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, ownerCookie, "Clamped runner");
  const editorPolicyId = await builtinPolicyId(baseUrl, ownerCookie, "editor-builtin-policy");

  // An issuer holding apikey.manage but NOT content.* — it may issue keys, but may not delegate
  // authority it does not itself hold (INV-07).
  await deps.identityReady;
  const issuerPrincipalId = "clamped-issuer-principal";
  await deps.principalRepo.save({
    id: issuerPrincipalId,
    workspaceId: WORKSPACE,
    kind: "user",
    displayName: "Clamped issuer",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: issuerPrincipalId,
    workspaceId: WORKSPACE,
    username: "clamped-issuer",
    passwordHash: await deps.passwordHasher.hash({ password: "clamped-p4ssw0rd!" }),
  });
  const narrowPolicyId = "clamped-issuer-policy";
  await deps.policyRepo.save({
    version: 1,
    id: narrowPolicyId,
    workspaceId: WORKSPACE,
    name: "clamped-issuer-policy",
    isBuiltin: false,
    isFrozen: false,
  });
  await deps.policyPermissionRepo.save({
    id: "clamped-issuer-permission",
    workspaceId: WORKSPACE,
    policyId: narrowPolicyId,
    permission: "apikey.manage",
    resourceType: null,
    constraintJson: null,
  });
  await deps.principalPolicyRepo.save({
    id: "clamped-issuer-attachment",
    workspaceId: WORKSPACE,
    principalId: issuerPrincipalId,
    policyId: narrowPolicyId,
  });

  const { cookie } = await loginAs(baseUrl, "clamped-issuer", "clamped-p4ssw0rd!");
  const { res, body } = await issueKey(baseUrl, cookie, {
    principalId,
    label: "over-privileged",
    policyIds: [editorPolicyId],
  });
  assert.equal(res.status, 403);
  assert.equal(body.code, "GRANT_EXCEEDS_ISSUER");

  // No partial write: the refused issuance left the target grantless.
  const grants = await deps.principalPolicyRepo.listByPrincipalId({ workspaceId: WORKSPACE, principalId });
  assert.equal(grants.length, 0);
});

/** Set the serving setting for one test, restoring the inherited value afterwards. */
function setAdminMcpSetting(t: TestContext, value: string | undefined): void {
  const previous = process.env.ADMIN_MCP_HTTP;
  const apply = (next: string | undefined) => {
    if (next === undefined) delete process.env.ADMIN_MCP_HTTP;
    else process.env.ADMIN_MCP_HTTP = next;
  };
  apply(value);
  t.after(() => apply(previous));
}

async function connectWorkspaceMcp({ endpoint, key }: { endpoint: URL; key: string }): Promise<Client> {
  const client = new Client({ name: "workspace-client", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  }));
  return client;
}

test("admin MCP scopes tools to a workspace grant and rechecks an API key on each request", async (t) => {
  // No setting at all: the endpoint is served by default.
  setAdminMcpSetting(t, undefined);

  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps, { activateAssistantFederation: true });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const endpoint = new URL("/api/admin/v1/mcp", baseUrl);
  const cookie = await loginAsOwner(baseUrl);
  const unauthorized = await fetch(endpoint, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{" });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("www-authenticate"), "Bearer");

  const workspaceId = deps.workspaceId;
  const policyId = "workspace-catalog-reader";
  await deps.policyRepo.save({ version: 1, id: policyId, workspaceId, name: policyId, isBuiltin: false, isFrozen: false });
  await deps.policyPermissionRepo.save({
    id: "workspace-catalog-grant", workspaceId, policyId, permission: "workspace.manage", resourceType: null, constraintJson: null,
  });
  const principalId = await mintPrincipal(baseUrl, cookie, "Workspace client");
  const key = await issuedKey(baseUrl, cookie, { principalId, label: "workspace-client", policyIds: [policyId] });
  const foreign = await fetch(endpoint, { method: "POST", headers: {
    origin: "https://other.example", authorization: `Bearer ${key.rawKey}`,
  } });
  assert.equal(foreign.status, 403);

  const client = await connectWorkspaceMcp({ endpoint, key: key.rawKey });
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ["content_read.workspace"]);
  assert.ok(tools.every(({ annotations }) => annotations?.readOnlyHint === true), "every published tool is marked read-only");
  const read = await client.callTool({ name: "content_read.workspace", arguments: { workspaceId } });
  assert.equal(read.isError ?? false, false);
  assert.match(JSON.stringify(read.content), /workspace-local/);
  const denied = await client.callTool({ name: "workspace_update", arguments: { name: "New name" } });
  assert.equal(denied.isError, true);
  const crossWorkspace = await client.callTool({ name: "content_read.workspace", arguments: { workspaceId: "other-workspace" } });
  assert.equal(crossWorkspace.isError, true);

  const ungrantedId = await mintPrincipal(baseUrl, cookie, "Unrelated client");
  const unrelatedPolicy = await builtinPolicyId(baseUrl, cookie, "editor-builtin-policy");
  const unrelatedKey = await issuedKey(baseUrl, cookie, {
    principalId: ungrantedId, label: "unrelated-client", policyIds: [unrelatedPolicy],
  });
  const unrelated = await connectWorkspaceMcp({ endpoint, key: unrelatedKey.rawKey });
  t.after(() => unrelated.close());
  assert.deepEqual((await unrelated.listTools()).tools, []);
  assert.equal((await unrelated.callTool({ name: "content_read.workspace", arguments: {} })).isError, true);

  const revoked = await fetch(`${baseUrl}/api/admin/v1/api-keys/${key.id}/revoke`, { method: "POST", headers: {
    cookie, "content-type": "application/json",
  }, body: "{}" });
  assert.equal(revoked.status, 204);
  await assert.rejects(client.listTools(), (error: unknown) => error instanceof StreamableHTTPError && error.code === 401);
});

test("admin MCP does not refuse repeated requests, and the serving setting turns it off", async (t) => {
  setAdminMcpSetting(t, undefined);
  const served = await bootServer(createRouteDeps(), { activateAssistantFederation: true });
  t.after(() => new Promise<void>((resolve) => served.server.close(() => resolve())));
  const statuses = new Set<number>();
  for (let attempt = 0; attempt < 70; attempt += 1) {
    const response = await fetch(`${served.baseUrl}/api/admin/v1/mcp`, { method: "POST" });
    statuses.add(response.status);
    await response.arrayBuffer();
  }
  assert.deepEqual([...statuses], [401]);

  setAdminMcpSetting(t, "off");
  const disabled = await bootServer(createRouteDeps(), { activateAssistantFederation: true });
  t.after(() => new Promise<void>((resolve) => disabled.server.close(() => resolve())));
  // A signed-in caller gets past the session guard, so only an unmounted route answers 404.
  const cookie = await loginAsOwner(disabled.baseUrl);
  const response = await fetch(`${disabled.baseUrl}/api/admin/v1/mcp`, { method: "POST", headers: { cookie } });
  assert.equal(response.status, 404);
});


test("an authenticated external API-key client can neither discover nor call access approval tools", async t => {
  setAdminMcpSetting(t, undefined);
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps, { activateAssistantFederation: true });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const principalId = await mintPrincipal(baseUrl, cookie, "Automation client");
  const policy = await builtinPolicyId(baseUrl, cookie, "admin-builtin-policy");
  const key = await issuedKey(baseUrl, cookie, { principalId, label: "Automation client", policyIds: [policy] });
  const client = await connectWorkspaceMcp({ endpoint: new URL("/api/admin/v1/mcp", baseUrl), key: key.rawKey });
  t.after(() => client.close());
  const roster = (await client.listTools()).tools.map(tool => tool.name);
  const attempts = [
    ["identity_api_key_list", {}],
    ["identity_api_key_revoke", { keyId: key.id }],
    ["identity_api_key_create_principal", { displayName: "Unapproved account" }],
    ["identity_policy_add_permission", { policyId: policy, permission: "content.read" }],
  ] as const;
  for (const [name, parameters] of attempts) {
    assert.ok(!roster.includes(name), `${name} is hidden from authenticated external clients`);
    const result = await client.callTool({ name, arguments: parameters });
    assert.equal(result.isError, true, `${name} cannot execute by direct call`);
  }
  const row = await storedKey(deps, key.id);
  assert.equal(row.revokedAt, undefined, "the key remains valid after the refused revocation");
});
