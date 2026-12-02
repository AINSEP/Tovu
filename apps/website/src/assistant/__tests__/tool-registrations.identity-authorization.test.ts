import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { ALL_CHAT_DELETE_TOOLS } from "../permanent-delete-tool-gate.js";
import { withChatDeleteGrant } from "./fixtures/chat-delete-grant.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

/** `seedIdentity` requires an explicit owner password: `@jini-ai/cms` supplies no default,
 * so the host (or a test) always states the credential it is seeding. */
const SEED_OWNER_PASSWORD = "seed-owner-pw";

import type { SurfaceEmitter, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";

import { GrantExceedsIssuerError, IdentityForbiddenError } from "@jini-ai/user-management";
import type { IdentityRepos } from "@jini-ai/core/contracts/site/user-management";
import { identityAgentToolCatalog, InMemoryPolicyPermissionRepo, InMemoryPolicyRepo, InMemoryPrincipalPolicyRepo, InMemoryPrincipalRepo, InMemoryPrincipalRoleRepo, InMemoryRolePolicyRepo, InMemoryRoleRepo, InMemorySessionRepo, InMemoryUserRepo, seedIdentity } from "@jini-ai/user-management/server";
import { Argon2PasswordHasher, loadArgon2Binding, createTransactionalInMemoryIdentityRepos, NodeSessionTokens } from "@jini-ai/user-management/server";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeIdentityTools } from "../../features/identity/tool-registrations.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeIdentityTools() });

/**
 * @file The ADR-021 half of the identity tool wiring — the sibling of
 * `tool-registrations.identity-contracts.test.ts`, and the identity counterpart of
 * `tool-registrations.authorization.test.ts`.
 *
 * Identity is the escalation-dense domain, so this file is built on the REAL in-memory identity
 * repos and a REAL `seedIdentity()` rather than a hand-written fake `authorize`. That matters: the
 * gate under test is the actual `authorize()` walking real principal -> role -> policy ->
 * permission rows, and the INV-07 grant clamp is the actual clamp resolving the caller's real
 * effective permissions. A stubbed `authorize` returning `{allowed:false}` would prove only that
 * the handler forwards a boolean.
 *
 * What is pinned:
 * 1. every wired tool refuses a caller holding NO permissions, and writes nothing when it refuses;
 * 2. every wired tool ACCEPTS a caller holding exactly the permission its catalog entry declares —
 *    derived from the catalog, so a tool whose declared permission is not the one its service
 *    function checks fails here rather than being documented wrongly;
 * 3. the OR gates are genuinely ORs (each half alone suffices), which is what `orPermission`
 *    claims;
 * 4. the INV-07 clamp survives the tool path: an agent acting for a non-owner cannot assign the
 *    built-in `owner` role, i.e. cannot use a tool to exceed its own caller;
 * 5. the deliberate omissions (`resetUserPassword`, every policy transition) are still omissions.
 */

const WORKSPACE_ID = "workspace-tools";
/** Real argon2id at test-only cost params — the hasher is exercised, not mocked (mirrors `identity/__tests__/grant-service.test.ts`). */
const HASHER = new Argon2PasswordHasher({ loadBinding: loadArgon2Binding }, { memoryCost: 8, timeCost: 1, parallelism: 1 });

function counterIdGen() {
  let n = 0;
  return { newId: () => `id-${++n}` };
}

interface Harness {
  deps: RegistryDepsWithoutLimiter;
  repos: IdentityRepos;
  ownerPrincipalId: string;
}

