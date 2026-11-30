import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sql } from "kysely";
import { RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import { authorize } from "@jini-ai/user-management/server";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import {
  bindRbac, expectedRows, fixtureOn, populateRbac, resetRbac, snapshot, tables,
  type RbacFixture,
} from "./rbac.parity.fixture.js";
import { assertRbacPlans } from "./rbac.plans.fixture.js";

type Current = () => RbacFixture;

/** Same populated acceptance contract through Tovu bindings on all three shipped engines. */
export function registerRbacParity(
  { name, open, dispose }: { name: string; open: () => ContentKernel; dispose?: () => void }, _optional = {},
): void {
  describe(`populated RBAC parity [${name}]`, { concurrency: false }, () => {
    let kernel: ContentKernel | undefined;
    let fixture: RbacFixture;
    before(async () => { kernel = open(); fixture = await fixtureOn({ kernel }); });
    after(async () => { try { await kernel?.close(); } finally { dispose?.(); } });
    beforeEach(async () => { await resetRbac({ kernel: fixture.kernel }); });
    const current = () => fixture;
    registerReadCase({ current });
    registerAuthorizationCases({ current });
    registerVersionCase({ current });
    registerConstraintCases({ current });
    registerDeletionCase({ current });
    registerRollbackCase({ current });
    test("RBAC name and forward assignment lookups use scoped indexes amid populated noise", async t => {
      await assertRbacPlans({ ...current(), diagnostic: message => t.diagnostic(message) });
    });
  });
}

function registerReadCase({ current }: { current: Current }, _optional = {}): void {
  test("all six RBAC repositories retain complete records and scope forward and reverse reads", async () => {
    const fixture = current();
    await populateRbac(fixture);
    // Rebind after writing: assertions must read persisted rows, not retain caller objects.
    const repos = bindRbac({ kernel: fixture.kernel });
    for (const workspaceId of ["ws-a", "ws-b", "missing"]) {
      const expected = expectedRows({ workspaceId });
      assert.deepEqual(await repos.roles.list({ workspaceId }), expected.roles);
      assert.deepEqual(await repos.policies.list({ workspaceId }), expected.policies);
      assert.deepEqual(await repos.roles.findByName({ workspaceId, name: "Éditeur 日本語" }), expected.roles[0] ?? null);
      assert.deepEqual(await repos.policies.findByName({ workspaceId, name: "Règles 日本語" }), expected.policies[0] ?? null);
      assert.deepEqual(await repos.roles.findById({ workspaceId, id: "role-a" }), expected.roles.find(r => r.id === "role-a") ?? null);
      assert.deepEqual(await repos.policies.findById({ workspaceId, id: "policy-a" }), expected.policies.find(r => r.id === "policy-a") ?? null);
      assert.deepEqual(await repos.policyPermissions.listByPolicyId({ workspaceId, policyId: "policy-a" }), expected.permissions);
      assert.deepEqual(await repos.rolePolicies.listByRoleId({ workspaceId, roleId: "role-a" }), expected.rolePolicies);
      assert.deepEqual(await repos.rolePolicies.listByPolicyId({ workspaceId, policyId: "policy-a" }), expected.rolePolicies);
      assert.deepEqual(await repos.principalRoles.listByPrincipalId({ workspaceId, principalId: "reader" }), expected.principalRoles);
      assert.deepEqual(await repos.principalRoles.listByRoleId({ workspaceId, roleId: "role-a" }), expected.principalRoles);
      assert.deepEqual(await repos.principalPolicies.listByPrincipalId({ workspaceId, principalId: "reader" }), expected.principalPolicies);
      assert.deepEqual(await repos.principalPolicies.listByPolicyId({ workspaceId, policyId: "policy-a" }), expected.principalPolicies);
    }
    assert.deepEqual(await repos.policyPermissions.listByPolicyId({ workspaceId: "ws-a", policyId: "missing" }), []);
    assert.deepEqual(await repos.principalRoles.listByPrincipalId({ workspaceId: "ws-a", principalId: "missing" }), []);
  });
}

function registerAuthorizationCases({ current }: { current: Current }, _optional = {}): void {
  test("role and direct grants authorize persisted data while foreign, scoped and constrained grants fail closed", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos } = fixture;
    await repos.policyPermissions.save({ id: "scoped", workspaceId: "ws-a", policyId: "policy-a", permission: "content.edit", resourceType: "post", constraintJson: null });
    await repos.policyPermissions.save({ id: "constrained", workspaceId: "ws-a", policyId: "policy-a", permission: "content.delete", resourceType: null, constraintJson: '{"owner":"日本語","enabled":false}' });
    await repos.principalPolicies.save({ id: "pp-a", workspaceId: "ws-a", principalId: "someone-else", policyId: "policy-a" });
    for (const [permission, entityType, expected] of [
      ["content.read", "page", { allowed: true, reason: "matched" }],
      ["content.edit", "post", { allowed: true, reason: "matched" }],
      ["content.edit", "page", { allowed: false, reason: "resource_scope_mismatch" }],
      ["content.delete", "post", { allowed: false, reason: "unconstrained_deny" }],
      ["foreign.only", "post", { allowed: false, reason: "no_grant" }],
    ] as const) {
      assert.deepEqual(await authorize({ deps: repos, principalId: "reader", permission, context: { workspaceId: "ws-a" } }, { entityType }), expected);
    }
    await repos.principalPolicies.save({ id: "pp-a", workspaceId: "ws-a", principalId: "reader", policyId: "policy-a" });
    await repos.principalRoles.save({ id: "pr-a", workspaceId: "ws-a", principalId: "someone-else", roleId: "role-a" });
    assert.deepEqual(await authorize({ deps: repos, principalId: "reader", permission: "content.read", context: { workspaceId: "ws-a" } }), { allowed: true, reason: "matched" }, "direct authority survives removal of the role path");
    await repos.principalPolicies.save({ id: "pp-a", workspaceId: "ws-a", principalId: "someone-else", policyId: "policy-a" });
    assert.deepEqual(await authorize({ deps: repos, principalId: "reader", permission: "content.read", context: { workspaceId: "ws-a" } }), { allowed: false, reason: "no_grant" });
  });
  registerDisabledCase({ current });
}

