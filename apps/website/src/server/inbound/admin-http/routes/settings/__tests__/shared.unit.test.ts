import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { ensureSettingDefinitions, InMemorySettingsRepo } from "@jini-ai/core/settings";
import { ensureMailProviderSettings } from "@jini-ai/cms/settings/site/mail-provider";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { respondToSettingsError } from "@jini-ai/http-kit/settings";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminSettingsSetRoute } from "#src/server/runtime/composition/modules/settings";

import { ensureExecutionSettingDefinitions } from "#src/assistant/execution-mode-settings";
import { BUILTIN_BYOK_HARNESS, BYOK_HARNESS_KEY, EXECUTION_NAMESPACE, LOCAL_BYOK_HARNESS, LOCAL_BYOK_UNAVAILABLE } from "#src/contracts/headless/index";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { createSettingsPrincipalLookup } from "#src/features/settings/index";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import type { SettingsRouteDeps } from "../deps.js";
import {
  CROSS_PRINCIPAL_SETTINGS_READ_PERMISSION,
  createTovuSettingsService,
  resolveUserLayerReadTarget,
  toWriteServiceDeps,
} from "../shared.js";

/**
 * @file Direct tests for the settings routes' shared helpers. The route suites
 * (`settings-workspace-scoping.test.ts`, `settings-read-scoping.test.ts`, `settings-auth.test.ts`)
 * reach the mismatch rejection and the mapped error codes, but never the unmapped-error fallback staying a fixed 500 instead of echoing an internal message.
 */

const deps = { workspaceId: "workspace-local" };

test("toWriteServiceDeps: binds host ports, a live millisecond clock and workspace-scoped principal lookup", async () => {
  const clock = createFakeClock({ startIso: "2000-01-01T00:00:00.000Z" });
  const repo = new InMemoryPrincipalRepo({}, { initialRows: [{
    id: "target", workspaceId: "workspace-local", kind: "user", displayName: "Target",
    status: "active", createdAt: "2000-01-01T00:00:00.000Z",
  }] });
  const authorizationCalls: unknown[] = [];
  const routeDeps: SettingsRouteDeps = {
    ...deps, clock, settingsReady: Promise.resolve(), settingsRepo: new InMemorySettingsRepo(),
    idGen: { newId: () => "host-setting-id" },
    principalRepo: Object.assign(repo, createSettingsPrincipalLookup({ repo })),
    authorize: async input => { authorizationCalls.push(input); return { allowed: false, reason: "revoked" }; },
  };
  const adapted = toWriteServiceDeps(routeDeps, {});
  assert.equal(adapted.repo, routeDeps.settingsRepo);
  assert.equal(adapted.ids, routeDeps.idGen);
  assert.equal(adapted.ids.newId(), "host-setting-id");
  assert.equal(adapted.authorize, routeDeps.authorize);
  const request = { principalId: "caller", workspaceId: "workspace-local", permission: "settings.user.write", entityType: "setting-value" };
  assert.deepEqual(await adapted.authorize(request), { allowed: false, reason: "revoked" });
  assert.deepEqual(authorizationCalls, [request]);
  assert.equal(adapted.clock.nowMs(), 946684800000);
  clock.advanceMs(1750);
  assert.equal(adapted.clock.nowMs(), 946684801750);
  assert.deepEqual(await adapted.principals.findActiveById({ workspaceId: "workspace-local", id: "target" }), { id: "target" });
  assert.equal(await adapted.principals.findActiveById({ workspaceId: "workspace-other", id: "target" }), null);
});

test("resolveUserLayerReadTarget: reading your own layer (or none) never asks authorize", async () => {
  let calls = 0;
  const authorize = async () => {
    calls += 1;
    return { allowed: false as const, reason: "should not be asked" };
  };
  assert.deepEqual(await resolveUserLayerReadTarget({ deps: { ...deps, authorize }, input: { requestedPrincipalId: undefined, callerPrincipalId: "me" } }), {
    allowed: true,
    principalId: undefined,
  });
  assert.deepEqual(await resolveUserLayerReadTarget({ deps: { ...deps, authorize }, input: { requestedPrincipalId: "me", callerPrincipalId: "me" } }), {
    allowed: true,
    principalId: "me",
  });
  assert.equal(calls, 0);
});