/** A seeded workspace (owner + the four built-in roles/policies) exposed as a `RouteDeps` stand-in. */
async function buildHarness(): Promise<Harness> {
  const repos: IdentityRepos = createTransactionalInMemoryIdentityRepos({ repos: {
    principals: new InMemoryPrincipalRepo({}),
    users: new InMemoryUserRepo({ assertVersionedWrite }),
    sessions: new InMemorySessionRepo({}),
    roles: new InMemoryRoleRepo({ assertVersionedWrite }),
    policies: new InMemoryPolicyRepo({ assertVersionedWrite }),
    policyPermissions: new InMemoryPolicyPermissionRepo({}),
    rolePolicies: new InMemoryRolePolicyRepo({}),
    principalRoles: new InMemoryPrincipalRoleRepo({}),
    principalPolicies: new InMemoryPrincipalPolicyRepo({}),
  } });
  const idGen = counterIdGen();
  const clock = { nowMs: () => Date.parse("2026-07-29T00:00:00.000Z"), nowIso: () => "2026-07-29T00:00:00.000Z" };

  const { ownerPrincipalId } = await seedIdentity({
    deps: { repos, hasher: HASHER, clock, idGen },
    input: { workspaceId: WORKSPACE_ID, ownerPassword: SEED_OWNER_PASSWORD, ownerUsername: "admin" },
  });

  const deps = {
    workspaceId: WORKSPACE_ID,
    clock,
    idGen,
    passwordHasher: HASHER,
    transactions: repos.transactions,
    tokens: new NodeSessionTokens({}),
    ownerPrincipalId: Promise.resolve(ownerPrincipalId),
    principalRepo: repos.principals,
    userRepo: repos.users,
    sessionRepo: repos.sessions,
    roleRepo: repos.roles,
    policyRepo: repos.policies,
    policyPermissionRepo: repos.policyPermissions,
    rolePolicyRepo: repos.rolePolicies,
    principalRoleRepo: repos.principalRoles,
    principalPolicyRepo: repos.principalPolicies,
    isInTrash: async () => false,
    outbox: { enqueue: async () => {} },
  } as unknown as RegistryDepsWithoutLimiter;

  return { deps, repos, ownerPrincipalId };
}

/** Mint a bare human principal with no grants at all. */
async function addPrincipal(repos: IdentityRepos, id: string): Promise<string> {
  await repos.principals.save({
    id,
    workspaceId: WORKSPACE_ID,
    kind: "user",
    displayName: id,
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  await repos.users.save({ principalId: id, workspaceId: WORKSPACE_ID, username: id, passwordHash: "hash", version: 1 });
  return id;
}

/**
 * Give `principalId` exactly `permissions`, unconstrained, via a fresh non-built-in policy attached
 * directly. Written through the repos rather than through `createPolicy`/`attachPolicy` because
 * those transitions are themselves gated — this is test setup, not a transition under test.
 */
async function grant(repos: IdentityRepos, principalId: string, permissions: readonly string[]): Promise<void> {
  const policyId = `policy-for-${principalId}-${permissions.join("-")}`;
  await repos.policies.save({ id: policyId, workspaceId: WORKSPACE_ID, name: policyId, isBuiltin: false, isFrozen: false, version: 1 });
  for (const permission of permissions) {
    await repos.policyPermissions.save({
      id: `pp-${policyId}-${permission}`,
      workspaceId: WORKSPACE_ID,
      policyId,
      permission,
      resourceType: null,
      constraintJson: null,
    });
  }
  await repos.principalPolicies.save({ id: `pa-${policyId}`, workspaceId: WORKSPACE_ID, principalId, policyId });
}


/** One store for every registration built here, so {@link autoAnswer} can answer its dialogs. */
const SURFACE_EXCHANGES = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

/**
 * Answers every dialog a call raises the way a human saying yes would — Confirm, or, for
 * `identity_user_create`'s form, the typed password. The gates themselves are certified by
 * `features/identity/__tests__/tool-registrations.human-confirm.test.ts`.
 */
const autoAnswer: SurfaceEmitter = async (emission) => {
  const html = (emission.payload as { resource: UIResource }).resource.resource.text;
  const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))![1]!;
  SURFACE_EXCHANGES.deliver({ exchangeId, principalId: CURRENT_CALLER.id, params: { decision: "confirm", password: "pw-valid-1234" } });
};

/** The principal of the call in flight — `deliver` must name the one that opened the exchange. */
const CURRENT_CALLER = { id: "" };

function executionContext(principalId: string, input: Record<string, unknown>): [ToolExecutionContext, { emitSurface: SurfaceEmitter }] {
  CURRENT_CALLER.id = principalId;
  return [{ executionId: "exec-1", principal: { id: principalId }, run: { id: "run-1" }, input, signal: new AbortController().signal }, { emitSurface: autoAnswer }];
}

