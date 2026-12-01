import { testToolSurfaces } from "#src/__tests__/fixtures/tool-surfaces";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { NodeSessionTokens } from "@jini-ai/user-management/server";
import { createTransactionalInMemoryIdentityRepos } from "@jini-ai/user-management/server";
import assert from "node:assert/strict";
import test from "node:test";

import type { SurfaceEmission, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { IdentityRepos } from "@jini-ai/core/contracts/site/user-management";
import { InMemoryPolicyPermissionRepo, InMemoryPolicyRepo, InMemoryPrincipalPolicyRepo, InMemoryPrincipalRepo, InMemoryPrincipalRoleRepo, InMemoryRolePolicyRepo, InMemoryRoleRepo, InMemorySessionRepo, InMemoryUserRepo, seedIdentity } from "@jini-ai/user-management/server";
import { Argon2PasswordHasher, loadArgon2Binding } from "@jini-ai/user-management/server";

import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import {
  createSurfaceExchangeStore,
  SURFACE_DISMISSED_PARAM,
  SURFACE_EXCHANGE_ID_PARAM,
  type SurfaceExchangeStore,
} from "@jini-ai/daemon/surface-exchanges";

import { buildGatedIdentityRegistrations, contributeIdentityTools, type TovuIdentityToolDeps } from "../tool-registrations.js";
import { withoutPassword } from "@jini-ai/user-management/identity/tool-registrations";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file The identity tools that delete a role/policy for good, or create a login, ask the human
 * first (2026-09-24 tool-design audit, F3; role/policy grant confirms were backed out the same
 * day — see `tool-registrations.ts`'s own file header). A new user's password is typed by the
 * human into the dialog and never passes through the model.
 */

const WORKSPACE_ID = "ws-identity-confirm";
const HASHER = new Argon2PasswordHasher({ loadBinding: loadArgon2Binding }, { memoryCost: 8, timeCost: 1, parallelism: 1 });

interface Harness {
  deps: TovuIdentityToolDeps;
  repos: IdentityRepos;
  ownerPrincipalId: string;
  store: SurfaceExchangeStore;
  tools: Map<string, ToolRegistration>;
}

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
  let n = 0;
  const idGen = { newId: () => `id-${++n}` };
  const clock = { nowIso: () => "2026-09-24T00:00:00.000Z", nowMs: () => Date.parse("2026-09-24T00:00:00.000Z") };
  const { ownerPrincipalId } = await seedIdentity({ deps: { repos, hasher: HASHER, clock, idGen }, input: { workspaceId: WORKSPACE_ID, ownerPassword: "seed-owner-pw", ownerUsername: "admin" } });
  const deps: TovuIdentityToolDeps = {
    outbox: new InMemoryOutbox(),
    isInTrash: async () => false,
    transactions: repos.transactions,
    tokens: new NodeSessionTokens({}),
    workspaceId: WORKSPACE_ID,
    clock,
    idGen,
    passwordHasher: HASHER,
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
  };
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const tools = new Map(buildGatedIdentityRegistrations(deps, { surfaceExchanges: store, assertChatDeleteAllowed: async () => {} }).map((r) => [r.descriptor.id, r]));
  return { deps, repos, ownerPrincipalId, store, tools };
}

function ctx(h: Harness, input: unknown): ToolExecutionContext {
  return {
    executionId: "exec-1",
    principal: { id: h.ownerPrincipalId },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  };
}

/** Starts the call, returns the dialog's HTML and a function that answers it with `params`. */
async function raise(h: Harness, toolId: string, input: unknown, signal = new AbortController().signal) {
  const tool = h.tools.get(toolId);
  assert.ok(tool, `expected '${toolId}' to be wired`);
  const emitted: SurfaceEmission[] = [];
  let didEmit!: () => void;
  const emission = new Promise<void>((resolve) => { didEmit = resolve; });
  const pending = tool.handler({ ...ctx(h, input), signal }, { emitSurface: async (surface) => { emitted.push(surface); didEmit(); } });
  let timer!: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([emission, pending.then(() => { throw new Error(`${toolId} completed without emitting a dialog`); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${toolId} did not emit a dialog`)), 2000); })]);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(emitted.length, 1, `${toolId}: the dialog must be emitted before the call parks`);
  const html = (emitted[0]!.payload as { resource: UIResource }).resource.resource.text;
  const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))![1]!;
  const answer = (params: Record<string, unknown>) => h.store.deliver({ exchangeId, principalId: h.ownerPrincipalId, params }, { toolId });
  return { pending, html, answer, emitted, exchangeId };
}

/** A user plus a custom role and policy to grant — created straight through the repos. */
async function seedTargets(h: Harness) {
  await h.repos.principals.save({ id: "p-ada", workspaceId: WORKSPACE_ID, kind: "user", displayName: "ada", status: "active", createdAt: "2026-09-24T00:00:00.000Z" });
  await h.repos.users.save({ principalId: "p-ada", workspaceId: WORKSPACE_ID, username: "ada", passwordHash: "hash", version: 1 });
  await h.repos.roles.save({ id: "r-editor", workspaceId: WORKSPACE_ID, name: "Editors", isBuiltin: false, version: 1 });
  await h.repos.policies.save({ id: "pol-review", workspaceId: WORKSPACE_ID, name: "Reviewers", isBuiltin: false, isFrozen: false, version: 1 });
}

const NO_CHANNEL = (toolId: string) =>
  `IDENTITY_NO_CONFIRMATION_CHANNEL: ${toolId}: this execution context has no interactive ` +
  "confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed.";

// ---------------------------------------------------------------------------
// Deletes: role, policy
// ---------------------------------------------------------------------------

test("identity_role_delete: the dialog names the role; cancel keeps it, confirm deletes it", async () => {
  const h = await buildHarness();
  await seedTargets(h);

  const first = await raise(h, "identity_role_delete", { roleId: "r-editor" });
  assert.match(first.html, /Delete the role Editors\?/);
  first.answer({ decision: "cancel" });
  assert.deepEqual(await first.pending, { deleted: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.ok(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }));

  const second = await raise(h, "identity_role_delete", { roleId: "r-editor" });
  second.answer({ decision: "confirm" });
  assert.deepEqual(await second.pending, { deleted: { roleId: "r-editor" } });
  assert.equal(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }), null);
});

test("identity_policy_delete: the dialog names the policy; cancel keeps it, confirm deletes it and its permissions", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  await h.repos.policyPermissions.save({ id: "perm-review", workspaceId: WORKSPACE_ID, policyId: "pol-review", permission: "content.read" });
  const { pending, html, answer } = await raise(h, "identity_policy_delete", { policyId: "pol-review" });
  assert.match(html, /Delete the policy Reviewers\?/);
  answer({ decision: "cancel" });
  assert.deepEqual(await pending, { deleted: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.ok(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }));
  assert.equal((await h.repos.policyPermissions.listByPolicyId({ workspaceId: WORKSPACE_ID, policyId: "pol-review" })).length, 1);
  const second = await raise(h, "identity_policy_delete", { policyId: "pol-review" });
  assert.deepEqual(h.store.deliver({ exchangeId: second.exchangeId, principalId: "p-intruder", params: { decision: "confirm" } }, { toolId: "identity_policy_delete" }), { ok: false, reason: "binding-mismatch" });
  assert.ok(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }));
  assert.deepEqual(second.answer({ decision: "confirm" }), { ok: true });
  assert.deepEqual(await second.pending, { deleted: { policyId: "pol-review" } });
  assert.equal(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }), null);
  assert.deepEqual(await h.repos.policyPermissions.listByPolicyId({ workspaceId: WORKSPACE_ID, policyId: "pol-review" }), []);
  assert.ok(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }));
});

test("every gated delete/create is refused outright with no emitSurface", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  for (const [toolId, input] of [
    ["identity_role_delete", { roleId: "r-editor" }],
    ["identity_policy_delete", { policyId: "pol-review" }],
    ["identity_user_create", { username: "newcomer" }],
  ] as const) {
    await assert.rejects(() => h.tools.get(toolId)!.handler(ctx(h, input)), { name: "ToolInputError", message: NO_CHANNEL(toolId) }, toolId);
  }
  assert.ok(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }));
});

// ---------------------------------------------------------------------------
// User create: the human types the password
// ---------------------------------------------------------------------------

test("identity_user_create: the model's schema has no password field", async () => {
  const h = await buildHarness();
  const schema = h.tools.get("identity_user_create")!.descriptor.inputSchema as { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual(Object.keys(schema.properties).sort(), ["email", "username"]);
  assert.deepEqual(schema.required, ["username"]);
});

test("identity_user_create: a model-supplied password is refused and nothing is created", async () => {
  const h = await buildHarness();
  await assert.rejects(
    () => h.tools.get("identity_user_create")!.handler(ctx(h, { username: "newcomer", password: "from-the-model" }), { emitSurface: async () => {} }),
    {
      name: "ToolInputError",
      message:
        "IDENTITY_PASSWORD_NOT_ACCEPTED: identity_user_create: do not pass a password. The user types the new " +
        "user's first password into the form this tool shows. Nothing was created.",
    },
  );
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "newcomer" }), null);
});

test("identity_user_create: the form asks for the password; the human's password is the one stored, and the result never carries it", async () => {
  const h = await buildHarness();
  const { pending, html, answer } = await raise(h, "identity_user_create", { username: "newcomer", email: "n@example.test" });
  assert.match(html, /Create the user newcomer\?/);
  assert.match(html, /never shown to the assistant/);
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "newcomer" }), null);

  answer({ password: "typed-by-human-123" });
  const result = (await pending) as { created: boolean; user: { username: string } };
  assert.equal(result.created, true);
  assert.equal(result.user.username, "newcomer");
  assert.equal(JSON.stringify(result).includes("typed-by-human-123"), false);

  const stored = await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "newcomer" });
  assert.ok(stored);
  assert.equal(await HASHER.verify({ hash: stored.passwordHash, password: "typed-by-human-123" }), true);
});

test("identity_user_create: Cancel creates nothing", async () => {
  const h = await buildHarness();
  const { pending, answer } = await raise(h, "identity_user_create", { username: "newcomer" });
  answer({ [SURFACE_DISMISSED_PARAM]: true });
  assert.deepEqual(await pending, { created: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "newcomer" }), null);
});


test("identity_user_create: abort closes the parked exchange and creates no user", { timeout: 3000 }, async () => {
  const h = await buildHarness();
  const controller = new AbortController();
  const dialog = await raise(h, "identity_user_create", { username: "aborted" }, controller.signal);
  controller.abort();
  assert.deepEqual(await dialog.pending, { created: false, cancelled: false, reason: "abandoned", note: "The confirmation dialog was closed because the run ended. Nothing was changed." });
  assert.equal(h.store.size(), 0);
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "aborted" }), null);
  assert.deepEqual(dialog.answer({ password: "too-late" }), { ok: false, reason: "unknown-or-closed" });
});

test("identity_user_create: an empty password emits a failure outcome without creating a user", async () => {
  const h = await buildHarness();
  const dialog = await raise(h, "identity_user_create", { username: "empty" });
  dialog.answer({ password: "" });
  assert.deepEqual(await dialog.pending, { created: false, cancelled: false, note: "The user submitted no password. Nothing was created." });
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "empty" }), null);
  assert.equal(dialog.emitted.length, 2);
  const outcome = (dialog.emitted[1]!.payload as { resource: UIResource }).resource.resource.text;
  assert.match(outcome, /User not created/);
  assert.match(outcome, /No password was entered\. Nothing was created\./);
  assert.equal(h.store.size(), 0);
});

test("identity_user_create: a failed creation rejects, reports failure, and preserves the existing user", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const before = structuredClone(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "ada" }));
  const dialog = await raise(h, "identity_user_create", { username: "ada" });
  dialog.answer({ password: "rejected-human-password" });
  await assert.rejects(dialog.pending, /already in use/);
  assert.deepEqual(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "ada" }), before);
  assert.equal(dialog.emitted.length, 2);
  const outcome = (dialog.emitted[1]!.payload as { resource: UIResource }).resource.resource.text;
  assert.match(outcome, /User not created/);
  assert.match(outcome, /already in use/);
  assert.equal(JSON.stringify(dialog.emitted[1]).includes("rejected-human-password"), false);
  assert.equal(h.store.size(), 0);
});

// An abort must win even when delivery has already buffered the password in the same turn.
test("identity_user_create: a buffered submit followed by abort never hashes or writes", async () => {
  const h = await buildHarness();
  const controller = new AbortController();
  let hashes = 0;
  const deps = { ...h.deps, passwordHasher: { hash: async () => { hashes++; return "unused"; }, verify: HASHER.verify.bind(HASHER) } };
  const tool = buildGatedIdentityRegistrations(deps, { surfaceExchanges: h.store, assertChatDeleteAllowed: async () => {} }).find(r => r.descriptor.id === "identity_user_create")!;
  const result = await tool.handler({ ...ctx(h, { username: "buffered" }), signal: controller.signal }, { emitSurface: async () => {
    const exchangeId = h.store.findTypedAnswerTarget({ principalId: h.ownerPrincipalId, toolId: "identity_user_create" })!;
    assert.deepEqual(h.store.deliver({ exchangeId, principalId: h.ownerPrincipalId, params: { password: "buffered-only-canary" } }, { toolId: "identity_user_create" }), { ok: true });
    controller.abort();
  } });
  assert.deepEqual(result, { created: false, cancelled: false, reason: "abandoned", note: "The confirmation dialog was closed because the run ended. Nothing was changed." });
  assert.equal(hashes, 0);
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "buffered" }), null);
  assert.equal(h.store.size(), 0);
});

test("identity_user_create: an already-aborted run opens no password card", async () => {
  const h = await buildHarness();
  const controller = new AbortController();
  controller.abort();
  const emitted: SurfaceEmission[] = [];
  const result = await h.tools.get("identity_user_create")!.handler({ ...ctx(h, { username: "preaborted" }), signal: controller.signal }, { emitSurface: async surface => { emitted.push(surface); } });
  assert.deepEqual(result, { created: false, cancelled: false, reason: "abandoned", note: "The confirmation dialog was closed because the run ended. Nothing was changed." });
  assert.deepEqual(emitted, []);
  assert.equal(h.store.size(), 0);
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "preaborted" }), null);
});

test("identity_user_create: a hasher error containing the password becomes fixed safe text", async () => {
  const h = await buildHarness();
  const deps = { ...h.deps, passwordHasher: { hash: async ({ password }: { password: string }) => { throw new Error(`Hasher failed for ${password}`); }, verify: HASHER.verify.bind(HASHER) } };
  h.tools = new Map(buildGatedIdentityRegistrations(deps, { surfaceExchanges: h.store, assertChatDeleteAllowed: async () => {} }).map(r => [r.descriptor.id, r]));
  const dialog = await raise(h, "identity_user_create", { username: "hasher-failed" });
  const control = dialog.html.match(/<input\b[^>]*name="password"[^>]*>/)?.[0];
  assert.ok(control);
  assert.equal(/\bvalue=/.test(control), false, "the password is never prefilled");
  const canary = "private-hasher-canary";
  dialog.answer({ password: canary });
  await assert.rejects(dialog.pending, { name: "ToolInputError", message: "The user was not created." });
  assert.equal(dialog.emitted.length, 2);
  assert.equal(JSON.stringify(dialog.emitted).includes(canary), false);
  const resources = dialog.emitted.map(e => (e.payload as { resource: UIResource }).resource.resource);
  assert.equal(resources[0]!.uri, `ui://tovu/secret-card/identity_user_create/${dialog.exchangeId}`);
  assert.equal(resources[1]!.uri, resources[0]!.uri);
  assert.equal(resources[1]!.text.includes("The user was not created."), true);
  assert.equal(await h.repos.users.findByUsername({ workspaceId: WORKSPACE_ID, username: "hasher-failed" }), null);
  assert.equal(h.store.size(), 0);
});

test("role deletion refuses a renamed target after the card opens", async () => {
  const h = await buildHarness(); await seedTargets(h);
  const raised = await raise(h, "identity_role_delete", { roleId: "r-editor" });
  const role = (await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }))!;
  await h.repos.roles.save({ ...role, name: "Renamed role" });
  raised.answer({ decision: "confirm" });
  await assert.rejects(raised.pending, { message: "identity_role_delete: target changed while confirmation was open. Request a new confirmation; nothing was deleted." });
  assert.ok(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }));
});

