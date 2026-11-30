import assert from "node:assert/strict";
import { sql, type CompiledQuery } from "kysely";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { bindRbac, expectedRows, populateRbac, tables, type RbacFixture } from "./rbac.parity.fixture.js";

/** Observe actual repository SELECTs, retaining their original SQL and parameters for EXPLAIN. */
function recordQueries({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  const queries: CompiledQuery[] = [];
  const observed: ContentKernel = {
    ...kernel,
    run: fn => kernel.run(db => fn(db.withPlugin({
      transformQuery(args) {
        queries.push(db.getExecutor().compileQuery(args.node, args.queryId));
        return args.node;
      },
      async transformResult(args) { return args.result; },
    }))),
  };
  return { repos: bindRbac({ kernel: observed }), queries };
}

/** Realistic selectivity without planner flags; half the noise is in the target workspace. */
async function populatePlans(fixture: RbacFixture, _optional = {}): Promise<void> {
  await populateRbac(fixture);
  const { kernel } = fixture;
  const id = sql`'noise-' || CAST(i AS text)`;
  const workspace = sql`CASE WHEN i <= 2048 THEN 'ws-a' ELSE 'ws-noise' END`;
  for (const { table, columns, values } of [
    { table: "roles", columns: sql`name, is_builtin, version`, values: sql`${id}, 0, 1` },
    { table: "policies", columns: sql`name, is_builtin, is_frozen, version`, values: sql`${id}, 0, 0, 1` },
    { table: "policy_permissions", columns: sql`policy_id, permission`, values: sql`${id}, 'noise.permission'` },
    { table: "role_policies", columns: sql`role_id, policy_id`, values: sql`${id}, ${id}` },
    { table: "principal_roles", columns: sql`principal_id, role_id`, values: sql`${id}, ${id}` },
    { table: "principal_policies", columns: sql`principal_id, policy_id`, values: sql`${id}, ${id}` },
  ]) {
    await kernel.execute(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4096)
      INSERT INTO ${sql.table(table)} (id, workspace_id, ${columns}) SELECT ${id}, ${workspace}, ${values} FROM n`);
  }
  for (const table of tables) await kernel.execute(sql`ANALYZE ${sql.table(table)}`);
}

function lookups({ repos }: { repos: ReturnType<typeof bindRbac> }, _optional = {}) {
  const workspaceId = "ws-a";
  const expected = expectedRows({ workspaceId });
  return [
    { table: "roles", index: "idx_roles_workspace_name", expected: expected.roles[0], read: () => repos.roles.findByName({ workspaceId, name: "Éditeur 日本語" }) },
    { table: "policies", index: "idx_policies_workspace_name", expected: expected.policies[0], read: () => repos.policies.findByName({ workspaceId, name: "Règles 日本語" }) },
    { table: "policy_permissions", index: "idx_policy_permissions_workspace_policy", expected: expected.permissions, read: () => repos.policyPermissions.listByPolicyId({ workspaceId, policyId: "policy-a" }) },
    { table: "role_policies", index: "idx_role_policies_workspace_role", expected: expected.rolePolicies, read: () => repos.rolePolicies.listByRoleId({ workspaceId, roleId: "role-a" }) },
    { table: "principal_roles", index: "idx_principal_roles_workspace_principal", expected: expected.principalRoles, read: () => repos.principalRoles.listByPrincipalId({ workspaceId, principalId: "reader" }) },
    { table: "principal_policies", index: "idx_principal_policies_workspace_principal", expected: expected.principalPolicies, read: () => repos.principalPolicies.listByPrincipalId({ workspaceId, principalId: "reader" }) },
  ];
}

async function explain(
  { kernel, query }: { kernel: ContentKernel; query: CompiledQuery }, _optional = {},
): Promise<string> {
  const prefix = kernel.dialect === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN (COSTS OFF) ";
  const result = await kernel.run(db => db.executeQuery<Record<string, unknown>>({ ...query, sql: prefix + query.sql }));
  return result.rows.map(row => Object.values(row).join(" ")).join("\n");
}

export async function assertRbacPlans(
  { diagnostic, ...fixture }: RbacFixture & { diagnostic: (message: string) => void }, _optional = {},
): Promise<void> {
  await populatePlans(fixture);
  const observed = recordQueries({ kernel: fixture.kernel });
  for (const lookup of lookups(observed)) {
    observed.queries.length = 0;
    assert.deepEqual(await lookup.read(), lookup.expected);
    assert.equal(observed.queries.length, 1, `${lookup.table}: capture exactly the repository SELECT`);
    const plan = await explain({ kernel: fixture.kernel, query: observed.queries[0]! });
    diagnostic(`${lookup.table}: ${plan}`);
    assert.match(plan, new RegExp(lookup.index));
    if (fixture.kernel.dialect === "sqlite") {
      assert.match(plan, new RegExp(`SEARCH ${lookup.table} USING (?:COVERING )?INDEX`));
      assert.doesNotMatch(plan, new RegExp(`SCAN ${lookup.table}`));
    } else {
      assert.match(plan, /Index Scan|Index Only Scan|Bitmap Index Scan/);
      assert.doesNotMatch(plan, new RegExp(`Seq Scan on ${lookup.table}`));
    }
  }
}