function registerDisabledCase({ current }: { current: Current }, _optional = {}): void {
  test("disabled and absent principals cannot exercise a persisted owner wildcard", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos, kernel } = fixture;
    await repos.policyPermissions.save({ id: "owner", workspaceId: "ws-a", policyId: "policy-a", permission: "*", resourceType: null, constraintJson: null });
    const request = { deps: repos, principalId: "reader", permission: "content.delete", context: { workspaceId: "ws-a" } };
    assert.deepEqual(await authorize(request), { allowed: true, reason: "owner_wildcard" });
    await kernel.execute(sql`UPDATE principals SET status = 'disabled', disabled_at = '2026-11-30T01:00:00.000Z' WHERE id = 'reader'`);
    assert.deepEqual(await authorize(request), { allowed: false, reason: "principal_disabled" });
    assert.deepEqual(await authorize({ ...request, principalId: "missing" }), { allowed: false, reason: "principal_disabled" });
    assert.deepEqual(await authorize({ ...request, context: { workspaceId: "ws-b" } }), { allowed: false, reason: "principal_disabled" });
  });
}

function registerVersionCase({ current }: { current: Current }, _optional = {}): void {
  test("role and policy compare-and-set edits advance once, preserve flags and reject stale versions atomically", async () => {
    const fixture = current();
    await populateRbac(fixture);
    for (const [repo, initial] of [
      [fixture.repos.roles, expectedRows({ workspaceId: "ws-a" }).roles[0]!],
      [fixture.repos.policies, expectedRows({ workspaceId: "ws-a" }).policies[0]!],
    ] as const) {
      const edited = { ...initial, name: "Renamed 日本語", isBuiltin: false, isFrozen: false, description: "Updated 🧭" };
      await repo.save(edited, { expectedVersion: 1 });
      const expected = "isFrozen" in initial
        ? { ...initial, name: edited.name, description: edited.description, version: 2 }
        : { ...initial, name: edited.name, version: 2 };
      assert.deepEqual(await repo.findById({ workspaceId: "ws-a", id: initial.id }), expected);
      const before = await snapshot({ kernel: fixture.kernel });
      await assert.rejects(repo.save({ ...edited, name: "stale" }, { expectedVersion: 1 }), RecordVersionConflictError);
      await assert.rejects(repo.save({ ...edited, workspaceId: "ws-b" }, { expectedVersion: 2 }), RecordVersionConflictError);
      assert.deepEqual(await snapshot({ kernel: fixture.kernel }), before);
    }
  });
}