for (const changed of [false, true]) {
  test(`policy deletion ${changed ? 'refuses changed permissions' : 'accepts reordered dependency sets'}`, async () => {
    const h = await buildHarness(); await seedTargets(h);
    for (const [id, permission] of [["perm-b", "content.read"], ["perm-a", "content.write"]]) {
      await h.repos.policyPermissions.save({ id, permission, workspaceId: WORKSPACE_ID, policyId: "pol-review" });
    }
    let reads = 0;
    const list = h.deps.policyPermissionRepo.listByPolicyId.bind(h.deps.policyPermissionRepo);
    const deps = { ...h.deps, policyPermissionRepo: {
      listByPolicyId: async (input: Parameters<typeof list>[0]) => {
        const rows = await list(input);
        return ++reads === 1 ? rows : [...rows].reverse();
      },
      save: h.deps.policyPermissionRepo.save.bind(h.deps.policyPermissionRepo),
      delete: h.deps.policyPermissionRepo.delete.bind(h.deps.policyPermissionRepo),
      deleteByPolicyId: h.deps.policyPermissionRepo.deleteByPolicyId.bind(h.deps.policyPermissionRepo),
    } };
    h.tools = new Map(buildGatedIdentityRegistrations(deps, { surfaceExchanges: h.store, assertChatDeleteAllowed: async () => {} }).map(r => [r.descriptor.id, r]));
    const card = await raise(h, "identity_policy_delete", { policyId: "pol-review" });
    if (changed) await h.repos.policyPermissions.save({ id: "perm-a", permission: "content.delete", workspaceId: WORKSPACE_ID, policyId: "pol-review" });
    card.answer({ decision: "confirm" });
    if (changed) {
      await assert.rejects(card.pending, { message: "identity_policy_delete: dependencies changed while confirmation was open. Request a new confirmation; nothing was deleted." });
      assert.ok(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }));
    } else {
      assert.deepEqual(await card.pending, { deleted: { policyId: "pol-review" } });
      assert.equal(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }), null);
    }
  });
}

