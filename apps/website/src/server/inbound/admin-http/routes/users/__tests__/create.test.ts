import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { NextFunction, Request, Response } from "express";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import {
  createCapturingResponse,
  extractRouteHandler,
  startTestServer,
} from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminUserListRoute } from "#src/server/runtime/composition/modules/users";
import { registerAdminUserUpdateRoute } from "#src/server/runtime/composition/modules/users";
import { registerAdminUserEnableRoute } from "#src/server/runtime/composition/modules/users";
import { registerAdminUserDisableRoute } from "#src/server/runtime/composition/modules/users";
import { registerAdminUserCreateRoute } from "#src/server/runtime/composition/modules/users";
import { identityServiceDepsFrom, type UsersRouteDeps } from "../deps.js";
import { createUser } from "@jini-ai/user-management/server";

const WORKSPACE_ID = "workspace-local";
const ROUTE_PATH = `/api/admin/v1/workspaces/:workspaceId/users`;
const URL_BASE = `/api/admin/v1/workspaces/${WORKSPACE_ID}/users`;

async function buildApp(
  depsOverrides: Partial<UsersRouteDeps> = {},
  principalId?: string
): Promise<{ app: express.Express; deps: UsersRouteDeps; ownerId: string }> {
  const routeErrors = createRouteIncidentReporter().errors;
  const base = createRouteDeps();
  await base.identityReady;
  const ownerId = await base.ownerPrincipalId;
  const callerId = principalId ?? ownerId;

  const deps: UsersRouteDeps = {
    workspaceId: base.workspaceId,
    authorize: base.authorize,
    clock: base.clock,
    idGen: base.idGen,
    principalRepo: base.principalRepo,
    userRepo: base.userRepo,
    sessionRepo: base.sessionRepo,
    roleRepo: base.roleRepo,
    policyRepo: base.policyRepo,
    policyPermissionRepo: base.policyPermissionRepo,
    rolePolicyRepo: base.rolePolicyRepo,
    principalRoleRepo: base.principalRoleRepo,
    principalPolicyRepo: base.principalPolicyRepo,
    passwordHasher: base.passwordHasher,
    transactions: base.transactions,
    tokens: base.tokens,
    ownerPrincipalId: base.ownerPrincipalId,
    isInTrash: base.isInTrash,
    outbox: base.outbox,
    ...depsOverrides,
  };
  const app = express();
  app.use(express.json());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: callerId };
    next();
  });
  registerAdminUserCreateRoute({ errors: routeErrors, app, deps });
  return { app, deps, ownerId };
}

async function seedBarePrincipal(deps: UsersRouteDeps, id: string): Promise<void> {
  await deps.principalRepo.save({
    id,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: id,
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
}

test("CREATE_USER route: 404 when workspaceId does not match", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/wrong-ws/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "someone", password: "p4ssw0rd!" }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "workspace was not found");
});

