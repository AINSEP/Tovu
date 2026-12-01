import assert from "node:assert/strict";
import test from "node:test";
import { confirm, execute, plan } from "../../gateway.js";
import { InMemoryTokenStore } from "../../token.js";

import {
  buildConfirmOnlyHooks,
  buildGatewayDeps,
  buildOwnerOnlyInstanceAuthorize,
  planHashOf,
  resolveActorClassIdentity,
} from "../../composition.js";

/** Shared stateless ports; every build still creates its own token store. */
const dependencyPorts = {
  clock: { nowMs: () => Date.parse("2026-08-21T00:00:00.000Z") },
  idGen: { newId: () => "id-1" },
  authorize: async ({ principalId, workspaceId, permission }: { principalId: string; workspaceId: string; permission: string }) => {
    assert.equal(principalId, "user-1");
    assert.equal(workspaceId, "ws-1");
    assert.equal(["database.read", "database.migrate"].includes(permission), true);
    return { allowed: true, reason: "ok" };
  },
};

/**
 * @file Direct/isolated unit coverage for `composition.ts`'s composition-root primitives —
 * `buildOwnerOnlyInstanceAuthorize`, `buildGatewayDeps`, `planHashOf`,
 * `resolveActorClassIdentity`, and `buildConfirmOnlyHooks`. Every one of these is also exercised
 * transitively through `src/server`/`src/features/{database,recovery,taxonomy}` composition roots
 * and their route tests (out of this repo area's own test scope), but per this file's own
 * established pattern (`gateway.unit.test.ts`'s "Instance scope" section covers
 * `buildOwnerOnlyInstanceAuthorize` composed through the gateway; this file isolates the primitive
 * itself), each generic `core/gated-mutations`-owned primitive gets its own direct, isolated test
 * here too — independent of whatever a specific ceremony's route wiring happens to exercise.
 */

test("grants every permission to exactly the resolved owner principal", async () => {
  const authorizeInstance = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId: Promise.resolve("owner-1") });

  const result = await authorizeInstance({ principalId: "owner-1", permission: "database.migrate" });

  assert.deepEqual(result, { allowed: true, reason: "owner_wildcard" });
});

test("denies a non-owner principal, even a workspace-scoped admin holding the same permission string", async () => {
  const authorizeInstance = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId: Promise.resolve("owner-1") });

  const result = await authorizeInstance({ principalId: "workspace-admin-1", permission: "database.migrate" });

  assert.deepEqual(result, { allowed: false, reason: "not_instance_owner" });
});

test("is agnostic to the requested permission string — the owner is granted, and a non-owner is denied, regardless of which permission is asked for", async () => {
  const authorizeInstance = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId: Promise.resolve("owner-1") });

  const ownerResult = await authorizeInstance({ principalId: "owner-1", permission: "taxonomy.mergeTerm" });
  const otherResult = await authorizeInstance({ principalId: "someone-else", permission: "recovery.restore" });

  assert.equal(ownerResult.allowed, true);
  assert.equal(otherResult.allowed, false);
});

test("resolves ownerPrincipalId fresh on every call, matching identity.ownerPrincipalId's fire-and-forget promise shape", async () => {
  let resolveOwner!: (id: string) => void;
  const ownerPrincipalId = new Promise<string>((resolve) => {
    resolveOwner = resolve;
  });
  const authorizeInstance = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId });

  const pending = authorizeInstance({ principalId: "owner-1", permission: "database.migrate" });
  resolveOwner("owner-1");

  assert.deepEqual(await pending, { allowed: true, reason: "owner_wildcard" });
});

test("buildGatewayDeps passes clock/idGen/authorize through unchanged and attaches a fresh, empty token store", async () => {
  const { clock, idGen, authorize } = dependencyPorts;

  const deps = buildGatewayDeps({ clock, idGen, authorize });

  assert.equal(deps.clock, clock, "clock must be the same reference, not a copy");
  assert.equal(deps.idGen, idGen, "idGen must be the same reference, not a copy");
  assert.equal(deps.authorize, authorize, "authorize must be the same reference, not a copy");
  assert.equal(deps.authorizeInstance, undefined, "omitted authorizeInstance stays undefined");
  assert.equal(await deps.tokens.count(), 0, "a freshly built token store starts empty");
});