test("resolveUserLayerReadTarget: another principal's layer requires settings.user.read and relays the denial reason", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const authorizeWith = (allowed: boolean) => async (params: Record<string, unknown>) => {
    seen.push(params);
    return allowed ? { allowed: true as const, reason: "matched" } : { allowed: false as const, reason: "no_grant" };
  };
  assert.deepEqual(
    await resolveUserLayerReadTarget({ deps: { ...deps, authorize: authorizeWith(false) }, input: { requestedPrincipalId: "them", callerPrincipalId: "me" } }),
    { allowed: false, reason: "no_grant" }
  );
  assert.deepEqual(
    await resolveUserLayerReadTarget({ deps: { ...deps, authorize: authorizeWith(true) }, input: { requestedPrincipalId: "them", callerPrincipalId: "me" } }),
    { allowed: true, principalId: "them" }
  );
  assert.equal(CROSS_PRINCIPAL_SETTINGS_READ_PERMISSION, "settings.user.read");
  assert.deepEqual(seen[0], { principalId: "me", permission: "settings.user.read", workspaceId: "workspace-local", entityType: "setting-value" });
});

class FirstError extends Error {}
class SecondError extends Error {}

// Jini 0.7.43: a mapping answers with its own fixed `message`, or a fixed refusal sentence when it names
// none; the error's own text never reaches the caller.
test("respondToSettingsError: the first matching mapping wins and answers with its fixed message, never the error's", () => {
  const { res, capture } = createCapturingResponse();
  const mappings = [
    { matches: (e: unknown) => e instanceof FirstError, status: 404, code: "FIRST", message: "The first thing is missing." },
    { matches: (e: unknown) => e instanceof SecondError, status: 409, code: "SECOND", message: "The second thing is gone." },
    { matches: () => true, status: 400, code: "CATCH_ALL" },
  ];
  respondToSettingsError({ response: res, error: new SecondError("definition 'x' is gone"), mappings });
  assert.equal(capture.statusCode, 409);
  assert.deepEqual(capture.jsonBody, { error: "The second thing is gone.", code: "SECOND" });
  const fallback = createCapturingResponse();
  respondToSettingsError({ response: fallback.res, error: new Error("unsupported setting operation"), mappings });
  assert.equal(fallback.capture.statusCode, 400);
  assert.deepEqual(fallback.capture.jsonBody, { error: "The settings request was refused. Check the requested setting and try again.", code: "CATCH_ALL" });
});

