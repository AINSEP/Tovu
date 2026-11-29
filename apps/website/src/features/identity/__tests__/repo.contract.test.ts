import { keepStoredRevocation } from '#src/platform/db/keep-stored-revocation';
import { schemaErasedKernel } from '#src/platform/db/content-kernel';
import { assertVersionedWrite, RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { NodeSessionTokens } from "@jini-ai/user-management/server";
import { createTransactionalInMemoryIdentityRepos } from "@jini-ai/user-management/server";
import assert from "node:assert/strict";
import test from "node:test";

import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { authorize, InMemoryPolicyPermissionRepo, InMemoryPolicyRepo, InMemoryPrincipalPolicyRepo, InMemoryPrincipalRepo, InMemoryPrincipalRoleRepo, InMemoryRolePolicyRepo, InMemoryRoleRepo, InMemorySessionRepo, InMemoryUserRepo } from "@jini-ai/user-management/server";
import { authenticateApiKey } from "../api-key-binding.js";
import { InMemoryApiKeyRepo } from "@jini-ai/user-management/identity/repo.memory";
import type { ApiKeyRepoPort } from "@jini-ai/user-management/identity/api-key-types";
import { SqlPrincipalRepo, SqlUserRepo } from "@jini-ai/user-management/identity/repo";
import { SqlitePrincipalPolicyRepo, SqlitePrincipalRoleRepo, SqliteRolePolicyRepo } from "../repo.sqlite.js";
import { SqlApiKeyRepo, SqlSessionRepo } from "@jini-ai/user-management/identity/repo.authentication";
import { SqlPolicyPermissionRepo, SqlPolicyRepo, SqlRoleRepo } from "@jini-ai/user-management/identity/repo.authorization";
import type { PolicyPermissionRepoPort, PolicyRepoPort, PrincipalPolicyRepoPort, PrincipalRoleRepoPort, RolePolicyRepoPort, RoleRepoPort, SessionRepoPort } from "@jini-ai/user-management";
import type { PrincipalRepoPort, UserRepoPort } from "@jini-ai/core/contracts/site/user-management";

/**
 * @file Shared contract-test suite for the identity repo ports, run against both
 * `repo.memory.ts` and `repo.ts` (the one Kysely body, on SQLite and PGlite via `eachDialect`) — mirrors `src/members/__tests__/repo.contract.test.ts`'s
 * shape (that file's own header cites this exact convention).
 *
 * Nine of the ports (and their in-memory adapters) come from `@jini-ai/user-management`; the tenth,
 * `ApiKeyRepoPort` (SPEC-006 REQ-08), is declared and adapted in THIS repo — see
 * `identity/api-key-types.ts`. Both of its adapters are exercised by the same suite as the rest.
 */

const WS = "workspace-1";
const WS2 = "workspace-2";

function runPrincipalRepoSuite(adapterName: string, makeRepo: () => PrincipalRepoPort) {
  test(`[${adapterName}] PrincipalRepoPort: save + findById round-trips, save is upsert`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "p-1", workspaceId: WS, kind: "user", displayName: "Ada", status: "active", createdAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(await repo.findById({ workspaceId: WS2, id: "p-1" }), null);
    let found = await repo.findById({ workspaceId: WS, id: "p-1" });
    assert.equal(found?.displayName, "Ada");

    await repo.save({ id: "p-1", workspaceId: WS, kind: "user", displayName: "Ada Lovelace", status: "disabled", disabledAt: "2026-01-02T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z" });
    found = await repo.findById({ workspaceId: WS, id: "p-1" });
    assert.equal(found?.displayName, "Ada Lovelace");
    assert.equal(found?.status, "disabled");
    assert.equal(found?.disabledAt, "2026-01-02T00:00:00.000Z");
  });

  test(`[${adapterName}] PrincipalRepoPort: list scopes by workspace`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "p-1", workspaceId: WS, kind: "user", displayName: "A", status: "active", createdAt: "2026-01-01T00:00:00.000Z" });
    await repo.save({ id: "p-2", workspaceId: WS2, kind: "user", displayName: "B", status: "active", createdAt: "2026-01-01T00:00:00.000Z" });
    const rows = await repo.list({ workspaceId: WS });
    assert.deepEqual(rows.map((r) => r.id), ["p-1"]);
  });
}

