import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { userRouteFactory } from "./user-route-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  createCapturingResponse,
  extractRouteHandler,
  startTestServer,
} from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminPolicyCreateRoute } from "#src/server/runtime/composition/modules/users-access";
import type { UsersRouteDeps } from "../deps.js";

const WORKSPACE_ID = "workspace-local";
const ROUTE_PATH = `/api/admin/v1/workspaces/:workspaceId/policies`;
const URL_BASE = `/api/admin/v1/workspaces/${WORKSPACE_ID}/policies`;

const buildApp = userRouteFactory(registerAdminPolicyCreateRoute);

test("CREATE_POLICY route: 404 when workspaceId does not match", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/wrong-ws/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "my-policy" }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "workspace was not found");
});

test("CREATE_POLICY route: direct invoke fallback for nullish params.workspaceId", async () => {
  const { app } = await buildApp();
  const handler = extractRouteHandler(app, "post", ROUTE_PATH);
  const { res, capture } = createCapturingResponse();
  await handler({ params: {}, body: {} }, res);
  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("CREATE_POLICY route: 201 on success without description", async (t) => {
  const { app, deps } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "test-policy-1" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { policy: { name: string; description?: string } };
  assert.equal(body.policy.name, "test-policy-1");
  assert.equal(body.policy.description, undefined);
  const stored = await deps.policyRepo.findByName({ workspaceId: WORKSPACE_ID, name: "test-policy-1" });
  assert.ok(stored);
  assert.equal(stored.name, "test-policy-1");
  assert.equal(stored.description, undefined);
  assert.equal(stored.isBuiltin, false);
  assert.equal(stored.isFrozen, false);
});

test("CREATE_POLICY route: 201 on success with description", async (t) => {
  const { app, deps } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "test-policy-2", description: "custom description" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { policy: { name: string; description?: string } };
  assert.equal(body.policy.name, "test-policy-2");
  assert.equal(body.policy.description, "custom description");
  const stored = await deps.policyRepo.findByName({ workspaceId: WORKSPACE_ID, name: "test-policy-2" });
  assert.ok(stored);
  assert.equal(stored.name, "test-policy-2");
  assert.equal(stored.description, "custom description");
  assert.equal(stored.isBuiltin, false);
  assert.equal(stored.isFrozen, false);
});

test("CREATE_POLICY route: 400 VALIDATION_ERROR when name is invalid", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "" }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string; error: string };
  assert.equal(body.code, "VALIDATION_ERROR");
});

test("CREATE_POLICY route: 403 FORBIDDEN when caller lacks permission", async (t) => {
  // Principal "unauthorized-user" has no grants
  const { app } = await buildApp({}, "unauthorized-user");
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "forbidden-policy" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string; details: { permission: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "role.manage");
});

test("CREATE_POLICY route: 500 internal error when unexpected error is thrown", async (t) => {
  const throwingRepo = {
    save: async () => {
      throw new Error("unexpected db failure");
    },
    findById: async () => null,
    list: async () => [],
    delete: async () => {},
  };
  const { app } = await buildApp({ policyRepo: throwingRepo as unknown as UsersRouteDeps["policyRepo"] });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "will-fail-policy" }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  assertAdminResponse({ actual: body, expected: { error: "internal error" } }, { failure: {"message":"The policy operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"policy operation"} });
});

test("CREATE_POLICY route: direct invoke with empty/null rawBody", async () => {
  const { app, ownerId } = await buildApp();
  const handler = extractRouteHandler(app, "post", ROUTE_PATH);
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: ownerId };
  // null body triggers (rawBody ?? {}) branch
  await handler({ params: { workspaceId: WORKSPACE_ID }, body: null }, res);
  // empty name triggers validation error (400)
  assert.equal(capture.statusCode, 400);
  assert.deepEqual(capture.jsonBody, { error: "policy name is required", code: "VALIDATION_ERROR" });
});
