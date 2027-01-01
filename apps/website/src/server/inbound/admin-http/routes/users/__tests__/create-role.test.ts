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
import { registerAdminRoleCreateRoute } from "#src/server/runtime/composition/modules/users-access";
import type { UsersRouteDeps } from "../deps.js";

const WORKSPACE_ID = "workspace-local";
const ROUTE_PATH = `/api/admin/v1/workspaces/:workspaceId/roles`;
const URL_BASE = `/api/admin/v1/workspaces/${WORKSPACE_ID}/roles`;

const buildApp = userRouteFactory(registerAdminRoleCreateRoute);

test("CREATE_ROLE route: 404 when workspaceId does not match", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/wrong-ws/roles`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "my-role" }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "workspace was not found");
});

test("CREATE_ROLE route: direct invoke fallback for nullish params.workspaceId", async () => {
  const { app } = await buildApp();
  const handler = extractRouteHandler(app, "post", ROUTE_PATH);
  const { res, capture } = createCapturingResponse();
  await handler({ params: {}, body: {} }, res);
  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("CREATE_ROLE route: 201 on success", async (t) => {
  const { app, deps } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "editor-role" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { role: { name: string; isBuiltin: boolean } };
  assert.equal(body.role.name, "editor-role");
  assert.equal(body.role.isBuiltin, false);
  const stored = await deps.roleRepo.findByName({ workspaceId: WORKSPACE_ID, name: "editor-role" });
  assert.ok(stored);
  assert.equal(stored.name, "editor-role");
  assert.equal(stored.isBuiltin, false);
});

test("CREATE_ROLE route: 400 VALIDATION_ERROR when name is invalid or empty", async (t) => {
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

test("CREATE_ROLE route: omitted or null names are refused without creating a role", async (t) => {
  const { app, deps } = await buildApp();
  const before = await deps.roleRepo.list({ workspaceId: WORKSPACE_ID });
  const baseUrl = await startTestServer(app, t);

  for (const payload of [{}, { name: null }]) {
    const res = await fetch(`${baseUrl}${URL_BASE}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { code: "VALIDATION_ERROR", error: "role name is required" });
    assert.deepEqual(await deps.roleRepo.list({ workspaceId: WORKSPACE_ID }), before);
  }
});

test("CREATE_ROLE route: 403 FORBIDDEN when caller lacks permission", async (t) => {
  const { app } = await buildApp({}, "unauthorized-user");
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "forbidden-role" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string; details: { permission: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "role.manage");
});

test("CREATE_ROLE route: 500 internal error when unexpected error is thrown", async (t) => {
  const throwingRepo = {
    save: async () => {
      throw new Error("unexpected db failure");
    },
    findById: async () => null,
    list: async () => [],
    delete: async () => {},
  };
  const { app } = await buildApp({ roleRepo: throwingRepo as unknown as UsersRouteDeps["roleRepo"] });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "will-fail-role" }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  assertAdminResponse({ actual: body, expected: { error: "internal error" } }, { failure: {"message":"The role operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"role operation"} });
});