function runUserRepoSuite(adapterName: string, makeRepo: () => UserRepoPort) {
  test(`[${adapterName}] UserRepoPort: login time survives an update and can be cleared`, async () => {
    const repo = makeRepo();
    const row = { principalId: "p-login", workspaceId: WS, username: "login-user", passwordHash: "h", email: "reader@example.test", lastLoginAt: "2026-01-03T00:00:00.000Z", version: 1 };
    await repo.save(row);
    assert.deepEqual(await repo.findByUsername({ workspaceId: WS, username: row.username }), row);
    assert.deepEqual(await repo.list({ workspaceId: WS }), [row]);
    await repo.save({ ...row, email: undefined, lastLoginAt: undefined });
    // Every write to an existing row advances its version, so an editor holding version 1 is now stale.
    assert.deepEqual(await repo.findByPrincipalId({ workspaceId: WS, principalId: row.principalId }), { ...row, email: undefined, lastLoginAt: undefined, version: 2 });
  });

  test(`[${adapterName}] UserRepoPort: recordLogin sets only lastLoginAt, never reverts a concurrent password change, and spares other users (B262)`, async () => {
    const repo = makeRepo();
    await repo.save({ principalId: "p-b262", workspaceId: WS, username: "b262", passwordHash: "old", version: 1 });
    await repo.save({ principalId: "p-other", workspaceId: WS, username: "other", passwordHash: "x", version: 1 });
    await repo.save({ principalId: "p-b262", workspaceId: WS, username: "b262", passwordHash: "reset", version: 1 }); // a reset commits after login's read
    await repo.recordLogin({ workspaceId: WS, principalId: "p-b262", lastLoginAt: "2026-02-01T00:00:00.000Z" });
    const row = await repo.findByPrincipalId({ workspaceId: WS, principalId: "p-b262" });
    assert.equal(row?.passwordHash, "reset");
    assert.equal(row?.lastLoginAt, "2026-02-01T00:00:00.000Z");
    assert.equal((await repo.findByPrincipalId({ workspaceId: WS, principalId: "p-other" }))?.lastLoginAt, undefined);
    await repo.recordLogin({ workspaceId: WS, principalId: "p-gone", lastLoginAt: "2026-02-01T00:00:00.000Z" });
    assert.equal(await repo.findByPrincipalId({ workspaceId: WS, principalId: "p-gone" }), null, "a missing row is a no-op, not an insert");
  });

  test(`[${adapterName}] UserRepoPort: save + findByPrincipalId/findByUsername round-trip, save is upsert`, async () => {
    const repo = makeRepo();
    await repo.save({ principalId: "p-1", workspaceId: WS, username: "ada", passwordHash: "h1", version: 1 });
    assert.equal((await repo.findByPrincipalId({ workspaceId: WS, principalId: "p-1" }))?.username, "ada");
    assert.equal((await repo.findByUsername({ workspaceId: WS, username: "ada" }))?.principalId, "p-1");

    assert.equal(await repo.findByPrincipalId({ workspaceId: WS2, principalId: "p-1" }), null);
    assert.equal(await repo.findByUsername({ workspaceId: WS2, username: "ada" }), null);
    await repo.save({ principalId: "p-1", workspaceId: WS, username: "ada", passwordHash: "h2", email: "a@b.co", version: 1 });
    const found = await repo.findByPrincipalId({ workspaceId: WS, principalId: "p-1" });
    assert.equal(found?.passwordHash, "h2");
    assert.equal(found?.email, "a@b.co");
  });

  test(`[${adapterName}] UserRepoPort: list scopes by workspace`, async () => {
    const repo = makeRepo();
    await repo.save({ principalId: "p-1", workspaceId: WS, username: "a", passwordHash: "h", version: 1 });
    await repo.save({ principalId: "p-2", workspaceId: WS2, username: "b", passwordHash: "h", version: 1 });
    assert.deepEqual((await repo.list({ workspaceId: WS })).map((r) => r.principalId), ["p-1"]);
  });
}