function registerConstraintCases({ current }: { current: Current }, _optional = {}): void {
  test("workspace names are unique and real primary-key refusals leave every RBAC table intact", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos, kernel } = fixture;
    const expected = expectedRows({ workspaceId: "ws-a" });
    const before = await snapshot({ kernel });
    await assert.rejects(repos.roles.save({ ...expected.roles[0]!, id: "duplicate-role" }), /unique|duplicate|constraint/i);
    await assert.rejects(repos.policies.save({ ...expected.policies[0]!, id: "duplicate-policy" }), /unique|duplicate|constraint/i);
    for (const table of tables) {
      await assert.rejects(kernel.execute(sql`INSERT INTO ${sql.table(table)} SELECT * FROM ${sql.table(table)} WHERE workspace_id = 'ws-a'`), /unique|duplicate|constraint/i);
      assert.deepEqual(await snapshot({ kernel }), before);
    }
    await repos.roles.save({ ...expected.roles[0]!, id: "retry-role", name: "retry" });
    assert.equal((await repos.roles.findByName({ workspaceId: "ws-a", name: "retry" }))?.id, "retry-role");
  });
  registerDuplicateAssignmentCase({ current });
}

function registerDuplicateAssignmentCase({ current }: { current: Current }, _optional = {}): void {
  test("distinct assignment ids may repeat endpoints and detached references under the shipped schema", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos } = fixture;
    const expected = expectedRows({ workspaceId: "ws-a" });
    await repos.rolePolicies.save({ ...expected.rolePolicies[0]!, id: "rp-repeat" });
    await repos.principalRoles.save({ ...expected.principalRoles[0]!, id: "pr-repeat" });
    await repos.principalPolicies.save({ ...expected.principalPolicies[0]!, id: "pp-repeat" });
    await repos.policyPermissions.save({ ...expected.permissions[0]!, id: "grant-repeat" });
    for (const [read, rows, id] of [
      [() => repos.rolePolicies.listByRoleId({ workspaceId: "ws-a", roleId: "role-a" }), expected.rolePolicies, "rp-repeat"],
      [() => repos.principalRoles.listByPrincipalId({ workspaceId: "ws-a", principalId: "reader" }), expected.principalRoles, "pr-repeat"],
      [() => repos.principalPolicies.listByPrincipalId({ workspaceId: "ws-a", principalId: "reader" }), expected.principalPolicies, "pp-repeat"],
      [() => repos.policyPermissions.listByPolicyId({ workspaceId: "ws-a", policyId: "policy-a" }), expected.permissions, "grant-repeat"],
    ] as const) {
      assert.deepEqual((await read()).sort((a, b) => a.id.localeCompare(b.id)), [...rows, { ...rows[0]!, id }].sort((a, b) => a.id.localeCompare(b.id)));
    }
    // Current join tables have no parent FK or endpoint uniqueness. Pin this before considering a merge.
    await repos.rolePolicies.save({ id: "detached-rp", workspaceId: "ws-a", roleId: "absent-role", policyId: "absent-policy" });
    await repos.principalRoles.save({ id: "detached-pr", workspaceId: "ws-a", principalId: "absent-person", roleId: "absent-role" });
    await repos.principalPolicies.save({ id: "detached-pp", workspaceId: "ws-a", principalId: "absent-person", policyId: "absent-policy" });
    await repos.policyPermissions.save({ id: "detached-grant", workspaceId: "ws-a", policyId: "absent-policy", permission: "content.read", resourceType: null, constraintJson: null });
    assert.equal((await repos.rolePolicies.listByRoleId({ workspaceId: "ws-a", roleId: "absent-role" }))[0]?.id, "detached-rp");
    assert.equal((await repos.principalRoles.listByPrincipalId({ workspaceId: "ws-a", principalId: "absent-person" }))[0]?.id, "detached-pr");
    assert.equal((await repos.principalPolicies.listByPrincipalId({ workspaceId: "ws-a", principalId: "absent-person" }))[0]?.id, "detached-pp");
    assert.equal((await repos.policyPermissions.listByPolicyId({ workspaceId: "ws-a", policyId: "absent-policy" }))[0]?.id, "detached-grant");
  });
}

