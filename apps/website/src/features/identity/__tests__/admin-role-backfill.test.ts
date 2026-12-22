import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { contentKernel } from "#src/platform/db/content-kernel";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { createAppPermissionGrants } from "#src/server/runtime/composition/app-permission-grants";
import { DEFAULT_OWNER_CREDENTIALS, createSqliteIdentityRouteDeps } from "../wiring.js";

/**
 * @file A site seeded before a permission joined the built-in admin list receives it on the next
 * boot. Real seed, real SQLite store, real `identityReady` and `authorize()`.
 */

const WORKSPACE = "ws-admin-backfill";
const LATE_PERMISSIONS = ["theme.edit", "admin.assistant.manage", "workspace.manage", "pages.edit_html"];
const clock = { nowIso: () => "2026-12-22T00:00:00.000Z", nowMs: () => Date.parse("2026-12-22T00:00:00.000Z") };

test("an older site's built-in admin receives the late permissions on boot; editor and viewer do not", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "admin-backfill-"));
  const db = openContentDb({ filePath: join(dir, "content.db") });
  t.after(() => { db.$client.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const required = { ownerCredentials: DEFAULT_OWNER_CREDENTIALS, db: contentKernel({ store: db }), workspaceId: WORKSPACE, clock, idGen: { newId: () => `id-${++n}` } };

  const older = createSqliteIdentityRouteDeps({ ...required, permissionGrants: createAppPermissionGrants({}), reconcileGrantsOnBoot: false });
  await older.identityReady;
  const policy = await older.policyRepo.findByName({ workspaceId: WORKSPACE, name: "admin-builtin-policy" });
  assert.ok(policy);
  for (const row of await older.policyPermissionRepo.listByPolicyId({ workspaceId: WORKSPACE, policyId: policy.id })) {
    if (LATE_PERMISSIONS.includes(row.permission)) await older.policyPermissionRepo.delete({ workspaceId: WORKSPACE, id: row.id });
  }
  for (const name of ["admin", "editor", "viewer"]) {
    const role = await older.roleRepo.findByName({ workspaceId: WORKSPACE, name });
    assert.ok(role);
    await older.principalRepo.save({ id: name, workspaceId: WORKSPACE, kind: "user", displayName: name, status: "active", createdAt: clock.nowIso() });
    await older.principalRoleRepo.save({ id: `pr-${name}`, workspaceId: WORKSPACE, principalId: name, roleId: role.id });
  }

  const boot = createSqliteIdentityRouteDeps({ ...required, permissionGrants: createAppPermissionGrants({}) });
  await boot.identityReady;

  for (const permission of LATE_PERMISSIONS) {
    for (const [principalId, expected] of [["admin", true], ["editor", false], ["viewer", false]] as const) {
      const decision = await boot.authorize({ workspaceId: WORKSPACE, principalId, permission });
      assert.equal(decision.allowed, expected, `${principalId} / ${permission}`);
    }
  }
});