test("CREATE_USER route: direct invoke fallback for nullish params.workspaceId", async () => {
  const { app } = await buildApp();
  const handler = extractRouteHandler(app, "post", ROUTE_PATH);
  const { res, capture } = createCapturingResponse();
  await handler({ params: {}, body: {} }, res);
  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("CREATE_USER route: direct invoke fallback for nullish body (`parseUserCreateBody`'s `rawBody ?? {}`)", async () => {
  const { app, ownerId } = await buildApp();
  const handler = extractRouteHandler(app, "post", ROUTE_PATH);
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: ownerId };
  // No `body` key at all -> `parseUserCreateBody(undefined)` -> username/password both fall back
  // to "" -> the domain layer's own presence check fires (a real HTTP request can never reach
  // this: express.json() always sets req.body to at least `{}`).
  await handler({ params: { workspaceId: WORKSPACE_ID } }, res);
  assert.equal(capture.statusCode, 400);
  assert.equal((capture.jsonBody as { code?: string }).code, "VALIDATION_ERROR");
});

test("CREATE_USER route: 201 on success, with email provided", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const { app, deps } = await buildApp();
  registerAdminUserListRoute({ errors: routeErrors, app, deps });
  registerAdminUserUpdateRoute({ errors: routeErrors, app, deps });
  registerAdminUserEnableRoute({ errors: routeErrors, app, deps });
  registerAdminUserDisableRoute({ errors: routeErrors, app, deps });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "newoperator", email: "newoperator@example.com", password: "op3r4tor-p4ss!" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    user: { username: string; email: string | undefined; status: string; roleIds: string[]; policyIds: string[] };
  };
  assert.equal(body.user.username, "newoperator");
  assert.equal(body.user.email, "newoperator@example.com");
  assert.equal(body.user.status, "active");
  // A freshly created user is born with NO roles/policies — it cannot inherit privileges the
  // creator lacks, since it inherits none at all (confirms no CREATE_USER escalation path).
  assert.deepEqual(body.user.roleIds, []);
  assert.deepEqual(body.user.policyIds, []);
  const stored = await deps.userRepo.findByUsername({ workspaceId: WORKSPACE_ID, username: "newoperator" });
  assert.ok(stored);
  assert.equal(await deps.passwordHasher.verify({ hash: stored.passwordHash, password: "op3r4tor-p4ss!" }), true);
  assert.equal(await deps.passwordHasher.verify({ hash: stored.passwordHash, password: "wrong-password" }), false);
  const principal = await deps.principalRepo.findById({ workspaceId: WORKSPACE_ID, id: stored.principalId });
  assert.ok(principal);
  const expected = {
    principalId: principal.id, workspaceId: WORKSPACE_ID, username: "newoperator",
    email: "newoperator@example.com", status: "active", createdAt: principal.createdAt,
    roleIds: [], policyIds: [],
    // Jini 0.7.43 returns the user's version, the basis a later edit sends back; a new user starts at 1.
    version: 1,
  };
  const assertPublicUser = (actual: unknown, expectedUser: unknown) => {
    assert.deepEqual(actual, expectedUser);
    assert.equal(Object.hasOwn(actual as object, "passwordHash"), false);
    assert.equal(Object.hasOwn(actual as object, "password"), false);
  };
  assertPublicUser(body.user, expected);
  const listed = await fetch(`${baseUrl}${URL_BASE}`);
  assert.equal(listed.status, 200);
  const users = await listed.json() as { users: Array<{ principalId: string }> };
  assertPublicUser(users.users.find((user) => user.principalId === principal.id), { ...expected, isOwner: false, isProtectedAccount: false, canRename: true });
  const updated = await fetch(`${baseUrl}${URL_BASE}/${principal.id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "updated@example.com" }),
  });
  assert.equal(updated.status, 200);
  // The edit bumps the user's version; disable/enable change only the principal's status, not the user row.
  const updatedExpected = { ...expected, email: "updated@example.com", version: 2 };
  assertPublicUser((await updated.json() as { user: unknown }).user, updatedExpected);
  for (const [action, status] of [["disable", "disabled"], ["enable", "active"]]) {
    const response: globalThis.Response = await fetch(`${baseUrl}${URL_BASE}/${principal.id}/${action}`, { method: "POST" });
    assert.equal(response.status, 200, action);
    assertPublicUser((await response.json() as { user: unknown }).user, { ...updatedExpected, status });
  }

});

test("CREATE_USER route: 400 VALIDATION_ERROR when username is missing (real HTTP, email omitted)", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "some-p4ssw0rd!" }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
});

test("CREATE_USER route: rejects missing or null passwords without creating an account", async (t) => {
  const { app, deps } = await buildApp();
  const baseUrl = await startTestServer(app, t);
  const principalsBefore = await deps.principalRepo.list({ workspaceId: WORKSPACE_ID });

  for (const password of [undefined, null]) {
    const username = password === null ? "null-password" : "missing-password";
    const res = await fetch(`${baseUrl}${URL_BASE}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "username and password are required", code: "VALIDATION_ERROR" });
    assert.equal(await deps.userRepo.findByUsername({ workspaceId: WORKSPACE_ID, username }), null);
  }
  assert.deepEqual(await deps.principalRepo.list({ workspaceId: WORKSPACE_ID }), principalsBefore);
});

test("CREATE_USER route: 409 RESOURCE_CONFLICT when username is already in use", async (t) => {
  const { app } = await buildApp();
  const baseUrl = await startTestServer(app, t);

  const payload = JSON.stringify({ username: "duplicateop", password: "op3r4tor-p4ss!" });
  const first = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  assert.equal(first.status, 201);

  const second = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  assert.equal(second.status, 409);
  const body = (await second.json()) as { code: string; details: { field: string } };
  assert.equal(body.code, "RESOURCE_CONFLICT");
  assert.equal(body.details.field, "username");
});