function registerDeletionCase({ current }: { current: Current }, _optional = {}): void {
  test("role and policy deletion has no implicit cascade and explicit grant purge is workspace scoped", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos, kernel } = fixture;
    const before = await snapshot({ kernel });
    for (const repo of [repos.roles, repos.policies]) {
      await repo.delete({ workspaceId: "missing", id: repo === repos.roles ? "role-a" : "policy-a" });
      await repo.delete({ workspaceId: "ws-a", id: "missing" });
    }
    assert.deepEqual(await snapshot({ kernel }), before);
    await repos.roles.delete({ workspaceId: "ws-a", id: "role-a" });
    await repos.policies.delete({ workspaceId: "ws-a", id: "policy-a" });
    const after = { ...before, roles: before.roles.filter(row => row.id !== "role-a"), policies: before.policies.filter(row => row.id !== "policy-a") };
    assert.deepEqual(await snapshot({ kernel }), after, "only parent rows are deleted by the current repository contract");
    await repos.policyPermissions.deleteByPolicyId({ workspaceId: "missing", policyId: "policy-a" });
    assert.deepEqual(await snapshot({ kernel }), after);
    await repos.policyPermissions.deleteByPolicyId({ workspaceId: "ws-a", policyId: "policy-a" });
    const purged = { ...after, policy_permissions: after.policy_permissions.filter(row => row.workspace_id !== "ws-a") };
    assert.deepEqual(await snapshot({ kernel }), purged);
    await repos.policyPermissions.deleteByPolicyId({ workspaceId: "ws-a", policyId: "policy-a" });
    assert.deepEqual(await snapshot({ kernel }), purged);
  });
}

function registerRollbackCase({ current }: { current: Current }, _optional = {}): void {
  test("a real uniqueness refusal rolls back nested writes across all six RBAC tables before retry", async () => {
    const fixture = current();
    await populateRbac(fixture);
    const { repos, kernel, transactions } = fixture;
    const before = await snapshot({ kernel });
    let reachedRefusal = false;
    const stage = async () => {
      await repos.roles.save({ ...expectedRows({ workspaceId: "ws-a" }).roles[0]!, name: "staged" }, { expectedVersion: 1 });
      await transactions.run({ workspaceId: "ws-a", execute: async () => {
        await repos.policies.save({ ...expectedRows({ workspaceId: "ws-a" }).policies[0]!, name: "staged" }, { expectedVersion: 1 });
        await repos.policyPermissions.save({ id: "staged-grant", workspaceId: "ws-a", policyId: "policy-a", permission: "content.write", resourceType: null, constraintJson: null });
        await repos.rolePolicies.save({ id: "staged-rp", workspaceId: "ws-a", roleId: "role-a", policyId: "policy-a" });
        await repos.principalRoles.save({ id: "staged-pr", workspaceId: "ws-a", principalId: "reader", roleId: "role-a" });
        await repos.principalPolicies.save({ id: "staged-pp", workspaceId: "ws-a", principalId: "reader", policyId: "policy-a" });
      } });
    };
    await assert.rejects(transactions.run({ workspaceId: "ws-a", execute: async () => {
      await stage();
      reachedRefusal = true;
      await kernel.execute(sql`INSERT INTO role_policies SELECT * FROM role_policies WHERE id = 'rp-a'`);
    } }), /unique|duplicate|constraint/i);
    assert.equal(reachedRefusal, true, "all six writes completed before the real engine refusal");
    assert.deepEqual(await snapshot({ kernel }), before);
    await transactions.run({ workspaceId: "ws-a", execute: stage });
    assert.equal((await repos.roles.findById({ workspaceId: "ws-a", id: "role-a" }))?.version, 2);
    assert.equal((await repos.policies.findById({ workspaceId: "ws-a", id: "policy-a" }))?.version, 2);
    for (const table of ["policy_permissions", "role_policies", "principal_roles", "principal_policies"] as const) {
      assert.equal((await snapshot({ kernel }))[table].length, before[table].length + 1);
    }
    assert.deepEqual(await authorize({ deps: repos, principalId: "reader", permission: "content.write", context: { workspaceId: "ws-a" } }), { allowed: true, reason: "matched" });
  });
}
