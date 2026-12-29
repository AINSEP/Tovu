import assert from "node:assert/strict";
import test from "node:test";

import { createAppPermissionGrants } from "#src/server/runtime/composition/app-permission-grants";
import { DEFAULT_OWNER_CREDENTIALS, createInMemoryIdentityRouteDeps } from "../wiring.js";

/**
 * @file Plugin routes and tools ask for `admin.plugins.read` / `admin.plugins.enable`, which no role
 * can be given. The roles that hold the grantable `plugin.read` / `plugin.enable` must pass those
 * checks. Real seed and real `authorize()` over the app's own identity wiring.
 */

const WORKSPACE = "ws-plugin-names";
const clock = { nowIso: () => "2026-12-22T00:00:00.000Z", nowMs: () => Date.parse("2026-12-22T00:00:00.000Z") };

async function bootWithRolePrincipals() {
  let n = 0;
  const identity = createInMemoryIdentityRouteDeps({
    ownerCredentials: DEFAULT_OWNER_CREDENTIALS, workspaceId: WORKSPACE, clock,
    idGen: { newId: () => `id-${++n}` }, permissionGrants: createAppPermissionGrants({}),
  });
  await identity.identityReady;
  for (const name of ["admin", "editor", "viewer"]) {
    const role = await identity.roleRepo.findByName({ workspaceId: WORKSPACE, name });
    assert.ok(role, `the built-in '${name}' role must exist`);
    await identity.principalRepo.save({ id: name, workspaceId: WORKSPACE, kind: "user", displayName: name, status: "active", createdAt: clock.nowIso() });
    await identity.principalRoleRepo.save({ id: `pr-${name}`, workspaceId: WORKSPACE, principalId: name, roleId: role.id });
  }
  return async (principalId: string, permission: string) =>
    (await identity.authorize({ workspaceId: WORKSPACE, principalId, permission, entityType: "plugin" })).allowed;
}

test("the built-in roles pass the plugin checks their grantable permissions name", async () => {
  const can = await bootWithRolePrincipals();
  assert.equal(await can("admin", "admin.plugins.read"), true);
  assert.equal(await can("admin", "admin.plugins.enable"), true);
  assert.equal(await can("viewer", "admin.plugins.read"), true);
});

test("a principal without the grantable permission is still refused", async () => {
  const can = await bootWithRolePrincipals();
  assert.equal(await can("viewer", "admin.plugins.enable"), false);
  assert.equal(await can("editor", "admin.plugins.read"), false);
  assert.equal(await can("editor", "admin.plugins.enable"), false);
});
