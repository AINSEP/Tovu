import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { bootAuthenticated } from "../helpers/http-test-server.js";
import type { RouteDeps } from "../../routes/types.js";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";

/**
 * @file Observability admin page, Overview tab —
 * `GET /api/admin/v1/workspaces/:workspaceId/system/observability-status`. Mirrors
 * `module-status-route.test.ts`'s bare-principal-vs-owner pattern for proving both sides of the
 * permission gate, plus the workspace-id-mismatch 404 every sibling route in this directory tests.
 *
 * The enabled/disabled DECISION itself is provider-plugin selection
 * (`server/runtime/composition/provider-plugins.ts`, unit-tested with fakes) — this file proves the
 * route reports whether `RouteDeps.observability` is the noop (`app.ts`'s hermetic `createRouteDeps`
 * always uses it) or a configured provider's port, and never an endpoint or credential.
 */

async function loginAsBarePrincipal(deps: RouteDeps, baseUrl: string): Promise<string> {
  await deps.identityReady;
  const bareId = "bare-principal-observability-status";
  await deps.principalRepo.save({
    id: bareId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "No Grants",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: bareId,
    workspaceId: deps.workspaceId,
    username: "bare-observability-status",
    passwordHash: await deps.passwordHasher.hash({ password: "bare-pw" }),
  });

  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "bare-observability-status", password: "bare-pw" }),
  });
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie")?.split(";")[0] ?? "";
}

const SELF_TEST_RESULT = { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "pass", emailMasked: "pass" } as const;

test("observability-status: an unauthorized principal (no grants) gets 403", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...createRouteDeps() };
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t); // boots the server; cookie unused here
  const cookie = await loginAsBarePrincipal(deps, baseUrl);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, {
    headers: { cookie },
  });
  assert.equal(res.status, 403);
});

test("observability-status: the seeded owner (wildcard grant) gets 200, disabled by default", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...createRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, {
    headers: { cookie },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { enabled: false, serviceName: null });
});

test("observability-status: a mismatched workspaceId in the URL 404s", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...createRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-the-real-workspace/system/observability-status`, {
    headers: { cookie },
  });
  assert.equal(res.status, 404);
});

test("observability-status: a configured provider port reports enabled under the fixed service name, never its endpoint or credential", async (t) => {
  const noop = createNoopObservabilityPort({});
  // A non-noop port, as a configured provider plugin would supply; no vendor and no env involved.
  const deps = { ...createRouteDeps(), observability: { ...noop } };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { enabled: true, serviceName: "tovu" });
});

test("observability-status: an authorization failure answers a generic 500", async (t) => {
  const deps = { ...createRouteDeps(), authorize: async () => { throw new Error("policy store down"); } };
  t.mock.method(console, "error", () => {});
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, { headers: { cookie } });
  assert.equal(res.status, 500);
  assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The system information could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load system information" } });
});

test("observability self-test: owner invokes the fixed action once and submitted text is ignored", async (t) => {
  const calls: unknown[] = [];
  const deps = { ...createRouteDeps(), runSelfTest: async (...input: unknown[]) => { calls.push(input); return SELF_TEST_RESULT; } };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability/self-test`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ error: "do not send this" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), SELF_TEST_RESULT);
  assert.deepEqual(calls, [[]]);
});

test("observability self-test: unauthenticated, unprivileged and wrong-workspace callers cannot dispatch", async (t) => {
  let calls = 0;
  const deps = { ...createRouteDeps(), runSelfTest: async () => { calls++; return SELF_TEST_RESULT; } };
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  const endpoint = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability/self-test`;
  const anonymous = await fetch(endpoint, { method: "POST" });
  assert.equal(anonymous.status, 401);
  const cookie = await loginAsBarePrincipal(deps, baseUrl);
  const forbidden = await fetch(endpoint, { method: "POST", headers: { cookie } });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: "not authorized to run the observability self-test", code: "FORBIDDEN" });
  const missing = await fetch(`${baseUrl}/api/admin/v1/workspaces/missing/system/observability/self-test`, { method: "POST", headers: { cookie } });
  assert.equal(missing.status, 404);
  assert.equal(calls, 0);
});

test("observability status includes delivery evidence and test permission without destinations", async (t) => {
  const providers = [{ providerId: "trace", lastExport: { phase: "export" as const, outcome: "failed" as const,
    host: "collector.test", errorClass: "Error", statusCode: 401, at: "2026-10-26T01:00:00.000Z" }, lastShutdown: null }];
  const deps = { ...createRouteDeps(), telemetryStatus: () => providers, runSelfTest: async () => SELF_TEST_RESULT };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: false, serviceName: null, canRunSelfTest: true, providers });
});

test('observability-status follows the live lease even when the composed port is an inert wrapper', async t => {
  let configured = false;
  const deps = { ...createRouteDeps(), observability: { ...createNoopObservabilityPort({}) }, observabilityEnabled: () => configured };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const read = async () => (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/observability-status`, { headers: { cookie } })).json();
  assert.deepEqual(await read(), { enabled: false, serviceName: null });
  configured = true;
  assert.deepEqual(await read(), { enabled: true, serviceName: 'tovu' });
  configured = false;
  assert.deepEqual(await read(), { enabled: false, serviceName: null });
});