function runSessionRepoSuite(adapterName: string, makeRepo: () => SessionRepoPort) {
  test(`[${adapterName}] SessionRepoPort: client metadata survives save and is cleared by a later save without it; a revocation is never cleared`, async () => {
    const repo = makeRepo();
    const row = { id: "s-client", workspaceId: WS, principalId: "p-1", tokenHash: "client-hash", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-02-01T00:00:00.000Z", ip: "192.0.2.8", userAgent: "Coverage browser", revokedAt: "2026-01-05T00:00:00.000Z" };
    await repo.save(row);
    assert.deepEqual(await repo.findByTokenHash({ workspaceId: WS, tokenHash: row.tokenHash }), row);
    assert.deepEqual(await repo.listByPrincipalId({ workspaceId: WS, principalId: row.principalId }), [row]);
    const cleared = { ...row, ip: undefined, userAgent: undefined, revokedAt: undefined };
    await repo.save(cleared);
    // Revocation is one-way: the later save drops the client metadata but cannot restore the revoked session.
    // A dropped optional field reads back absent (SQL) or undefined (memory) — the same thing for an
    // optional property, so undefined-valued keys are dropped before the exact comparison.
    const { ip: _ip, userAgent: _userAgent, ...withoutClient } = row;
    const found = await repo.findById({ workspaceId: WS, id: row.id });
    assert.ok(found);
    assert.deepEqual(Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined)), withoutClient);
  });

  test(`[${adapterName}] SessionRepoPort: save + findById/findByTokenHash round-trip, revoke sets revokedAt`, async () => {
    const repo = makeRepo();
    await repo.save({
      id: "s-1",
      workspaceId: WS,
      principalId: "p-1",
      tokenHash: "hash-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-02-01T00:00:00.000Z",
    });
    assert.equal((await repo.findById({ workspaceId: WS, id: "s-1" }))?.tokenHash, "hash-1");
    assert.equal((await repo.findByTokenHash({ workspaceId: WS, tokenHash: "hash-1" }))?.id, "s-1");

    assert.equal(await repo.findById({ workspaceId: WS2, id: "s-1" }), null);
    assert.equal(await repo.findByTokenHash({ workspaceId: WS2, tokenHash: "hash-1" }), null);
    assert.equal((await repo.findByTokenHash({ workspaceId: WS, tokenHash: "hash-1" }))?.expiresAt, "2026-02-01T00:00:00.000Z");
    await repo.revoke({ workspaceId: WS, id: "s-1", revokedAt: "2026-01-05T00:00:00.000Z" });
    const found = await repo.findById({ workspaceId: WS, id: "s-1" });
    assert.equal(found?.revokedAt, "2026-01-05T00:00:00.000Z");
    assert.equal(found?.expiresAt, "2026-02-01T00:00:00.000Z");
  });

  test(`[${adapterName}] SessionRepoPort: listByPrincipalId (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "s-2", workspaceId: WS, principalId: "p-1", tokenHash: "h2", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" });
    await repo.save({ id: "s-3", workspaceId: WS, principalId: "p-1", tokenHash: "h3", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" });
    await repo.save({ id: "s-4", workspaceId: WS, principalId: "p-2", tokenHash: "h4", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" });
    const rows = await repo.listByPrincipalId({ workspaceId: WS, principalId: "p-1" });
    assert.deepEqual(rows.map((r) => r.id).sort(), ["s-2", "s-3"]);
  });
}

function runRoleRepoSuite(adapterName: string, makeRepo: () => RoleRepoPort) {
  test(`[${adapterName}] RoleRepoPort: save + findById/findByName round-trip`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "r-1", workspaceId: WS, name: "admin", isBuiltin: true, version: 1 });
    assert.equal((await repo.findById({ workspaceId: WS, id: "r-1" }))?.name, "admin");
    assert.equal((await repo.findByName({ workspaceId: WS, name: "admin" }))?.id, "r-1");
    assert.equal((await repo.findById({ workspaceId: WS, id: "r-1" }))?.isBuiltin, true);
    assert.equal(await repo.findById({ workspaceId: WS2, id: "r-1" }), null);
    assert.equal(await repo.findByName({ workspaceId: WS2, name: "admin" }), null);
  });

  test(`[${adapterName}] RoleRepoPort: list scopes by workspace`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "r-1", workspaceId: WS, name: "admin", isBuiltin: true, version: 1 });
    await repo.save({ id: "r-2", workspaceId: WS2, name: "admin", isBuiltin: true, version: 1 });
    assert.deepEqual((await repo.list({ workspaceId: WS })).map((r) => r.id), ["r-1"]);
  });

  test(`[${adapterName}] RoleRepoPort: delete removes the row, scoped by workspace (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "r-3", workspaceId: WS, name: "custom", isBuiltin: false, version: 1 });
    await repo.delete({ workspaceId: WS2, id: "r-3" });
    assert.equal((await repo.findById({ workspaceId: WS, id: "r-3" }))?.name, "custom");
    await repo.delete({ workspaceId: WS, id: "r-3" });
    assert.equal(await repo.findById({ workspaceId: WS, id: "r-3" }), null);
  });
}