test("withoutPassword preserves other schema rules and handles an omitted required list", () => {
  assert.deepEqual(withoutPassword({ schema: { type: "object", additionalProperties: false, properties: { username: { type: "string" }, password: { type: "string" } } } }), {
    type: "object", additionalProperties: false, required: [], properties: { username: { type: "string" } },
  });
});

test("identity contribution exposes the gated builder and the shared risk catalog", () => {
  const contribution = contributeIdentityTools();
  assert.equal(contribution.domain, "identity");
  assert.equal(contribution.build, buildGatedIdentityRegistrations);
  assert.equal(contribution.risk!.get("identity_user_create"), "mutates-durable-state");
});

test("identity gates reject invalid input with corrective schema guidance before opening a card", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  for (const [toolId, input] of [
    ["identity_user_create", null], ["identity_user_create", "newcomer"], ["identity_user_create", []],
    ["identity_user_create", {}], ["identity_role_delete", { roleId: 42 }],
    ["identity_policy_delete", { policyId: "pol-review", unknown: true }], ["identity_user_disable", {}],
  ] as const) {
    await assert.rejects(h.tools.get(toolId)!.handler(ctx(h, input), { emitSurface: async () => assert.fail("invalid input must not open a card") }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "ToolInputError");
      assert.ok(error.message.includes("Fix the input and retry — this will not resolve on retry without an input change."));
      assert.ok(error.message.includes(`Schema for '${toolId}':`));
      return true;
    });
  }
  assert.equal(h.store.size(), 0);
  assert.ok(await h.repos.roles.findById({ workspaceId: WORKSPACE_ID, id: "r-editor" }));
  assert.ok(await h.repos.policies.findById({ workspaceId: WORKSPACE_ID, id: "pol-review" }));
  assert.equal((await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: "p-ada" }))!.status, "active");
});

