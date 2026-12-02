import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import express from "express";
import { currentCredential, registerAuthRoutes } from "../inbound/admin-http/dev-auth.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";

/**
 * @file Route-level proof of the SPEC-006 core path: real login, the gateway
 * `authorize()` gate on posts create/update (AC-03/AC-04-style), `AUTH_ME`
 * introspection (REQ-07), and disable-mid-session invalidation (AC-05-style).
 *
 * There is no HTTP/CLI surface yet for `CREATE_USER`/`ASSIGN_ROLE` (out of
 * scope this pass — see the Programmer handoff), so a second, lesser-
 * privileged principal is constructed directly against the in-memory
 * identity repos `createRouteDeps()` exposes on `RouteDeps` — the same repos
 * the running server reads from, since the same `deps` object is passed into
 * `createApp(deps)` below.
 */

async function bootServer(deps: ReturnType<typeof createRouteDeps>) {
  const server = createServer(createApp(deps));
  server.listen(0, "127.0.0.1");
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
  const setCookie = res.headers.get("set-cookie");
  if (res.ok) {
    assert.ok(setCookie, "successful login sets a session cookie");
    const attributes = setCookie.split(";").slice(1).map((value) => value.trim());
    assert.ok(attributes.includes("Path=/"), "the session must cover authenticated routes outside /auth/login");
    assert.ok(attributes.includes("HttpOnly"));
    assert.ok(attributes.includes("Secure"));
    assert.ok(attributes.includes("SameSite=Strict"));
    assert.ok(attributes.some((value) => /^Max-Age=[1-9]\d*$/.test(value)));
    assert.equal(attributes.some((value) => /^Domain=/i.test(value)), false, "session cookie is host-only");
  }
  return { res, cookie: setCookie?.split(";")[0] ?? "" };
}

test("AC-02: wrong password is rejected 401 and never sets a session cookie", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { res, cookie } = await loginAs(baseUrl, "admin", "wrong-password");
  assert.equal(res.status, 401);
  assert.equal(cookie, "");
});

test("REQ-07: AUTH_ME returns the owner principal with '*' in its effective permission set", async (t) => {
  const deps = createRouteDeps();
  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "admin", "tovu-dev");
  const me = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  const body = (await me.json()) as {
    user: { id: string; username: string };
    effectivePermissions: string[];
    canManageUserTrash: boolean;
  };
  assert.equal(body.user.username, "admin");
  // ffb1cd102 adds an explicit owner/admin visitor-tools grant alongside the owner's wildcard.
  assert.deepEqual(body.effectivePermissions, ["*", "visitor-tools.manage"]);
  // Delete-user plan v2 (2026-09-24), Slice 4: the seeded owner always passes
  // `callerMayManageUserTrash` (the unconstrained `*` branch), independent of any role assignment —
  // the admin Users screen's row-menu Delete item reads this to decide whether to render at all.
  assert.equal(body.canManageUserTrash, true);
});

test("AC-03/AC-04: a viewer principal is denied content.write with a typed 403, and no post is created", async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;

  const viewerRole = (await deps.roleRepo.list({ workspaceId: deps.workspaceId })).find(
    (role) => role.name === "viewer"
  );
  assert.ok(viewerRole, "seed created a built-in viewer role");

  const viewerPrincipalId = "viewer-principal-1";
  await deps.principalRepo.save({
    id: viewerPrincipalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Viewer",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: viewerPrincipalId,
    workspaceId: deps.workspaceId,
    username: "viewer1",
    passwordHash: await deps.passwordHasher.hash({ password: "viewer-pw" }),
  });
  await deps.principalRoleRepo.save({
    id: "pr-viewer-1",
    workspaceId: deps.workspaceId,
    principalId: viewerPrincipalId,
    roleId: viewerRole!.id,
  });

  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "viewer1", "viewer-pw");
  assert.ok(cookie, "viewer login succeeded");

  const before = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/posts`, {
    headers: { cookie },
  });
  const beforeCount = ((await before.json()) as { posts: unknown[] }).posts.length;

  const createResponse = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Should not be created" }),
  });
  assert.equal(createResponse.status, 403);
  const body = (await createResponse.json()) as { code: string; details: { permission: string; reason: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "content.write");
  assert.equal(body.details.reason, "no_grant");

  const after = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/posts`, {
    headers: { cookie },
  });
  const afterCount = ((await after.json()) as { posts: unknown[] }).posts.length;
  assert.equal(afterCount, beforeCount, "no post was created for the denied caller");
});