function runPolicyRepoSuite(adapterName: string, makeRepo: () => PolicyRepoPort) {
  test(`[${adapterName}] PolicyRepoPort: save + findById/findByName round-trip`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pol-1", workspaceId: WS, name: "owner", description: "full access", isBuiltin: true, isFrozen: false, version: 1 });
    const found = await repo.findById({ workspaceId: WS, id: "pol-1" });
    assert.equal(await repo.findById({ workspaceId: WS2, id: "pol-1" }), null);
    assert.equal(await repo.findByName({ workspaceId: WS2, name: "owner" }), null);
    assert.equal(found?.name, "owner");
    assert.equal(found?.description, "full access");
    assert.equal(found?.isFrozen, false);
    assert.equal((await repo.findByName({ workspaceId: WS, name: "owner" }))?.id, "pol-1");
  });

  test(`[${adapterName}] PolicyRepoPort: delete removes the row, scoped by workspace (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pol-3", workspaceId: WS, name: "custom", isBuiltin: false, isFrozen: false, version: 1 });
    await repo.delete({ workspaceId: WS2, id: "pol-3" });
    assert.equal((await repo.findById({ workspaceId: WS, id: "pol-3" }))?.name, "custom");
    await repo.delete({ workspaceId: WS, id: "pol-3" });
    assert.equal(await repo.findById({ workspaceId: WS, id: "pol-3" }), null);
  });

  // Every other case in this suite passes a description and leaves isFrozen false -- neither
  // adapter's round-trip (undefined <-> NULL on the description column, true <-> 1 on isFrozen) had
  // ever been read back, only written.
  test(`[${adapterName}] PolicyRepoPort: a policy saved without a description round-trips as undefined, not a stored empty/null value`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pol-4", workspaceId: WS, name: "bare", isBuiltin: false, isFrozen: true, version: 1 });

    const byId = await repo.findById({ workspaceId: WS, id: "pol-4" });
    assert.equal(byId?.description, undefined);
    assert.equal(byId?.isFrozen, true);

    const byName = await repo.findByName({ workspaceId: WS, name: "bare" });
    assert.equal(byName?.description, undefined);

    const listed = await repo.list({ workspaceId: WS });
    assert.equal(listed.find((p) => p.id === "pol-4")?.description, undefined);
  });
}

function runPolicyPermissionRepoSuite(adapterName: string, makeRepo: () => PolicyPermissionRepoPort) {
  test(`[${adapterName}] policy permission reads and deletes isolate the same policy id in another workspace`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-ws-one", workspaceId: WS, policyId: "shared-policy-id", permission: "content.read" });
    await repo.save({ id: "pp-ws-two", workspaceId: WS2, policyId: "shared-policy-id", permission: "content.write" });
    assert.deepEqual((await repo.listByPolicyId({ workspaceId: WS, policyId: "shared-policy-id" })).map(row => row.id), ["pp-ws-one"]);
    assert.deepEqual((await repo.listByPolicyId({ workspaceId: WS2, policyId: "shared-policy-id" })).map(row => row.id), ["pp-ws-two"]);
    await repo.deleteByPolicyId({ workspaceId: WS, policyId: "shared-policy-id" });
    assert.deepEqual(await repo.listByPolicyId({ workspaceId: WS, policyId: "shared-policy-id" }), []);
    assert.deepEqual((await repo.listByPolicyId({ workspaceId: WS2, policyId: "shared-policy-id" })).map(row => row.id), ["pp-ws-two"]);
  });

  test(`[${adapterName}] constrained policy grants round-trip and stay fail-closed in authorization`, async () => {
    const repo = makeRepo();
    const row = { id: "pp-constrained", workspaceId: WS, policyId: "pol-constrained", permission: "content.write", resourceType: "post", constraintJson: '{"field":"title"}' };
    await repo.save(row);
    assert.deepEqual(await repo.listByPolicyId({ workspaceId: WS, policyId: row.policyId }), [row]);
    const principals = new InMemoryPrincipalRepo({});
    const principalPolicies = new InMemoryPrincipalPolicyRepo({});
    await principals.save({ id: "constrained-user", workspaceId: WS, kind: "user", displayName: "Limited", status: "active", createdAt: "2026-01-01T00:00:00.000Z" });
    await principalPolicies.save({ id: "constraint-link", workspaceId: WS, principalId: "constrained-user", policyId: row.policyId });
    const deps = { principals, principalPolicies, principalRoles: new InMemoryPrincipalRoleRepo({}), rolePolicies: new InMemoryRolePolicyRepo({}), policyPermissions: repo };
    for (const entityType of ["post", "page"]) {
      assert.deepEqual(await authorize({ deps, principalId: "constrained-user", permission: "content.write", context: { workspaceId: WS } }, { entityType }),
        { allowed: false, reason: "unconstrained_deny" });
    }
    await repo.save({ ...row, constraintJson: null });
    assert.deepEqual(await authorize({ deps, principalId: "constrained-user", permission: "content.write", context: { workspaceId: WS } }, { entityType: "post" }),
      { allowed: true, reason: "matched" });
  });

  test(`[${adapterName}] PolicyPermissionRepoPort: save + listByPolicyId`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-1", workspaceId: WS, policyId: "pol-1", permission: "content.read" });
    await repo.save({ id: "pp-2", workspaceId: WS, policyId: "pol-1", permission: "content.write" });
    await repo.save({ id: "pp-3", workspaceId: WS, policyId: "pol-2", permission: "content.read" });
    const rows = await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-1" });
    assert.deepEqual(rows.map((r) => r.permission).sort(), ["content.read", "content.write"]);
  });

  test(`[${adapterName}] PolicyPermissionRepoPort: deleteByPolicyId cascades only the target policy's own rows (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-4", workspaceId: WS, policyId: "pol-a", permission: "content.read" });
    await repo.save({ id: "pp-5", workspaceId: WS, policyId: "pol-a", permission: "content.write" });
    await repo.save({ id: "pp-6", workspaceId: WS, policyId: "pol-b", permission: "content.read" });
    await repo.deleteByPolicyId({ workspaceId: WS, policyId: "pol-a" });
    assert.deepEqual(await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-a" }), []);
    assert.equal((await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-b" })).length, 1, "a different policy's rows are untouched");
  });

  test(`[${adapterName}] PolicyPermissionRepoPort: delete removes exactly one row by id (OQ-10)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-7", workspaceId: WS, policyId: "pol-c", permission: "content.read" });
    await repo.save({ id: "pp-8", workspaceId: WS, policyId: "pol-c", permission: "content.write" });
    await repo.save({ id: "pp-9", workspaceId: WS, policyId: "pol-d", permission: "content.read" });

    await repo.delete({ workspaceId: WS, id: "pp-7" });

    assert.deepEqual(
      (await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-c" })).map((r) => r.permission),
      ["content.write"],
      "the policy's OTHER permission rows survive a single-row delete"
    );
    assert.equal(
      (await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-d" })).length,
      1,
      "a different policy's rows are untouched"
    );
  });

  test(`[${adapterName}] PolicyPermissionRepoPort: delete is a no-op for an unknown id (OQ-10)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-10", workspaceId: WS, policyId: "pol-e", permission: "content.read" });
    await repo.delete({ workspaceId: WS, id: "no-such-row" });
    assert.equal((await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-e" })).length, 1);
  });

  test(`[${adapterName}] PolicyPermissionRepoPort: delete is workspace-scoped (OQ-10)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-11", workspaceId: WS, policyId: "pol-f", permission: "content.read" });
    await repo.delete({ workspaceId: "some-other-workspace", id: "pp-11" });
    assert.equal(
      (await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-f" })).length,
      1,
      "a delete scoped to another workspace must not reach this workspace's row"
    );
  });
}

function runRolePolicyRepoSuite(adapterName: string, makeRepo: () => RolePolicyRepoPort) {
  test(`[${adapterName}] RolePolicyRepoPort: save + listByRoleId`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "rp-1", workspaceId: WS, roleId: "r-1", policyId: "pol-1" });
    assert.deepEqual((await repo.listByRoleId({ workspaceId: WS, roleId: "r-1" })).map((r) => r.policyId), ["pol-1"]);
  });

  test(`[${adapterName}] RolePolicyRepoPort: listByPolicyId (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "rp-2", workspaceId: WS, roleId: "r-a", policyId: "pol-x" });
    await repo.save({ id: "rp-3", workspaceId: WS, roleId: "r-b", policyId: "pol-x" });
    await repo.save({ id: "rp-4", workspaceId: WS, roleId: "r-c", policyId: "pol-y" });
    const rows = await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-x" });
    assert.deepEqual(rows.map((r) => r.roleId).sort(), ["r-a", "r-b"]);
  });
}