test("the settings mount answers an unmapped error with a fixed 500 that never echoes its message", async () => {
  const repo = new InMemoryPrincipalRepo({}, {});
  const routeDeps: SettingsRouteDeps = {
    ...deps,
    settingsReady: Promise.reject(new Error("connection to db at postgres://secret@host failed")),
    settingsRepo: new InMemorySettingsRepo(),
    clock: createFakeClock({ startIso: "2000-01-01T00:00:00.000Z" }),
    idGen: { newId: () => "host-setting-id" },
    principalRepo: Object.assign(repo, createSettingsPrincipalLookup({ repo })),
    authorize: async () => ({ allowed: false, reason: "no_grant" }),
  };
  const app = express();
  registerAdminSettingsSetRoute({ app, deps: routeDeps, errors: createRouteIncidentReporter().errors });
  const handler = extractRouteHandler(app, "put", "/api/admin/v1/workspaces/:workspaceId/settings/value");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "caller" };
  await handler({ params: { workspaceId: routeDeps.workspaceId }, body: {}, query: {} }, res);
  assert.equal(capture.statusCode, 500);
  assertAdminResponse({ actual: capture.jsonBody, expected: { error: "The settings request could not finish.", code: "INTERNAL_ERROR" } }, { failure: {"message":"The settings request could not finish.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"setting operation"} });
});

const ownerId = "settings-owner";

function settingsFixture(_required = {}, _optional = {}) {
  let next = 0;
  const settingsRepo = new InMemorySettingsRepo();
  const clock = createFakeClock({ startIso: "2000-01-01T00:00:00.000Z" });
  const idGen = { newId: () => `setting-${++next}` };
  const repo = new InMemoryPrincipalRepo({}, { initialRows: [{
    id: ownerId, workspaceId: deps.workspaceId, kind: "user", displayName: "Settings owner",
    status: "active", createdAt: clock.nowIso(),
  }] });
  const principals = createSettingsPrincipalLookup({ repo });
  const routeDeps: SettingsRouteDeps = {
    ...deps, settingsRepo, clock, idGen, principalRepo: Object.assign(repo, principals),
    settingsReady: Promise.resolve(), authorize: async () => ({ allowed: true, reason: "owner" }),
  };
  return {
    settingsRepo, clock, service: createTovuSettingsService({ deps: routeDeps }),
    definitions: { settingsRepo, clock, ids: idGen, principals, ensureSettingDefinitions },
  };
}

function useHostedRuntime({ t, hosted }: { t: test.TestContext; hosted: boolean }, _optional = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, TOVU_HOSTED: hosted ? "1" : "0", TOVU_RUNTIME_MODE: "development", TOVU_PUBLIC_URL: "http://localhost" };
  delete env.FLY_APP_NAME;
  delete env.FLY_MACHINE_ID;
  delete env.FLY_ALLOC_ID;
  t.mock.property(process, "env", env);
}

const readInput = { workspaceId: deps.workspaceId, principalId: ownerId };
const writeInput = { workspaceId: deps.workspaceId, callerPrincipalId: ownerId };

for (const hosted of [false, true]) {
  test(`a ${hosted ? "hosted" : "local"} effective read preserves personal harness and workspace model values`, async t => {
    useHostedRuntime({ t, hosted });
    const { service, definitions } = settingsFixture();
    await ensureExecutionSettingDefinitions(definitions, { systemPrincipalId: ownerId });
    await service.set({ ...writeInput, namespace: EXECUTION_NAMESPACE, key: BYOK_HARNESS_KEY, scope: "user", value: LOCAL_BYOK_HARNESS });
    await service.set({ ...writeInput, namespace: EXECUTION_NAMESPACE, key: "byok.model", scope: "workspace", value: "saved-model" });

    const rows = await service.effective({ ...readInput, namespace: EXECUTION_NAMESPACE });
    const harness = rows.find(row => row.key === BYOK_HARNESS_KEY);
    assert.deepEqual(harness, {
      key: BYOK_HARNESS_KEY, value: LOCAL_BYOK_HARNESS, sourceLayer: "user", defVersion: 1,
      ...(hosted ? { unavailableReason: LOCAL_BYOK_UNAVAILABLE } : {}),
    });
    assert.deepEqual(rows.find(row => row.key === "byok.model"), {
      key: "byok.model", value: "saved-model", sourceLayer: "workspace", defVersion: 1,
    });
  });
}

test("a local effective read falls back to built-in when an older workspace harness choice is stored", async t => {
  useHostedRuntime({ t, hosted: false });
  const { service, settingsRepo, clock, definitions } = settingsFixture();
  await ensureExecutionSettingDefinitions(definitions, { systemPrincipalId: ownerId });
  const definition = await settingsRepo.findActiveDefinition({ namespace: EXECUTION_NAMESPACE, key: BYOK_HARNESS_KEY, workspaceId: null });
  assert.ok(definition, "the harness definition is registered");

  // The API now accepts only personal harness writes, so seed the old workspace row directly.
  await settingsRepo.saveWorkspaceValue({
    settingId: definition.settingId, scope: "workspace", workspaceId: deps.workspaceId, principalId: null,
    valueJson: LOCAL_BYOK_HARNESS, state: "set", defVersion: definition.version, seq: 1,
    updatedBy: ownerId, updatedAt: clock.nowIso(), originPluginId: null,
  });

  const rows = await service.effective({ ...readInput, namespace: EXECUTION_NAMESPACE });
  assert.deepEqual(rows.find(row => row.key === BYOK_HARNESS_KEY), {
    key: BYOK_HARNESS_KEY, value: BUILTIN_BYOK_HARNESS, sourceLayer: "default", defVersion: definition.version,
  });
});

test("a hosted effective read leaves a matching key in another namespace alone", async t => {
  useHostedRuntime({ t, hosted: true });
  const { service, definitions } = settingsFixture();
  const namespace = "site.preview";
  await ensureSettingDefinitions(definitions, {
    namespace, ownerKind: "site", workspaceId: deps.workspaceId, systemPrincipalId: ownerId,
    definitions: [{ key: BYOK_HARNESS_KEY, schema: { type: "string" }, defaultValue: "preview-harness" }],
  });

  assert.deepEqual(await service.effective({ ...readInput, namespace }), [
    { key: BYOK_HARNESS_KEY, value: "preview-harness", sourceLayer: "default", defVersion: 1 },
  ]);
});

test("a mail settings write persists and reads back without a mail provider control", async () => {
  const { service, definitions } = settingsFixture();
  await ensureMailProviderSettings({ deps: definitions, systemPrincipalId: ownerId });
  const value = { transactional: "smtp", bulk: null };
  const result = await service.set({ ...writeInput, namespace: "core.mail", key: "provider", scope: "workspace", value });
  assert.deepEqual(result.value, value);

  const rows = await service.effective({ ...readInput, namespace: "core.mail" });
  assert.deepEqual(rows.find(row => row.key === "provider"), {
    key: "provider", value, sourceLayer: "workspace", defVersion: 1,
  });
});