test("buildGatewayDeps passes authorizeInstance through when supplied", () => {
  const { clock, idGen, authorize } = dependencyPorts;
  const authorizeInstance = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId: Promise.resolve("owner-1") });

  const deps = buildGatewayDeps({ clock, idGen, authorize, authorizeInstance });

  assert.equal(deps.authorizeInstance, authorizeInstance);
});

test("composed gateway uses the injected token store, clock and ID generator through a complete ceremony", async () => {
  const tokens = new InMemoryTokenStore();
  const deps = buildGatewayDeps({ ...dependencyPorts, tokens });
  const mutations: unknown[] = [];
  const hooks = {
    domain: "database.migrate", readPermission: "database.read", mutatePermission: "database.migrate", scopeId: "ws-1",
    resolveActorClassIdentity,
    computePlan: async () => ({ planHash: "schema-v7", details: { migration: 7 } }),
    executeMutation: async (verified: unknown) => { mutations.push(verified); return { applied: 7 }; },
  };
  const actor = { principalId: "user-1", principalKind: "user" as const, hooks, deps };
  const preview = await plan(actor);
  assert.deepEqual(preview, { domain: "database.migrate", planId: "id-1", planHash: "schema-v7", details: { migration: 7 } });
  const token = await confirm({ ...actor, planId: preview.planId, planHash: preview.planHash });
  assert.equal(token.createdAt, "2026-08-21T00:00:00.000Z");
  assert.equal(token.expiresAt, "2026-08-21T00:10:00.000Z");
  assert.deepEqual(await tokens.findByToken({ token: token.confirmationToken }), token);
  assert.deepEqual(mutations, [], "planning and confirmation must not apply a migration");
  assert.deepEqual(await execute({ ...actor, confirmationToken: token.confirmationToken }), { applied: 7 });
  assert.deepEqual(mutations, [{ planHash: "schema-v7", details: { migration: 7 } }]);
  const redeemed = await tokens.findByToken({ token: token.confirmationToken });
  assert.ok(redeemed);
  assert.equal(redeemed.status, "redeemed");
  assert.equal(await tokens.count(), 1);
});

test("buildGatewayDeps builds an independent token store per call", async () => {
  const { clock, idGen, authorize } = dependencyPorts;

  const first = buildGatewayDeps({ clock, idGen, authorize });
  const second = buildGatewayDeps({ clock, idGen, authorize });
  await first.tokens.save({
    confirmationToken: "tok-1",
    domain: "database.migrate",
    planId: "plan-1",
    planHash: "hash-1",
    mintedAt: "2026-08-21T00:00:00.000Z",
    expiresAt: "2026-08-21T00:10:00.000Z",
    status: "minted",
    principalId: "user-1",
    scopeId: "instance",
  } as never);

  assert.equal(await first.tokens.count(), 1);
  assert.equal(await second.tokens.count(), 0, "the second call's store must not share state with the first");
});

test("planHashOf is a deterministic sha256 hex digest of the JSON-stable details object", () => {
  const details = { entityType: "post", entityId: "post-1", fields: ["title", "slug"] };

  const hash = planHashOf({ details: details });

  assert.equal(hash, "082b7f7757490eadda6039582c61ce457c9439967c69a448ce17c7b078a0e1c8");
  assert.equal(hash.length, 64, "sha256 hex digest is always 64 characters");
});

test("planHashOf produces the same hash for the same details object called twice (re-derivation for PLAN_STALE checks)", () => {
  const details = { a: 1, b: 2 };

  assert.equal(planHashOf({ details: details }), planHashOf({ details: { a: 1, b: 2 } }));
});