function runPrincipalRoleRepoSuite(adapterName: string, makeRepo: () => PrincipalRoleRepoPort) {
  test(`[${adapterName}] PrincipalRoleRepoPort: save + listByPrincipalId`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pr-1", workspaceId: WS, principalId: "p-1", roleId: "r-1" });
    assert.deepEqual((await repo.listByPrincipalId({ workspaceId: WS, principalId: "p-1" })).map((r) => r.roleId), ["r-1"]);
  });

  test(`[${adapterName}] PrincipalRoleRepoPort: listByRoleId (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pr-2", workspaceId: WS, principalId: "p-a", roleId: "r-x" });
    await repo.save({ id: "pr-3", workspaceId: WS, principalId: "p-b", roleId: "r-x" });
    await repo.save({ id: "pr-4", workspaceId: WS, principalId: "p-c", roleId: "r-y" });
    const rows = await repo.listByRoleId({ workspaceId: WS, roleId: "r-x" });
    assert.deepEqual(rows.map((r) => r.principalId).sort(), ["p-a", "p-b"]);
  });
}

function runPrincipalPolicyRepoSuite(adapterName: string, makeRepo: () => PrincipalPolicyRepoPort) {
  test(`[${adapterName}] PrincipalPolicyRepoPort: save + listByPrincipalId`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-1", workspaceId: WS, principalId: "p-1", policyId: "pol-1" });
    assert.deepEqual((await repo.listByPrincipalId({ workspaceId: WS, principalId: "p-1" })).map((r) => r.policyId), ["pol-1"]);
  });

  test(`[${adapterName}] PrincipalPolicyRepoPort: listByPolicyId (SPEC-006 0.6.0)`, async () => {
    const repo = makeRepo();
    await repo.save({ id: "pp-2", workspaceId: WS, principalId: "p-a", policyId: "pol-x" });
    await repo.save({ id: "pp-3", workspaceId: WS, principalId: "p-b", policyId: "pol-x" });
    await repo.save({ id: "pp-4", workspaceId: WS, principalId: "p-c", policyId: "pol-y" });
    const rows = await repo.listByPolicyId({ workspaceId: WS, policyId: "pol-x" });
    assert.deepEqual(rows.map((r) => r.principalId).sort(), ["p-a", "p-b"]);
  });
}

runPrincipalRepoSuite("InMemoryPrincipalRepo", () => new InMemoryPrincipalRepo({}));
for (const each of eachDialect({ tables: ["principals"], make: (kernel) => new SqlPrincipalRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'principals' }) })) {
  runPrincipalRepoSuite(`SqlPrincipalRepo [${each.name}]`, each.make);
}

runUserRepoSuite("InMemoryUserRepo", () => new InMemoryUserRepo({ assertVersionedWrite }));
for (const each of eachDialect({ tables: ["identity_users"], make: (kernel) => new SqlUserRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'identity_users', assertVersionedWrite }) })) {
  runUserRepoSuite(`SqlUserRepo [${each.name}]`, each.make);
}

runSessionRepoSuite("InMemorySessionRepo", () => new InMemorySessionRepo({}));
for (const each of eachDialect({ tables: ["sessions"], make: (kernel) => new SqlSessionRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'sessions', keepStoredRevocation: () => keepStoredRevocation({ table: "sessions" }) }) })) {
  runSessionRepoSuite(`SqlSessionRepo [${each.name}]`, each.make);
}

runRoleRepoSuite("InMemoryRoleRepo", () => new InMemoryRoleRepo({ assertVersionedWrite }));
for (const each of eachDialect({ tables: ["roles"], make: (kernel) => new SqlRoleRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'roles', assertVersionedWrite }) })) {
  runRoleRepoSuite(`SqlRoleRepo [${each.name}]`, each.make);
}

runPolicyRepoSuite("InMemoryPolicyRepo", () => new InMemoryPolicyRepo({ assertVersionedWrite }));
for (const each of eachDialect({ tables: ["policies"], make: (kernel) => new SqlPolicyRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'policies', assertVersionedWrite }) })) {
  runPolicyRepoSuite(`SqlPolicyRepo [${each.name}]`, each.make);
}

interface VersionedIdentityRepos { users: UserRepoPort; roles: RoleRepoPort; policies: PolicyRepoPort }
const isVersionConflict = (error: unknown) => error instanceof RecordVersionConflictError;

/**
 * Two people open the same editor at version 1. The repo's conditional write — not a read before
 * it — is what refuses the second save, so these run against every adapter and both SQL dialects.
 */
function runVersionedEditSuite(adapterName: string, makeRepos: () => VersionedIdentityRepos) {
  test(`[${adapterName}] the second edit from the same version is refused and the first edit remains`, async () => {
    const { users, roles, policies } = makeRepos();
    const role = { id: "r-cas", workspaceId: WS, name: "editors", isBuiltin: false, version: 1 };
    await roles.save(role);
    await roles.save({ ...role, name: "first" }, { expectedVersion: 1 });
    await assert.rejects(roles.save({ ...role, name: "second" }, { expectedVersion: 1 }), isVersionConflict);
    assert.deepEqual(await roles.findById({ workspaceId: WS, id: role.id }), { ...role, name: "first", version: 2 });

    const policy = { id: "pol-cas", workspaceId: WS, name: "content", description: "old", isBuiltin: false, isFrozen: false, version: 1 };
    await policies.save(policy);
    await policies.save({ ...policy, name: "first", description: "first copy" }, { expectedVersion: 1 });
    await assert.rejects(policies.save({ ...policy, name: "second", description: undefined }, { expectedVersion: 1 }), isVersionConflict);
    assert.deepEqual(await policies.findById({ workspaceId: WS, id: policy.id }), { ...policy, name: "first", description: "first copy", version: 2 });

    const user = { principalId: "p-cas", workspaceId: WS, username: "editor", email: "old@example.test", passwordHash: "h1", lastLoginAt: undefined, version: 1 };
    await users.save(user);
    await users.save({ ...user, username: "first" }, { expectedVersion: 1 });
    await assert.rejects(users.save({ ...user, username: "second", email: undefined }, { expectedVersion: 1 }), isVersionConflict);
    assert.deepEqual(await users.findByPrincipalId({ workspaceId: WS, principalId: user.principalId }), { ...user, username: "first", version: 2 });
  });

  test(`[${adapterName}] a stale basis for a missing record is refused and nothing is inserted`, async () => {
    const { users, roles, policies } = makeRepos();
    await assert.rejects(roles.save({ id: "r-gone", workspaceId: WS, name: "gone", isBuiltin: false, version: 1 }, { expectedVersion: 1 }), isVersionConflict);
    await assert.rejects(policies.save({ id: "pol-gone", workspaceId: WS, name: "gone", isBuiltin: false, isFrozen: false, version: 1 }, { expectedVersion: 1 }), isVersionConflict);
    await assert.rejects(users.save({ principalId: "p-gone", workspaceId: WS, username: "gone", passwordHash: "h", version: 1 }, { expectedVersion: 1 }), isVersionConflict);
    assert.equal(await roles.findById({ workspaceId: WS, id: "r-gone" }), null);
    assert.equal(await policies.findById({ workspaceId: WS, id: "pol-gone" }), null);
    assert.equal(await users.findByPrincipalId({ workspaceId: WS, principalId: "p-gone" }), null);
  });

  test(`[${adapterName}] a profile save never writes the editor's old login or password snapshot over newer values`, async () => {
    const { users } = makeRepos();
    const opened = { principalId: "p-snap", workspaceId: WS, username: "snap", email: undefined, passwordHash: "h-old", lastLoginAt: "2026-01-01T00:00:00.000Z", version: 1 };
    await users.save(opened);
    await users.recordLogin({ workspaceId: WS, principalId: opened.principalId, lastLoginAt: "2026-03-01T00:00:00.000Z" });
    await users.save({ ...opened, username: "renamed", passwordHash: "h-stale-snapshot" }, { expectedVersion: 1 });
    assert.deepEqual(await users.findByPrincipalId({ workspaceId: WS, principalId: opened.principalId }),
      { ...opened, username: "renamed", passwordHash: "h-old", lastLoginAt: "2026-03-01T00:00:00.000Z", version: 2 });
  });
}