const IDENTITY_TOOL_IDS: ReadonlySet<string> = new Set(identityAgentToolCatalog.map((tool) => tool.name));

function identityRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: withChatDeleteGrant({ deps }) }), { surfaces: { surfaceExchanges: SURFACE_EXCHANGES }, options: { contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } })
      .filter(
        (registration) =>
          IDENTITY_TOOL_IDS.has(registration.descriptor.id) || Object.values(IDENTITY_COLLAPSED_ID).includes(registration.descriptor.id),
      )
      .map((registration) => [registration.descriptor.id, registration]),
  );
}

// identity_user_list/identity_role_list/identity_policy_list (2026-09-08) each collapse into their
// own content_read.identity_* card (assistant/content-read-tool.ts) — a 1:1 id swap, not a merge
// (identity has no get-by-id tool for any of the three). `TOOL_INPUTS`/`declaredPermissions` below
// stay keyed by the OLD id (that is where identityAgentToolCatalog's own permission declaration
// still lives, and the collapsed card copies it verbatim) — only the id actually CALLED changes.
const IDENTITY_COLLAPSED_ID: Readonly<Record<string, string>> = {
  identity_user_list: "content_read.identity_user",
  identity_role_list: "content_read.identity_role",
  identity_policy_list: "content_read.identity_policy",
};

