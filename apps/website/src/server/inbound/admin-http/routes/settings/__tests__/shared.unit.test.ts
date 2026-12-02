import assert from "node:assert/strict";
import test from "node:test";

import {
  CROSS_PRINCIPAL_SETTINGS_READ_PERMISSION,
  resolveUserLayerReadTarget,
} from "../shared.js";

/**
 * @file Direct tests for the settings routes' shared helpers. The route suites
 * (`settings-workspace-scoping.test.ts`, `settings-read-scoping.test.ts`, `settings-auth.test.ts`)
 * reach the mismatch rejection and the mapped error codes, but never the unmapped-error fallback staying a fixed 500 instead of echoing an internal message.
 */

const deps = { workspaceId: "workspace-local" };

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