runVersionedEditSuite("InMemory identity repos", () => ({
  users: new InMemoryUserRepo({ assertVersionedWrite }), roles: new InMemoryRoleRepo({ assertVersionedWrite }), policies: new InMemoryPolicyRepo({ assertVersionedWrite }),
}));
for (const each of eachDialect({ tables: ["identity_users", "roles", "policies"], make: (kernel) => ({
  users: new SqlUserRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'identity_users', assertVersionedWrite }), roles: new SqlRoleRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'roles', assertVersionedWrite }), policies: new SqlPolicyRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'policies', assertVersionedWrite }),
}) })) {
  runVersionedEditSuite(`Sql identity repos [${each.name}]`, each.make);
}

runPolicyPermissionRepoSuite("InMemoryPolicyPermissionRepo", () => new InMemoryPolicyPermissionRepo({}));
for (const each of eachDialect({ tables: ["policy_permissions"], make: (kernel) => new SqlPolicyPermissionRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'policy_permissions' }) })) {
  runPolicyPermissionRepoSuite(`SqlPolicyPermissionRepo [${each.name}]`, each.make);
}

runRolePolicyRepoSuite("InMemoryRolePolicyRepo", () => new InMemoryRolePolicyRepo({}));
for (const each of eachDialect({ tables: ["role_policies"], make: (kernel) => new SqliteRolePolicyRepo(kernel) })) {
  runRolePolicyRepoSuite(`SqlRolePolicyRepo [${each.name}]`, each.make);
}