test("role and policy deletion refuse missing targets before opening confirmation", async () => {
  const h = await buildHarness();
  for (const kind of ["role", "policy"]) {
    const toolId = `identity_${kind}_delete`;
    await assert.rejects(h.tools.get(toolId)!.handler(ctx(h, { [`${kind}Id`]: "missing" }), { emitSurface: async () => assert.fail("missing target must not prompt") }), {
      name: "ToolInputError", message: `${toolId}: ${kind} was not found. Nothing was deleted.`,
    });
  }
  assert.equal(h.store.size(), 0);
});

test("identity disable translates owner protection into an actionable refusal", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const ownerBefore = await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: h.ownerPrincipalId });
  await assert.rejects(h.tools.get("identity_user_disable")!.handler({ ...ctx(h, { principalId: h.ownerPrincipalId }), principal: { id: "p-ada" } }), {
    name: "ToolInputError", message: "identity_user_disable: OWNER_REQUIRED: only an owner can delete, trash, disable or reset the password of an admin or owner account. Nothing was changed.",
  });
  assert.deepEqual(await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: h.ownerPrincipalId }), ownerBefore);
});

test("identity disable preserves unexpected transaction failures", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const failure = new Error("transaction unavailable");
  const deps = { ...h.deps, transactions: { run: async () => { throw failure; } } };
  const tool = buildGatedIdentityRegistrations(deps, { surfaceExchanges: h.store }).find(tool => tool.descriptor.id === "identity_user_disable")!;
  await assert.rejects(tool.handler(ctx(h, { principalId: "p-ada" }), {}), error => error === failure);
  assert.equal((await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: "p-ada" }))!.status, "active");
});

