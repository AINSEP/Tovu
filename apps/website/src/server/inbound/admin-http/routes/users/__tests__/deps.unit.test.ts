import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { IdentityValidationError } from "@jini-ai/user-management";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { identityReposFrom, identityServiceDepsFrom } from "../deps.js";

type ServiceRouteDeps = Parameters<typeof identityServiceDepsFrom>[0];

function createDeps(
  _required: Record<string, never>,
  _optional: Record<string, never> = {},
): ServiceRouteDeps {
  // These distinct port identities test composition, not repository behavior. Omitted methods
  // fail loudly if an assembler starts performing storage work while constructing the bag.
  return portFake<ServiceRouteDeps>({
    transactions: {},
    principalRepo: {},
    userRepo: {},
    sessionRepo: {},
    roleRepo: {},
    policyRepo: {},
    policyPermissionRepo: {},
    rolePolicyRepo: {},
    principalRoleRepo: {},
    principalPolicyRepo: {},
    passwordHasher: {},
    clock: { nowIso: () => "2026-01-01T00:00:00.125Z" },
    idGen: {},
    tokens: {},
  });
}

function createRenameDeps(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const outbox = new InMemoryOutbox();
  const trashReads: Array<{ principalId: string }> = [];
  const deps: ServiceRouteDeps = {
    ...createDeps({}), outbox, ownerPrincipalId: Promise.resolve("seeded-owner"),
    idGen: { newId: () => "rename-event-7" },
    isInTrash: async (input) => { trashReads.push(input); return input.principalId === "trashed-user"; },
  };
  return { deps, outbox, trashReads };
}

test("identity dependency assemblers preserve every repository and transaction port", () => {
  const deps = createDeps({});
  const expected = {
    transactions: deps.transactions,
    principals: deps.principalRepo,
    users: deps.userRepo,
    sessions: deps.sessionRepo,
    roles: deps.roleRepo,
    policies: deps.policyRepo,
    policyPermissions: deps.policyPermissionRepo,
    rolePolicies: deps.rolePolicyRepo,
    principalRoles: deps.principalRoleRepo,
    principalPolicies: deps.principalPolicyRepo,
  };
  for (const actual of [identityReposFrom({ deps }), identityServiceDepsFrom(deps).repos]) {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
      assert.equal(actual[key], expected[key], `${key} must retain its injected port`);
    }
  }
});

test("identityServiceDepsFrom forwards credential ports and reads the injected clock on every call", () => {
  const deps = createDeps({});
  let nowIso = "2026-01-01T01:00:00.125+01:00";
  deps.clock = { nowIso: () => nowIso };
  const service = identityServiceDepsFrom(deps);

  assert.equal(service.hasher, deps.passwordHasher);
  assert.equal(service.tokens, deps.tokens);
  assert.equal(service.idGen, deps.idGen);
  assert.equal(service.clock.nowMs(), 1_767_225_600_125);
  nowIso = "2026-01-01T01:00:02.375+01:00";
  assert.equal(service.clock.nowMs(), 1_767_225_602_375);
});

test("identityServiceDepsFrom converts a UTC clock without consulting ambient time", () => {
  const service = identityServiceDepsFrom(createDeps({}));
  assert.equal(service.clock.nowMs(), 1_767_225_600_125);
});

test("identityServiceDepsFrom omits an unwired MFA store and preserves a supplied store", () => {
  const deps = createDeps({});
  const withoutMfa = identityServiceDepsFrom(deps);
  assert.equal(Object.hasOwn(withoutMfa, "mfaStore"), false);
  const mfaStore = portFake<NonNullable<ServiceRouteDeps["mfaStore"]>>({});
  const withMfa = identityServiceDepsFrom({ ...deps, mfaStore });
  assert.equal(withMfa.mfaStore, mfaStore);
});

for (const missing of ["outbox", "isInTrash", "ownerPrincipalId"] as const) {
  test(`identityServiceDepsFrom leaves username changes unavailable without ${missing}`, () => {
    const { deps, trashReads } = createRenameDeps({});
    delete deps[missing];
    assert.equal(identityServiceDepsFrom(deps).usernameChanges, undefined);
    assert.deepEqual(trashReads, []);
  });
}

test("identityServiceDepsFrom binds username protection, Trash checks and audit events to the host ports", async () => {
  const { deps, outbox, trashReads } = createRenameDeps({});
  const changes = identityServiceDepsFrom(deps).usernameChanges;
  assert.ok(changes, "complete host wiring must support username changes");
  assert.ok(changes.assertSupported, "the host must bind its seeded-owner protection");
  await assert.rejects(changes.assertSupported({ workspaceId: "ws-7", principalId: "seeded-owner" }), (error: unknown) => {
    assert.ok(error instanceof IdentityValidationError);
    assert.equal(error.message, "the seeded owner's username cannot be changed until a persistent owner identity is configured");
    return true;
  });
  await changes.assertSupported({ workspaceId: "ws-7", principalId: "other-user" });
  assert.equal(await changes.isInTrash({ workspaceId: "ws-7", principalId: "other-user" }), false);
  assert.equal(await changes.isInTrash({ workspaceId: "ws-7", principalId: "trashed-user" }), true);
  assert.deepEqual(trashReads, [{ principalId: "other-user" }, { principalId: "trashed-user" }]);
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: "2026-01-01T00:00:00.125Z" }), []);
  await changes.record({ workspaceId: "ws-7", principalId: "other-user", callerPrincipalId: "admin-7",
    previousUsername: "before", username: "after", occurredAt: "2026-01-01T00:00:00.125Z" });
  const rows = await outbox.claimPending({ batchSize: 10, nowIso: "2026-01-01T00:00:00.125Z" });
  assert.deepEqual(rows.map(row => row.event), [{
    id: "rename-event-7", name: "identity.user.username_changed", workspaceId: "ws-7",
    aggregateId: "other-user", actorId: "admin-7", occurredAt: "2026-01-01T00:00:00.125Z",
    payload: { principalId: "other-user", previousUsername: "before", username: "after" },
  }]);
});
