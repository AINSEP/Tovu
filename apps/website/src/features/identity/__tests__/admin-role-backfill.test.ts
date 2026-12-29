import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isKnownPermission } from "@jini-ai/user-management";

import { contentKernel } from "#src/platform/db/content-kernel";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { createAppPermissionGrants } from "#src/server/runtime/composition/app-permission-grants";
import { DEFAULT_OWNER_CREDENTIALS, createSqliteIdentityRouteDeps } from "../wiring.js";

/**
 * @file A site seeded before a permission joined the built-in admin list receives it on the next
 * boot, and a new site receives it on its first. Real seed, real SQLite store, real `identityReady`
 * and `authorize()`.
 */

const WORKSPACE = "ws-admin-backfill";
const LATE_PERMISSIONS = ["theme.edit", "admin.assistant.manage", "admin.assistant.use", "workspace.manage", "pages.edit_html"];
const clock = { nowIso: () => "2026-12-22T00:00:00.000Z", nowMs: () => Date.parse("2026-12-22T00:00:00.000Z") };

function siteDeps(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "admin-backfill-"));
  const db = openContentDb({ filePath: join(dir, "content.db") });
  t.after(() => { db.$client.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  return { ownerCredentials: DEFAULT_OWNER_CREDENTIALS, db: contentKernel({ store: db }), workspaceId: WORKSPACE, clock, idGen: { newId: () => `id-${++n}` } };
}

/** One principal per built-in non-owner role, each with the role's name as its id. */
async function addRolePrincipals(deps: ReturnType<typeof createSqliteIdentityRouteDeps>): Promise<void> {
  for (const name of ["admin", "editor", "viewer"]) {
    const role = await deps.roleRepo.findByName({ workspaceId: WORKSPACE, name });
    assert.ok(role);
    await deps.principalRepo.save({ id: name, workspaceId: WORKSPACE, kind: "user", displayName: name, status: "active", createdAt: clock.nowIso() });
    await deps.principalRoleRepo.save({ id: `pr-${name}`, workspaceId: WORKSPACE, principalId: name, roleId: role.id });
  }
}

async function assertOnlyAdminAllowed(deps: ReturnType<typeof createSqliteIdentityRouteDeps>, permissions: readonly string[]): Promise<void> {
  for (const permission of permissions) {
    for (const [principalId, expected] of [["admin", true], ["editor", false], ["viewer", false]] as const) {
      const decision = await deps.authorize({ workspaceId: WORKSPACE, principalId, permission });
      assert.equal(decision.allowed, expected, `${principalId} / ${permission}`);
    }
  }
}

test("an older site's built-in admin receives the late permissions on boot; editor and viewer do not", async (t) => {
  const required = siteDeps(t);

  const older = createSqliteIdentityRouteDeps({ ...required, permissionGrants: createAppPermissionGrants({}), reconcileGrantsOnBoot: false });
  await older.identityReady;
  const policy = await older.policyRepo.findByName({ workspaceId: WORKSPACE, name: "admin-builtin-policy" });
  assert.ok(policy);
  for (const row of await older.policyPermissionRepo.listByPolicyId({ workspaceId: WORKSPACE, policyId: policy.id })) {
    if (LATE_PERMISSIONS.includes(row.permission)) await older.policyPermissionRepo.delete({ workspaceId: WORKSPACE, id: row.id });
  }
  await addRolePrincipals(older);

  const boot = createSqliteIdentityRouteDeps({ ...required, permissionGrants: createAppPermissionGrants({}) });
  await boot.identityReady;

  await assertOnlyAdminAllowed(boot, LATE_PERMISSIONS);
});

test("a new site's built-in admin may use the AI Assistant on the first boot; editor and viewer may not", async (t) => {
  const site = createSqliteIdentityRouteDeps({ ...siteDeps(t), permissionGrants: createAppPermissionGrants({}) });
  await site.identityReady;
  await addRolePrincipals(site);

  await assertOnlyAdminAllowed(site, ["admin.assistant.use"]);
  // A custom policy can only be given a name the catalog knows.
  assert.equal(isKnownPermission({ id: "admin.assistant.use" }), true);
});