runPrincipalRoleRepoSuite("InMemoryPrincipalRoleRepo", () => new InMemoryPrincipalRoleRepo({}));
for (const each of eachDialect({ tables: ["principal_roles"], make: (kernel) => new SqlitePrincipalRoleRepo(kernel) })) {
  runPrincipalRoleRepoSuite(`SqlPrincipalRoleRepo [${each.name}]`, each.make);
}

function runApiKeyRepoSuite(adapterName: string, makeRepo: () => ApiKeyRepoPort) {
  const row = {
    id: "ak-1",
    workspaceId: WS,
    principalId: "p-1",
    label: "runner",
    keyHash: "scrypt$16384$8$1$c2FsdA$ZGlnZXN0",
    prefix: "tovu_ak_0123456789ab",
    issuedPolicyId: "pol-frozen-1",
    expiresAt: "2026-01-04T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  test(`[${adapterName}] ApiKeyRepoPort: save + findById round-trips every field, save is upsert`, async () => {
    const repo = makeRepo();
    await repo.save(row);
    // Field-by-field rather than one `deepEqual`: the SQLite adapter materializes absent optional
    // columns as explicit `undefined` keys while the in-memory one simply omits them, which is a
    // difference in object shape, not in contract. The absent-column case is asserted below.
    const found = await repo.findById({ workspaceId: WS, id: "ak-1" });
    for (const [field, value] of Object.entries(row)) {
      assert.equal(found?.[field as keyof typeof row], value, `round-trips ${field}`);
    }

    // Revocation is an upsert of the same row, which is how `revokeApiKey` writes it.
    await repo.save({ ...row, revokedAt: "2026-01-03T00:00:00.000Z", lastUsedAt: "2026-01-02T00:00:00.000Z" });
    const revoked = await repo.findById({ workspaceId: WS, id: "ak-1" });
    assert.equal(revoked?.revokedAt, "2026-01-03T00:00:00.000Z");
    assert.equal(revoked?.lastUsedAt, "2026-01-02T00:00:00.000Z");
  });

  test(`[${adapterName}] ApiKeyRepoPort: findByPrefix is the verification lookup, and is workspace-scoped`, async () => {
    const repo = makeRepo();
    await repo.save(row);
    assert.equal((await repo.findByPrefix({ workspaceId: WS, prefix: row.prefix }))?.id, "ak-1");
    assert.equal((await repo.findByPrefix({ workspaceId: WS, prefix: row.prefix }))?.expiresAt, row.expiresAt);
    assert.equal(await repo.findByPrefix({ workspaceId: WS, prefix: "tovu_ak_ffffffffffff" }), null);
    // A key from another workspace must never resolve here — INV-01, composite (workspaceId, ...).
    assert.equal(await repo.findByPrefix({ workspaceId: WS2, prefix: row.prefix }), null);
    assert.equal(await repo.findById({ workspaceId: WS2, id: "ak-1" }), null);
  });

  test(`[${adapterName}] ApiKeyRepoPort: stale authentication writes cannot clear revocation`, async () => {
    const repo = makeRepo();
    await repo.save(row);
    const stale = await repo.findById({ workspaceId: WS, id: row.id });
    assert.ok(stale);
    const revokedAt = "2026-01-03T00:00:00.000Z";
    await repo.save({ ...stale, revokedAt });
    await repo.save({ ...stale, lastUsedAt: "2026-01-03T01:00:00.000Z" });
    const stored = await repo.findById({ workspaceId: WS, id: row.id });
    assert.equal(stored?.revokedAt, revokedAt);
    assert.equal(stored?.lastUsedAt, undefined);
    await repo.save({ ...stale, revokedAt: "2026-01-04T00:00:00.000Z" });
    assert.equal((await repo.findById({ workspaceId: WS, id: row.id }))?.revokedAt, revokedAt);
  });

  test(`[${adapterName}] ApiKeyRepoPort: listByPrincipalId scopes by principal and workspace`, async () => {
    const repo = makeRepo();
    await repo.save(row);
    await repo.save({ ...row, id: "ak-2", prefix: "tovu_ak_0123456789ac" });
    await repo.save({ ...row, id: "ak-3", prefix: "tovu_ak_0123456789ad", principalId: "p-2" });
    await repo.save({ ...row, id: "ak-4", prefix: "tovu_ak_0123456789ae", workspaceId: WS2 });

    const rows = await repo.listByPrincipalId({ workspaceId: WS, principalId: "p-1" });
    assert.deepEqual(rows.map((r) => r.id).sort(), ["ak-1", "ak-2"]);
    assert.deepEqual(rows.map((r) => r.expiresAt), [row.expiresAt, row.expiresAt]);
  });


  test(`[${adapterName}] expiry survives decoding and authentication refuses an expired otherwise-valid key`, async () => {
    const repo = makeRepo();
    const repos = createTransactionalInMemoryIdentityRepos({ repos: { principals: new InMemoryPrincipalRepo({}), users: new InMemoryUserRepo({ assertVersionedWrite }), sessions: new InMemorySessionRepo({}),
      roles: new InMemoryRoleRepo({ assertVersionedWrite }), policies: new InMemoryPolicyRepo({ assertVersionedWrite }), policyPermissions: new InMemoryPolicyPermissionRepo({}),
      rolePolicies: new InMemoryRolePolicyRepo({}), principalRoles: new InMemoryPrincipalRoleRepo({}), principalPolicies: new InMemoryPrincipalPolicyRepo({}) } });
    await repos.principals.save({ id: row.principalId, workspaceId: WS, kind: "api_key", displayName: "Runner", status: "active", createdAt: row.createdAt });
    await repo.save(row);
    const deps = { repos, tokens: new NodeSessionTokens({}), apiKeys: repo, clock: { nowIso: () => "2026-01-05T00:00:00.000Z", nowMs: () => Date.parse("2026-01-05T00:00:00.000Z") }, idGen: { newId: () => "unused" },
      hasher: { hash: async ({ password }: { password: string }) => password, verify: async ({ hash, password }: { hash: string; password: string }) => hash === password },
      secretHasher: { hash: async () => row.keyHash, verify: async ({ storedHash, secret }: { storedHash: string; secret: string }) => storedHash === row.keyHash && secret === "test-secret" } };
    const input = { workspaceId: WS, rawKey: `${row.prefix}.test-secret` };
    assert.equal(await authenticateApiKey({ deps, input }), null);
    assert.equal((await repo.findById({ workspaceId: WS, id: row.id }))?.lastUsedAt, undefined);
    await repo.save({ ...row, expiresAt: "2026-01-06T00:00:00.000Z" });
    const authenticated = await authenticateApiKey({ deps, input });
    assert.equal(authenticated?.apiKey.id, row.id);
    assert.equal(authenticated?.apiKey.expiresAt, "2026-01-06T00:00:00.000Z");
  });

  test(`[${adapterName}] ApiKeyRepoPort: optional columns round-trip as undefined, not null`, async () => {
    const repo = makeRepo();
    const bare = {
      id: "ak-bare",
      workspaceId: WS,
      principalId: "p-1",
      label: "bare",
      keyHash: "scrypt$16384$8$1$c2FsdA$ZGlnZXN0",
      prefix: "tovu_ak_bbbbbbbbbbbb",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await repo.save(bare);
    const found = await repo.findById({ workspaceId: WS, id: "ak-bare" });
    assert.equal(found?.issuedPolicyId, undefined);
    assert.equal(found?.lastUsedAt, undefined);
    assert.equal(found?.expiresAt, undefined);
    assert.equal(found?.revokedAt, undefined);
  });
}

runPrincipalPolicyRepoSuite("InMemoryPrincipalPolicyRepo", () => new InMemoryPrincipalPolicyRepo({}));
for (const each of eachDialect({ tables: ["principal_policies"], make: (kernel) => new SqlitePrincipalPolicyRepo(kernel) })) {
  runPrincipalPolicyRepoSuite(`SqlPrincipalPolicyRepo [${each.name}]`, each.make);
}

runApiKeyRepoSuite("InMemoryApiKeyRepo", () => new InMemoryApiKeyRepo());
for (const each of eachDialect({ tables: ["api_keys"], make: (kernel) => new SqlApiKeyRepo({ kernel: schemaErasedKernel({ store: kernel }), table: 'api_keys' }) })) {
  runApiKeyRepoSuite(`SqlApiKeyRepo [${each.name}]`, each.make);
}
