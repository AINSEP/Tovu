import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { InMemorySettingsRepo } from "@jini-ai/core/settings";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { respondToSettingsError } from "@jini-ai/http-kit/settings";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminSettingsSetRoute } from "#src/server/runtime/composition/modules/settings";

import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { createSettingsPrincipalLookup } from "#src/features/settings/index";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import type { SettingsRouteDeps } from "../deps.js";
import {
  CROSS_PRINCIPAL_SETTINGS_READ_PERMISSION,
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
