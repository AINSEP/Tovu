import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import express from "express";

import type { RouteDeps } from "../../routes/types.js";
import { dispatchJsonRequest } from "../helpers/in-process-http.js";

// Wire replacement for the deleted `sendRecoveryError` unit test (the ceremony error mapping moved into
// the Jini restore spec): `RecoveryErrorPayload.message` is optional by contract, but every producer
// reachable through the real bindings sets one, so the orchestrator is stubbed to hand the mounted
// route a contract-valid, message-less payload — its code becomes the error text.
mock.module("@jini-ai/db/recovery/recovery-orchestrator", {
  namedExports: {
    planRestore: async () => ({ ok: false, error: { code: "PLAN_STALE" } }),
    confirmRestore: async ({ input }: Parameters<typeof import("@jini-ai/db/recovery/recovery-orchestrator").confirmRestore>[0]) => {
      assert.equal(input.principalKind, "user");
      assert.equal(input.planId, "fallback-plan");
      assert.equal(input.planHash, "fallback-hash");
      assert.equal(input.disclosureAcknowledged, true);
      return { ok: false, error: { code: "TOKEN_EXPIRED" } };
    },
    executeRestore: async ({ input }: Parameters<typeof import("@jini-ai/db/recovery/recovery-orchestrator").executeRestore>[0]) => {
      assert.equal(input.principalKind, "user");
      assert.equal(input.siteId, "workspace-local");
      assert.equal(input.confirmationToken, "fallback-token");
      return { ok: false, error: { code: "TOKEN_ALREADY_REDEEMED" } };
    },
  },
});
const { registerAdminRecoveryRestoreRoutes } = await import("../../runtime/composition/modules/recovery-restore.js");
// Import after mock.module so composition cannot cache the real orchestrator before replacement.
const { createRouteDeps } = await import("../../runtime/composition/app.js");

test("recovery restore: a contract-valid error payload with no message falls back to its code as the error text", async () => {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminRecoveryRestoreRoutes({ errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }) } as unknown as RouteDeps });
  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/recovery/restore/plan", { restorePointId: "rp-1" });
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "PLAN_STALE", code: "PLAN_STALE" });
});

async function buildSeededRestoreApp(
  { createDeps }: { createDeps: typeof createRouteDeps }, _optional: Record<string, never> = {},
): Promise<express.Express> {
  const deps = createDeps();
  await deps.identityReady;
  const owner = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(owner, "the execute pre-check needs the real seeded instance owner");
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: owner.principalId }; next(); });
  registerAdminRecoveryRestoreRoutes({ errors: createRouteIncidentReporter().errors, app, deps });
  return app;
}

test("recovery restore: confirm preserves a message-less TOKEN_EXPIRED error as its 409 body", async () => {
  const app = await buildSeededRestoreApp({ createDeps: createRouteDeps });

  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/recovery/restore/confirm", {
    planId: "fallback-plan", planHash: "fallback-hash", disclosureAcknowledged: true,
  });

  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "TOKEN_EXPIRED", code: "TOKEN_EXPIRED" });
});

test("recovery restore: execute preserves a message-less TOKEN_ALREADY_REDEEMED error after owner authorization", async () => {
  const app = await buildSeededRestoreApp({ createDeps: createRouteDeps });

  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/recovery/restore/execute", {
    confirmationToken: "fallback-token", restorePointId: "fallback-restore-point",
  });

  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "TOKEN_ALREADY_REDEEMED", code: "TOKEN_ALREADY_REDEEMED" });
});
