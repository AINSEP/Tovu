import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { createIdentityTransactions } from "@jini-ai/user-management/identity/repo";
import type { PolicyRecord, RoleRecord } from "@jini-ai/core/contracts/site/user-management";
import type { PolicyPermissionRecord, PrincipalPolicyRecord, PrincipalRoleRecord, RolePolicyRecord } from "@jini-ai/user-management";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { migrateContentDatabase } from "#src/platform/db/migrations/index";
import {
  SqlitePolicyPermissionRepo, SqlitePolicyRepo, SqlitePrincipalPolicyRepo, SqlitePrincipalRepo,
  SqlitePrincipalRoleRepo, SqliteRolePolicyRepo, SqliteRoleRepo,
} from "../repo.sqlite.js";

export const tables = ["roles", "policies", "policy_permissions", "role_policies", "principal_roles", "principal_policies"] as const;

export interface RbacRows {
  roles: RoleRecord[];
  policies: PolicyRecord[];
  permissions: PolicyPermissionRecord[];
  rolePolicies: RolePolicyRecord[];
  principalRoles: PrincipalRoleRecord[];
  principalPolicies: PrincipalPolicyRecord[];
}

/** Use the actual host bindings, including their shared kernel/identity transactions. */
export function bindRbac({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  return {
    principals: new SqlitePrincipalRepo(kernel),
    roles: new SqliteRoleRepo({ store: kernel, assertVersionedWrite }),
    policies: new SqlitePolicyRepo({ store: kernel, assertVersionedWrite }),
    policyPermissions: new SqlitePolicyPermissionRepo(kernel),
    rolePolicies: new SqliteRolePolicyRepo(kernel),
    principalRoles: new SqlitePrincipalRoleRepo(kernel),
    principalPolicies: new SqlitePrincipalPolicyRepo(kernel),
  };
}

export type RbacFixture = Awaited<ReturnType<typeof fixtureOn>>;

export async function fixtureOn({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  await migrateContentDatabase({ kernel: kernel as KyselyKernel<unknown> });
  return { kernel, repos: bindRbac({ kernel }), transactions: createIdentityTransactions({ kernel }) };
}

/** Caller-owned literal oracle, independent of the production row encoders and decoders. */
export function expectedRows({ workspaceId }: { workspaceId: string }, _optional = {}): RbacRows {
  if (workspaceId !== "ws-a" && workspaceId !== "ws-b") {
    return { roles: [], policies: [], permissions: [], rolePolicies: [], principalRoles: [], principalPolicies: [] };
  }
  const suffix = workspaceId === "ws-a" ? "a" : "b";
  return {
    roles: [{ id: `role-${suffix}`, workspaceId, name: "Éditeur 日本語", isBuiltin: true, version: 1 }],
    policies: [{ id: `policy-${suffix}`, workspaceId, name: "Règles 日本語", description: "Résumé 🧭", isBuiltin: true, isFrozen: true, version: 1 }],
    permissions: [{ id: `grant-${suffix}`, workspaceId, policyId: "policy-a", permission: suffix === "a" ? "content.read" : "foreign.only", resourceType: null, constraintJson: null }],
    rolePolicies: [{ id: `rp-${suffix}`, workspaceId, roleId: "role-a", policyId: "policy-a" }],
    principalRoles: [{ id: `pr-${suffix}`, workspaceId, principalId: "reader", roleId: "role-a" }],
    principalPolicies: [{ id: `pp-${suffix}`, workspaceId, principalId: "reader", policyId: "policy-a" }],
  };
}

export async function resetRbac({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<void> {
  for (const table of [...tables].reverse()) await kernel.execute(sql`DELETE FROM ${sql.table(table)}`);
  await kernel.execute(sql`DELETE FROM principals`);
}

/** Foreign rows deliberately reuse lookup endpoints: missing workspace predicates must leak data. */
export async function populateRbac({ repos }: RbacFixture, _optional = {}): Promise<void> {
  await repos.principals.save({ id: "reader", workspaceId: "ws-a", kind: "user", displayName: "Lecteur 日本語", status: "active", createdAt: "2026-11-30T00:00:00.000Z" });
  for (const workspaceId of ["ws-b", "ws-a"]) {
    const expected = expectedRows({ workspaceId });
    for (const row of expected.roles) await repos.roles.save(row);
    for (const row of expected.policies) await repos.policies.save(row);
    for (const row of expected.permissions) await repos.policyPermissions.save(row);
    for (const row of expected.rolePolicies) await repos.rolePolicies.save(row);
    for (const row of expected.principalRoles) await repos.principalRoles.save(row);
    for (const row of expected.principalPolicies) await repos.principalPolicies.save(row);
  }
}

/** Raw rows catch unobserved partial writes and accidental cascades in every candidate table. */
export async function snapshot({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  const rows = ({ table }: { table: string }, _options = {}) => kernel.query<Record<string, unknown>>(sql`SELECT * FROM ${sql.table(table)} ORDER BY id`);
  return {
    roles: await rows({ table: "roles" }), policies: await rows({ table: "policies" }),
    policy_permissions: await rows({ table: "policy_permissions" }), role_policies: await rows({ table: "role_policies" }),
    principal_roles: await rows({ table: "principal_roles" }), principal_policies: await rows({ table: "principal_policies" }),
  };
}