function identityWiredId(toolId: string): string {
  return IDENTITY_COLLAPSED_ID[toolId] ?? toolId;
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = identityRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/** The permission set a tool's catalog entry declares — both halves when the gate is an OR. */
function declaredPermissions(toolId: string): string[] {
  const entry = identityAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for wired tool '${toolId}'`);
  return entry.authorization.orPermission ? [entry.authorization.permission, entry.authorization.orPermission] : [entry.authorization.permission];
}

/**
 * Minimal input that gets each tool past its own argument parsing and into the gate.
 *
 * Targets are seeded by `seedTargets` below so the call reaches the permission check with real
 * rows behind it — a not-found target would short-circuit before the gate on some transitions and
 * make a "refused" assertion prove nothing.
 */
// expectedVersion: identity edits save against the read version (Jini p10-s2); the seeded target is v1.
const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  identity_user_list: {},
  identity_role_list: {},
  identity_policy_list: {},
  identity_user_create: { username: "newcomer" },
  identity_user_update_email: { principalId: "target-principal", email: "a@b.test", expectedVersion: 1 },
  identity_user_change_username: { principalId: "target-principal", username: "renamed-target", expectedVersion: 1 },
  identity_user_disable: { principalId: "target-principal" },
  identity_user_enable: { principalId: "target-principal" },
  identity_role_create: { name: "Custom Role" },
  identity_role_assign: { principalId: "target-principal", roleId: "target-role" },
  identity_role_rename: { roleId: "target-role", name: "Renamed", expectedVersion: 1 },
  identity_role_delete: { roleId: "target-role" },
  identity_policy_create: { name: "Custom Policy" },
  identity_policy_update: { policyId: "target-policy", name: "Renamed Policy", expectedVersion: 1 },
  identity_policy_delete: { policyId: "target-policy" },
  identity_policy_attach: { principalId: "target-principal", policyId: "target-policy" },
};

/** Seed the target principal, a custom role, and a custom policy the fixtures reference. */
async function seedTargets(repos: IdentityRepos): Promise<void> {
  await addPrincipal(repos, "target-principal");
  await repos.sessions.save({
    id: "target-session", workspaceId: WORKSPACE_ID, principalId: "target-principal",
    tokenHash: "target-token-hash", createdAt: "2026-07-29T00:00:00.000Z", expiresAt: "2026-07-30T00:00:00.000Z",
  });
  await repos.roles.save({ id: "target-role", workspaceId: WORKSPACE_ID, name: "Target Role", isBuiltin: false, version: 1 });
  await repos.policies.save({ id: "target-policy", workspaceId: WORKSPACE_ID, name: "Target Policy", isBuiltin: false, isFrozen: false, version: 1 });
}

/** A cheap durable-state fingerprint: every table these tools can write. */
async function stateFingerprint(repos: IdentityRepos): Promise<string> {
  const principals = await repos.principals.list({ workspaceId: WORKSPACE_ID });
  const roles = await repos.roles.list({ workspaceId: WORKSPACE_ID });
  const policies = await repos.policies.list({ workspaceId: WORKSPACE_ID });
  const assignments = await Promise.all(principals.map((p) => repos.principalRoles.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: p.id })));
  const attachments = await Promise.all(principals.map((p) => repos.principalPolicies.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: p.id })));
  const users = await Promise.all(principals.map((p) => repos.users.findByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: p.id })));
  const sessions = await Promise.all(principals.map((p) => repos.sessions.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: p.id })));
  return JSON.stringify({ principals, roles, policies, assignments, attachments, users, sessions });
}

/** Enable must start from disabled so a no-op cannot masquerade as success. */
async function prepareSuccessTarget(repos: IdentityRepos, toolId: string): Promise<void> {
  if (toolId !== "identity_user_enable") return;
  const target = await repos.principals.findById({ workspaceId: WORKSPACE_ID, id: "target-principal" });
  assert.ok(target);
  await repos.principals.save({ ...target, status: "disabled", disabledAt: "2026-07-28T00:00:00.000Z" });
}

/** These fixtures are valid, unreferenced custom targets with no permissions to trigger the grant clamp. */
async function assertSuccessfulResult(repos: IdentityRepos, toolId: string, result: unknown, { emailPrincipalId = "target-principal" }: { emailPrincipalId?: string } = {}): Promise<void> {
  const scope = { workspaceId: WORKSPACE_ID };
  const out = result as {
    created: boolean;
    user: { principalId: string; username: string; email?: string; status: string };
    users: Array<{ principalId: string }>;
    role: { id: string; name: string };
    roles: Array<{ id: string }>;
    policy: { id: string; name: string };
    policies: Array<{ id: string }>;
    deleted: { roleId?: string; policyId?: string };
    assigned: { principalId: string; roleId: string };
    attached: { principalId: string; policyId: string };
  };
  assert.ok(out, `${toolId} must return a result`);
  switch (toolId) {
    case "identity_user_list":
      assert.ok(out.users.some((user: { principalId: string }) => user.principalId === "target-principal"));
      break;
    case "identity_role_list":
      assert.ok(out.roles.some((role: { id: string }) => role.id === "target-role"));
      break;
    case "identity_policy_list":
      assert.ok(out.policies.some((policy: { id: string }) => policy.id === "target-policy"));
      break;
    case "identity_user_create": {
      assert.equal(out.created, true);
      assert.equal(out.user.username, "newcomer");
      const stored = await repos.users.findByPrincipalId({ ...scope, principalId: out.user.principalId });
      assert.equal(stored?.username, "newcomer");
      assert.equal((await repos.principals.findById({ ...scope, id: out.user.principalId }))?.status, "active");
      break;
    }
    case "identity_user_update_email":
      assert.equal(out.user.principalId, emailPrincipalId);
      assert.equal(out.user.email, "a@b.test");
      assert.equal((await repos.users.findByPrincipalId({ ...scope, principalId: emailPrincipalId }))?.email, "a@b.test");
      break;
    case "identity_user_change_username":
      assert.equal(out.user.principalId, "target-principal");
      assert.equal(out.user.username, "renamed-target");
      assert.equal((await repos.users.findByPrincipalId({ ...scope, principalId: "target-principal" }))?.username, "renamed-target");
      break;
    case "identity_user_disable":
    case "identity_user_enable": {
      const status = toolId === "identity_user_disable" ? "disabled" : "active";
      assert.equal(out.user.status, status);
      assert.equal((await repos.principals.findById({ ...scope, id: "target-principal" }))?.status, status);
      break;
    }
    case "identity_role_create":
    case "identity_role_rename": {
      const name = toolId === "identity_role_create" ? "Custom Role" : "Renamed";
      assert.equal(out.role.name, name);
      assert.equal((await repos.roles.findById({ ...scope, id: out.role.id }))?.name, name);
      break;
    }
    case "identity_policy_create":
    case "identity_policy_update": {
      const name = toolId === "identity_policy_create" ? "Custom Policy" : "Renamed Policy";
      assert.equal(out.policy.name, name);
      assert.equal((await repos.policies.findById({ ...scope, id: out.policy.id }))?.name, name);
      break;
    }
    case "identity_role_delete":
      assert.deepEqual(out.deleted, { roleId: "target-role" });
      assert.equal(await repos.roles.findById({ ...scope, id: "target-role" }), null);
      break;
    case "identity_policy_delete":
      assert.deepEqual(out.deleted, { policyId: "target-policy" });
      assert.equal(await repos.policies.findById({ ...scope, id: "target-policy" }), null);
      break;
    case "identity_role_assign":
      assert.deepEqual(out.assigned, { principalId: "target-principal", roleId: "target-role" });
      assert.deepEqual((await repos.principalRoles.listByPrincipalId({ ...scope, principalId: "target-principal" })).map((row) => row.roleId), ["target-role"]);
      break;
    case "identity_policy_attach":
      assert.deepEqual(out.attached, { principalId: "target-principal", policyId: "target-policy" });
      assert.deepEqual((await repos.principalPolicies.listByPrincipalId({ ...scope, principalId: "target-principal" })).map((row) => row.policyId), ["target-policy"]);
      break;
    default:
      assert.fail(`missing success assertion for ${toolId}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Coverage — a newly wired tool cannot silently skip this file
// ---------------------------------------------------------------------------

test("every wired identity tool has an input fixture here — wiring one without adding it fails rather than going untested", async () => {
  const { deps } = await buildHarness();
  const wiredIds = [...identityRegistrations(deps).keys()].sort();

  assert.deepEqual(wiredIds, Object.keys(TOOL_INPUTS).map(identityWiredId).sort());
  assert.deepEqual(
    wiredIds,
    identityAgentToolCatalog.map((tool) => identityWiredId(tool.name)).sort(),
    "every catalog entry must be wired (under its collapsed id where one applies), and nothing else",
  );
  assert.equal(wiredIds.length, 16);
});

// ---------------------------------------------------------------------------
// 2. A caller with no permissions is refused, and nothing is written
// ---------------------------------------------------------------------------

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: a principal holding NO permissions is refused`, async () => {
    const { deps, repos } = await buildHarness();
    await seedTargets(repos);
    const caller = await addPrincipal(repos, "ungranted-caller");

    await assert.rejects(
      () => wired(deps, identityWiredId(toolId)).handler(...executionContext(caller, TOOL_INPUTS[toolId])),
      (error: unknown) => {
        assert.ok(error instanceof IdentityForbiddenError, `expected IdentityForbiddenError, got ${String(error)}`);
        assert.match((error as Error).message, new RegExp(caller));
        return true;
      },
    );
  });

  test(`${toolId}: the refusal happens before any durable write`, async () => {
    const { deps, repos } = await buildHarness();
    await seedTargets(repos);
    const caller = await addPrincipal(repos, "ungranted-caller");

    const before = await stateFingerprint(repos);
    await wired(deps, identityWiredId(toolId))
      .handler(...executionContext(caller, TOOL_INPUTS[toolId]))
      .catch(() => undefined);

    assert.equal(await stateFingerprint(repos), before, "the permission gate must run ahead of every durable effect, not alongside it");
  });

  test(`${toolId}: a principal holding exactly the permission its catalog entry declares gets past the gate`, async () => {
    const { deps, repos } = await buildHarness();
    await seedTargets(repos);
    const caller = await addPrincipal(repos, "granted-caller");
    await grant(repos, caller, declaredPermissions(toolId));

    await prepareSuccessTarget(repos, toolId);
    const result = await wired(deps, identityWiredId(toolId)).handler(...executionContext(caller, TOOL_INPUTS[toolId]));
    await assertSuccessfulResult(repos, toolId, result);
  });
}

// ---------------------------------------------------------------------------
// 3. The OR gates are genuinely ORs
// ---------------------------------------------------------------------------

const OR_GATED_TOOL_IDS = identityAgentToolCatalog.filter((tool) => tool.authorization.orPermission).map((tool) => tool.name);

test("the catalog declares an OR gate for exactly the user-list and own-email tools", () => {
  assert.deepEqual(OR_GATED_TOOL_IDS.sort(), ["identity_user_list", "identity_user_update_email"]);
});

for (const toolId of OR_GATED_TOOL_IDS) {
  for (const permission of declaredPermissions(toolId)) {
    test(`${toolId}: '${permission}' ALONE satisfies the gate — the declared OR is real, not decoration`, async () => {
      const { deps, repos } = await buildHarness();
      await seedTargets(repos);
      const caller = await addPrincipal(repos, `caller-${permission}`);
      await grant(repos, caller, [permission]);

      // Jini 54e5e713 keeps the email OR only for the caller's own account.
      const ownEmail = toolId === "identity_user_update_email" && permission === "member.manage";
      const input = ownEmail ? { ...TOOL_INPUTS[toolId], principalId: caller } : TOOL_INPUTS[toolId];
      const result = await wired(deps, identityWiredId(toolId)).handler(...executionContext(caller, input));
      await assertSuccessfulResult(repos, toolId, result, { emailPrincipalId: ownEmail ? caller : "target-principal" });
      if (ownEmail) {
        const before = await stateFingerprint(repos);
        await assert.rejects(
          () => wired(deps, identityWiredId(toolId)).handler(...executionContext(caller, TOOL_INPUTS[toolId])),
          IdentityForbiddenError,
          "member.manage must not permit changing another operator's email",
        );
        assert.equal(await stateFingerprint(repos), before, "the refused email change must not write");
      }
    });
  }
}

test("identity_user_create: member.manage alone cannot create an operator or write any state", async () => {
  const { deps, repos } = await buildHarness();
  await seedTargets(repos);
  const caller = await addPrincipal(repos, "member-manager-only");
  await grant(repos, caller, ["member.manage"]);
  const before = await stateFingerprint(repos);
  await assert.rejects(
    () => wired(deps, identityWiredId("identity_user_create")).handler(...executionContext(caller, TOOL_INPUTS.identity_user_create)),
    IdentityForbiddenError,
  );
  assert.equal(await stateFingerprint(repos), before, "operator creation requires user.manage before any write");
});

test("a tool with no declared OR really is single-permission — role.manage holders cannot reach the user tools", async () => {
  const { deps, repos } = await buildHarness();
  await seedTargets(repos);
  const caller = await addPrincipal(repos, "role-manager-only");
  await grant(repos, caller, ["role.manage"]);

  await assert.rejects(
    () => wired(deps, "identity_user_disable").handler(...executionContext(caller, TOOL_INPUTS.identity_user_disable)),
    IdentityForbiddenError,
    "role.manage must not open the user-lifecycle tools",
  );
});

// ---------------------------------------------------------------------------
// 4. INV-07 — an agent cannot use a tool to exceed its own caller
// ---------------------------------------------------------------------------

test("identity_role_assign: a non-owner caller cannot assign the built-in owner role — the INV-07 clamp survives the tool path", async () => {
  const { deps, repos } = await buildHarness();
  const caller = await addPrincipal(repos, "role-manager");
  await grant(repos, caller, ["role.manage"]);
  const target = await addPrincipal(repos, "escalation-target");

  const roles = await repos.roles.list({ workspaceId: WORKSPACE_ID });
  const ownerRole = roles.find((role) => role.name === "owner");
  assert.ok(ownerRole, "the seed must provide a built-in owner role for this test to mean anything");

  await assert.rejects(
    () => wired(deps, "identity_role_assign").handler(...executionContext(caller, { principalId: target, roleId: ownerRole.id })),
    GrantExceedsIssuerError,
    "a role.manage holder that does not itself hold '*' must not be able to confer it through an agent tool",
  );

  const assignments = await repos.principalRoles.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: target });
  assert.deepEqual(assignments, [], "a refused grant must write no row");
});

test("identity_role_assign: the OWNER can assign the owner role — the clamp is a bound on the caller, not a blanket ban", async () => {
  const { deps, repos, ownerPrincipalId } = await buildHarness();
  const target = await addPrincipal(repos, "promotion-target");

  const roles = await repos.roles.list({ workspaceId: WORKSPACE_ID });
  const ownerRole = roles.find((role) => role.name === "owner");
  assert.ok(ownerRole);

  await wired(deps, "identity_role_assign").handler(...executionContext(ownerPrincipalId, { principalId: target, roleId: ownerRole.id }));

  const assignments = await repos.principalRoles.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: target });
  assert.deepEqual(assignments.map((a) => a.roleId), [ownerRole.id]);
});

test("identity_policy_attach: a non-owner caller cannot attach the built-in owner policy — the INV-07 clamp survives this tool path too, identically to identity_role_assign", async () => {
  const { deps, repos } = await buildHarness();
  const caller = await addPrincipal(repos, "policy-manager");
  await grant(repos, caller, ["role.manage"]);
  const target = await addPrincipal(repos, "escalation-target-2");

  const policies = await repos.policies.list({ workspaceId: WORKSPACE_ID });
  const ownerPolicy = policies.find((policy) => policy.name === "owner" || policy.isBuiltin);
  assert.ok(ownerPolicy, "the seed must provide at least one built-in policy for this test to mean anything");

  await assert.rejects(
    () => wired(deps, "identity_policy_attach").handler(...executionContext(caller, { principalId: target, policyId: ownerPolicy.id })),
    GrantExceedsIssuerError,
    "a role.manage holder that does not itself hold the policy's permissions unconstrained must not be able to confer them through an agent tool",
  );

  const attachments = await repos.principalPolicies.listByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: target });
  assert.deepEqual(attachments, [], "a refused grant must write no row");
});

test("identity_policy_delete / identity_policy_update: built-in policies are refused, so a tool cannot escalate by relabelling or removing one", async () => {
  const { deps, repos, ownerPrincipalId } = await buildHarness();
  const policies = await repos.policies.list({ workspaceId: WORKSPACE_ID });
  const builtin = policies.find((policy) => policy.isBuiltin);
  assert.ok(builtin, "the seed must provide at least one built-in policy for this test to mean anything");

  await assert.rejects(
    () => wired(deps, "identity_policy_update").handler(...executionContext(ownerPrincipalId, { policyId: builtin.id, name: "Trusted Admin", expectedVersion: 1 })),
    /built-in/,
  );
  await assert.rejects(
    () => wired(deps, "identity_policy_delete").handler(...executionContext(ownerPrincipalId, { policyId: builtin.id })),
    /built-in/,
  );

  const after = await repos.policies.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(after.find((policy) => policy.id === builtin.id)?.name, builtin.name);
});

test("identity_user_disable: the seeded owner cannot be disabled through a tool, even by the owner itself", async () => {
  const { deps, ownerPrincipalId } = await buildHarness();

  await assert.rejects(
    () => wired(deps, "identity_user_disable").handler(...executionContext(ownerPrincipalId, { principalId: ownerPrincipalId })),
    { name: "ToolInputError", message: "identity_user_disable: SELF_DELETE: you cannot disable your own account. Nothing was changed." },
    "locking the workspace out of its own management plane must not be an agent-reachable outcome",
  );
});

test("identity_role_rename / identity_role_delete: built-in roles are refused, so a tool cannot escalate 'viewer' by relabelling or removing it", async () => {
  const { deps, repos, ownerPrincipalId } = await buildHarness();
  const roles = await repos.roles.list({ workspaceId: WORKSPACE_ID });
  const viewer = roles.find((role) => role.name === "viewer");
  assert.ok(viewer?.isBuiltin, "viewer must be seeded built-in for this test to mean anything");

  await assert.rejects(
    () => wired(deps, "identity_role_rename").handler(...executionContext(ownerPrincipalId, { roleId: viewer.id, name: "Trusted Admin", expectedVersion: 1 })),
    /built-in role cannot be renamed/,
  );
  await assert.rejects(
    () => wired(deps, "identity_role_delete").handler(...executionContext(ownerPrincipalId, { roleId: viewer.id })),
    /built-in role cannot be deleted/,
  );

  const after = await repos.roles.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(after.find((role) => role.id === viewer.id)?.name, "viewer");
});

// ---------------------------------------------------------------------------
// 5. The ToolPolicy layer, and the deliberate omissions
// ---------------------------------------------------------------------------

test("the ToolPolicy layer is a pass-through 'allow' for every identity registration — enforcement is the domain layer's, by design", async () => {
  const { deps } = await buildHarness();

  for (const [toolId, registration] of identityRegistrations(deps)) {
    const decision = registration.policy.authorize({
      principal: { id: "anyone" },
      run: { id: "run-1" },
      tool: registration.descriptor,
      input: TOOL_INPUTS[toolId],
    });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

test("the user-create model schema never exposes the password collected on the human card", async () => {
  const { deps } = await buildHarness();
  const create = identityRegistrations(deps).get("identity_user_create");
  assert.ok(create);
  const schema = create.descriptor.inputSchema as { properties: Record<string, unknown>; required?: string[] };
  assert.equal(Object.hasOwn(schema.properties, "password"), false);
  assert.equal(schema.required?.includes("password") ?? false, false);
});

test("no password-reset tool is wired — the one identity transition with no INV-07 clamp stays human-UI-only", async () => {
  const { deps } = await buildHarness();
  const wiredIds = [...identityRegistrations(deps).keys()];

  assert.equal(
    wiredIds.some((id) => /password|credential|reset/i.test(id)),
    false,
    "resetUserPassword lets a user.manage holder take over the owner account; it must not be agent-reachable",
  );
  assert.equal(
    identityAgentToolCatalog.some((tool) => /password|credential|reset/i.test(tool.name)),
    false,
    "the omission belongs in the catalog too — an unwired-but-catalogued entry is still advertised by the ADR-014 tool filter",
  );
});

test("identity_policy_list/create/update/delete/attach are wired, but identity_policy_write_permission is NOT — the one policy transition with a shared-object blast radius stays human-UI-only", async () => {
  const { deps } = await buildHarness();
  const wiredIds = [...identityRegistrations(deps).keys()];

  for (const toolId of ["identity_policy_list", "identity_policy_create", "identity_policy_update", "identity_policy_delete", "identity_policy_attach"]) {
    assert.ok(
      wiredIds.includes(identityWiredId(toolId)),
      `${toolId} should be wired — it mirrors an already-wired role transition's risk profile`,
    );
  }
  assert.equal(
    wiredIds.some((id) => /write.?permission/i.test(id)),
    false,
    "writePolicyPermission can silently widen access for every principal already attached to a shared policy, unlike the single-target tools above — it must not be agent-reachable",
  );
  assert.equal(
    identityAgentToolCatalog.some((tool) => /write.?permission/i.test(tool.name)),
    false,
    "the omission belongs in the catalog too — an unwired-but-catalogued entry is still advertised by the ADR-014 tool filter",
  );
});