test("CREATE_USER route: preserves the conflict response when the username is renamed before the Trash recheck", async (t) => {
  const { app, deps, ownerId } = await buildApp();
  const { user } = await createUser({
    deps: identityServiceDepsFrom(deps),
    input: { workspaceId: WORKSPACE_ID, callerPrincipalId: ownerId, username: "renamed-conflict", password: "p4ssw0rd!" },
  });
  const findByUsername = deps.userRepo.findByUsername.bind(deps.userRepo);
  // Capture the duplicate row, then release its username before the route's second lookup.
  // This makes the concurrent rename deterministic without replacing createUser's conflict check.
  t.mock.method(deps.userRepo, "findByUsername", async (input: Parameters<typeof findByUsername>[0]) => {
    const found = await findByUsername(input);
    if (found?.principalId === user.principalId) {
      await deps.userRepo.save({ ...found, username: "renamed-away" });
    }
    return found;
  });

  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: ownerId };
  await extractRouteHandler(app, "post", ROUTE_PATH)({
    params: { workspaceId: WORKSPACE_ID },
    body: { username: user.username, password: "p4ssw0rd!" },
  }, res);

  assert.equal(capture.statusCode, 409);
  assert.deepEqual(capture.jsonBody, {
    error: "username 'renamed-conflict' is already in use", code: "RESOURCE_CONFLICT", details: { field: "username" },
  });
  assert.equal(await findByUsername({ workspaceId: WORKSPACE_ID, username: user.username }), null);
});

test("CREATE_USER route: 403 FORBIDDEN when caller lacks user.manage", async (t) => {
  const { app, deps } = await buildApp({}, "unauthorized-user");
  await seedBarePrincipal(deps, "unauthorized-user");
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "shouldnotexist", password: "op3r4tor-p4ss!" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string; details: { permission: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "user.manage");
});

test("CREATE_USER route: 500 internal error when an unexpected error is thrown", async (t) => {
  const throwingRepo = {
    findByUsername: async () => {
      throw new Error("unexpected db failure");
    },
    list: async () => [],
    save: async () => {},
  };
  const { app } = await buildApp({ userRepo: throwingRepo as unknown as UsersRouteDeps["userRepo"] });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "willfail", password: "op3r4tor-p4ss!" }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  assertAdminResponse({ actual: body, expected: { error: "internal error" } }, { failure: {"message":"The user operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"user operation"} });
});

test("CREATE_USER route: 409 USERNAME_IN_TRASH when the conflicting existing user is in the Trash — OWNER DECISION 2026-09-24", async (t) => {
  const trashedIds = new Set<string>();
  const queriedIds: string[] = [];
  const { app, deps, ownerId } = await buildApp({ isInTrash: async ({ principalId }) => {
    queriedIds.push(principalId);
    return trashedIds.has(principalId);
  } });
  const baseUrl = await startTestServer(app, t);
  const svcDeps = identityServiceDepsFrom(deps);
  const conflicting = await createUser({
    deps: svcDeps,
    input: { workspaceId: WORKSPACE_ID, callerPrincipalId: ownerId, username: "trashedname", password: "trashedname-p4ssw0rd!" },
  });
  trashedIds.add(conflicting.principal.id);
  const unrelated = await createUser({
    deps: svcDeps,
    input: { workspaceId: WORKSPACE_ID, callerPrincipalId: ownerId, username: "unrelated-active", password: "unrelated-p4ssw0rd!" },
  });


  const res = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "trashedname", password: "someone-else-p4ssw0rd!" }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string; error: string };
  assert.equal(body.code, "USERNAME_IN_TRASH");
  assert.equal(body.error, "a user with this username is in the Trash; restore or delete them permanently first");
  assert.deepEqual(queriedIds, [conflicting.principal.id], "trash lookup must use the conflicting principal id");
  const activeConflict = await fetch(`${baseUrl}${URL_BASE}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "unrelated-active", password: "someone-else-p4ssw0rd!" }),
  });
  assert.equal(activeConflict.status, 409);
  assert.equal((await activeConflict.json() as { code: string }).code, "RESOURCE_CONFLICT");
  assert.deepEqual(queriedIds, [conflicting.principal.id, unrelated.principal.id]);

});