test("identity tools adapt an ISO-only host clock when disabling a user", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const tools = buildGatedIdentityRegistrations({ ...h.deps, clock: { nowIso: () => "2026-10-17T12:34:56.000Z" } }, testToolSurfaces());
  const tool = tools.find(tool => tool.descriptor.id === "identity_user_disable")!;
  const result = await tool.handler(ctx(h, { principalId: "p-ada" })) as { user: { status: string } };
  assert.equal(result.user.status, "disabled");
  const stored = await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: "p-ada" });
  assert.equal(stored!.status, "disabled");
  assert.equal(stored!.disabledAt, "2026-10-17T12:34:56.000Z");
});

test("role confirmation lists principal and policy assignments, and cancellation preserves them", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const principalRole = { id: "link-ada", workspaceId: WORKSPACE_ID, principalId: "p-ada", roleId: "r-editor" };
  const rolePolicy = { id: "link-policy", workspaceId: WORKSPACE_ID, roleId: "r-editor", policyId: "pol-review" };
  await h.repos.principalRoles.save(principalRole);
  await h.repos.rolePolicies.save(rolePolicy);
  const card = await raise(h, "identity_role_delete", { roleId: "r-editor" });
  assert.ok(card.html.includes("1: link-ada"));
  assert.ok(card.html.includes("1: link-policy"));
  card.answer({ decision: "cancel" });
  assert.deepEqual(await card.pending, { deleted: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.deepEqual(await h.repos.principalRoles.listByRoleId({ workspaceId: WORKSPACE_ID, roleId: "r-editor" }), [principalRole]);
  assert.deepEqual(await h.repos.rolePolicies.listByRoleId({ workspaceId: WORKSPACE_ID, roleId: "r-editor" }), [rolePolicy]);
});

test("identity disable translates a self-disable into an actionable SELF_DELETE refusal", async () => {
  const h = await buildHarness();
  await seedTargets(h);
  const ownerBefore = await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: h.ownerPrincipalId });
  await assert.rejects(h.tools.get("identity_user_disable")!.handler({ ...ctx(h, { principalId: h.ownerPrincipalId }), principal: { id: h.ownerPrincipalId } }), {
    name: "ToolInputError", message: "identity_user_disable: SELF_DELETE: you cannot disable your own account. Nothing was changed.",
  });
  assert.deepEqual(await h.repos.principals.findById({ workspaceId: WORKSPACE_ID, id: h.ownerPrincipalId }), ownerBefore);
});