test("delete-user plan v2, Slice 4: AUTH_ME's canManageUserTrash is false for a plain viewer, true for the built-in admin role", async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;

  const roles = await deps.roleRepo.list({ workspaceId: deps.workspaceId });
  const viewerRole = roles.find((role) => role.name === "viewer");
  const builtinAdminRole = roles.find((role) => role.name === "admin" && role.isBuiltin);
  assert.ok(viewerRole, "seed created a built-in viewer role");
  assert.ok(builtinAdminRole, "seed created a built-in admin role");

  await deps.principalRepo.save({
    id: "viewer-principal-2",
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Viewer Two",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: "viewer-principal-2",
    workspaceId: deps.workspaceId,
    username: "viewer2",
    passwordHash: await deps.passwordHasher.hash({ password: "viewer2-pw" }),
  });
  await deps.principalRoleRepo.save({
    id: "pr-viewer-2",
    workspaceId: deps.workspaceId,
    principalId: "viewer-principal-2",
    roleId: viewerRole!.id,
  });

  await deps.principalRepo.save({
    id: "admin-role-principal-1",
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Admin Role Holder",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: "admin-role-principal-1",
    workspaceId: deps.workspaceId,
    username: "admin-role-1",
    passwordHash: await deps.passwordHasher.hash({ password: "admin-role-pw" }),
  });
  await deps.principalRoleRepo.save({
    id: "pr-admin-role-1",
    workspaceId: deps.workspaceId,
    principalId: "admin-role-principal-1",
    roleId: builtinAdminRole!.id,
  });

  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const viewerLogin = await loginAs(baseUrl, "viewer2", "viewer2-pw");
  const viewerMe = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie: viewerLogin.cookie } });
  const viewerBody = (await viewerMe.json()) as { canManageUserTrash: boolean };
  assert.equal(viewerBody.canManageUserTrash, false, "a plain viewer may not manage the user Trash");

  const adminRoleLogin = await loginAs(baseUrl, "admin-role-1", "admin-role-pw");
  const adminRoleMe = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie: adminRoleLogin.cookie } });
  const adminRoleBody = (await adminRoleMe.json()) as { canManageUserTrash: boolean };
  assert.equal(adminRoleBody.canManageUserTrash, true, "the built-in admin role may manage the user Trash (OWNER DECISION 2026-09-24)");
});

test("AC-05/EC-02: disabling a principal mid-session invalidates its existing session on the next request", async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;

  const editorPrincipalId = "editor-principal-1";
  const editorRole = (await deps.roleRepo.list({ workspaceId: deps.workspaceId })).find(
    (role) => role.name === "editor"
  );
  assert.ok(editorRole);

  await deps.principalRepo.save({
    id: editorPrincipalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Editor",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: editorPrincipalId,
    workspaceId: deps.workspaceId,
    username: "editor1",
    passwordHash: await deps.passwordHasher.hash({ password: "editor-pw" }),
  });
  await deps.principalRoleRepo.save({
    id: "pr-editor-1",
    workspaceId: deps.workspaceId,
    principalId: editorPrincipalId,
    roleId: editorRole!.id,
  });

  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "editor1", "editor-pw");
  const meBefore = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } });
  assert.equal(meBefore.status, 200);

  await deps.principalRepo.save({
    id: editorPrincipalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Editor",
    status: "disabled",
    disabledAt: deps.clock.nowIso(),
    createdAt: deps.clock.nowIso(),
  });

  const meAfter = await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } });
  assert.equal(meAfter.status, 401);
});

test("AC-03: an editor CAN create a post through the gateway, and the change-set actorId is the editor's real principal id", async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;

  const editorPrincipalId = "editor-principal-2";
  const editorRole = (await deps.roleRepo.list({ workspaceId: deps.workspaceId })).find(
    (role) => role.name === "editor"
  );
  assert.ok(editorRole);

  await deps.principalRepo.save({
    id: editorPrincipalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "Editor Two",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: editorPrincipalId,
    workspaceId: deps.workspaceId,
    username: "editor2",
    passwordHash: await deps.passwordHasher.hash({ password: "editor2-pw" }),
  });
  await deps.principalRoleRepo.save({
    id: "pr-editor-2",
    workspaceId: deps.workspaceId,
    principalId: editorPrincipalId,
    roleId: editorRole!.id,
  });

  const { server, baseUrl } = await bootServer(deps);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { cookie } = await loginAs(baseUrl, "editor2", "editor2-pw");
  const createResponse = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Editor's post" }),
  });
  assert.equal(createResponse.status, 201);

  // `listByWorkspace` sorts newest-first (see Jini `InMemoryChangeSetRepo`, `@jini-ai/cms/core/commands`).
  const changeSets = await deps.changeSets.listByWorkspace({ workspaceId: deps.workspaceId });
  const latest = changeSets[0];
  assert.equal(latest.actorId, editorPrincipalId, "the change-set actorId is the real principal, not 'user-local'");
});

test("malformed admin session cookies remain unauthenticated instead of throwing", async () => {
  const deps = createRouteDeps();
  assert.equal(await currentCredential({ deps, req: { headers: { cookie: "tovu_session=%E0%A4%A" } } as express.Request }), null);
});

test("login and logout append their session cookies without replacing an earlier cookie", async t => {
  const deps = createRouteDeps();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.cookie("upstream", "kept", { path: "/" }); next(); });
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin", password: "tovu-dev" }) });
  assert.equal(login.status, 200);
  const cookies = login.headers.getSetCookie();
  assert.equal(cookies[0], "upstream=kept; Path=/");
  assert.ok(cookies[1].startsWith("tovu_session="));
  const maxAge = Number(/Max-Age=(\d+)/.exec(cookies[1])?.[1]);
  assert.ok(maxAge > 60 && maxAge < 366 * 24 * 60 * 60, "Express maxAge input must be milliseconds");
  const logout = await fetch(`${baseUrl}/api/admin/v1/auth/logout`, { method: "POST" });
  assert.equal(logout.status, 200);
  assert.deepEqual(logout.headers.getSetCookie(), [
    "upstream=kept; Path=/",
    "tovu_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Strict",
  ]);
});