test("every wired identity tool declares user.manage or role.manage — never a read-only or unrelated permission", () => {
  for (const toolId of Object.keys(TOOL_INPUTS)) {
    for (const permission of declaredPermissions(toolId)) {
      assert.ok(
        ["user.manage", "role.manage", "member.manage"].includes(permission),
        `${toolId} declares '${permission}', which is not one of the identity-admin permissions`,
      );
    }
  }
});

test("chat delete policy defaults off; checked identity deletes retain a plan confirmation", async () => {
  const { deps } = await buildHarness();
  const off = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } });
  for (const id of ["identity_role_delete", "identity_policy_delete"]) {
    assert.equal(off.some(tool => tool.descriptor.id === id), false);
    const on = identityRegistrations(deps).get(id)!;
    assert.ok(on);
    assert.equal(on.descriptor.metadata?.approval?.confirmation, "plan");
  }
});


test("identity_role_delete rechecks authority lost during human approval", async () => {
  const { deps, repos, ownerPrincipalId } = await buildHarness();
  const role = { id: "post-confirm-role", workspaceId: WORKSPACE_ID, name: "Temporary", isBuiltin: false, version: 1 };
  await repos.roles.save(role);
  const [ctx] = executionContext(ownerPrincipalId, { roleId: role.id });
  await assert.rejects(wired(deps, "identity_role_delete").handler(ctx, { emitSurface: async emission => {
    const principal = await repos.principals.findById({ workspaceId: WORKSPACE_ID, id: ownerPrincipalId });
    assert.ok(principal);
    await repos.principals.save({ ...principal, status: "disabled" });
    await autoAnswer(emission);
  } }), IdentityForbiddenError);
  assert.deepEqual(await repos.roles.findById({ workspaceId: WORKSPACE_ID, id: role.id }), role);
});