test("planHashOf produces a different hash when the details object differs", () => {
  assert.notEqual(planHashOf({ details: { a: 1 } }), planHashOf({ details: { a: 2 } }));
});

test("resolveActorClassIdentity returns principalId unconditionally, regardless of principalKind", async () => {
  assert.equal(
    await resolveActorClassIdentity({ principalId: "user-1", principalKind: "user" }),
    "user-1"
  );
  assert.equal(
    await resolveActorClassIdentity({ principalId: "agent-1", principalKind: "agent" }),
    "agent-1"
  );
  assert.equal(
    await resolveActorClassIdentity({ principalId: "key-1", principalKind: "api_key" }),
    "key-1"
  );
});

test("buildConfirmOnlyHooks passes domain/permissions/scopeId through and defaults scopeKind to undefined", () => {
  const hooks = buildConfirmOnlyHooks({
    domain: "database.migrate",
    readPermission: "database.migrate.read",
    mutatePermission: "database.migrate",
    scopeId: "instance",
  });

  assert.equal(hooks.domain, "database.migrate");
  assert.equal(hooks.readPermission, "database.migrate.read");
  assert.equal(hooks.mutatePermission, "database.migrate");
  assert.equal(hooks.scopeId, "instance");
  assert.equal(hooks.scopeKind, undefined);
  assert.equal(hooks.resolveActorClassIdentity, resolveActorClassIdentity);
});

test("buildConfirmOnlyHooks passes scopeKind through when supplied", () => {
  const hooks = buildConfirmOnlyHooks({
    domain: "recovery.restore",
    readPermission: "recovery.restore.read",
    mutatePermission: "recovery.restore",
    scopeId: "instance",
    scopeKind: "instance",
  });

  assert.equal(hooks.scopeKind, "instance");
});

test("buildConfirmOnlyHooks's computePlan throws a tripwire error if gateway.ts ever calls it", async () => {
  const hooks = buildConfirmOnlyHooks({
    domain: "taxonomy.mergeTerm",
    readPermission: "taxonomy.read",
    mutatePermission: "taxonomy.mergeTerm",
    scopeId: "ws-1",
  });

  await assert.rejects(() => hooks.computePlan({}), {
    message: "computePlan is not invoked by gateway.ts's confirm() — this hooks object is confirm-only",
  });
});

test("buildConfirmOnlyHooks's executeMutation throws a tripwire error if gateway.ts ever calls it", async () => {
  const hooks = buildConfirmOnlyHooks({
    domain: "taxonomy.mergeTerm",
    readPermission: "taxonomy.read",
    mutatePermission: "taxonomy.mergeTerm",
    scopeId: "ws-1",
  });

  await assert.rejects(() => hooks.executeMutation({ planHash: "plan-hash", details: null }), {
    message: "executeMutation is not invoked by gateway.ts's confirm() — this hooks object is confirm-only",
  });
});

test("an absent owner fails closed even when the caller identity is also absent", async () => {
  for (const owner of [null, undefined, ""] as const) {
    const authorize = buildOwnerOnlyInstanceAuthorize({ ownerPrincipalId: Promise.resolve(owner) as Promise<string> });
    for (const principalId of ["", undefined] as const) {
      assert.deepEqual(await authorize({ principalId: principalId as string, permission: "database.migrate" }),
        { allowed: false, reason: "not_instance_owner" }, `owner=${String(owner)}, caller=${String(principalId)}`);
    }
  }
});

test("a changed owner promise is resolved on the next authorization call", async () => {
  const params = { ownerPrincipalId: Promise.resolve("owner-1") };
  const authorize = buildOwnerOnlyInstanceAuthorize(params);
  assert.equal((await authorize({ principalId: "owner-1", permission: "database.migrate" })).allowed, true);
  params.ownerPrincipalId = Promise.resolve("owner-2");
  assert.equal((await authorize({ principalId: "owner-1", permission: "database.migrate" })).allowed, false);
  assert.equal((await authorize({ principalId: "owner-2", permission: "database.migrate" })).allowed, true);
});
