import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { createContributionRegistry } from "@jini-ai/core";
import type { AssistantToolContributions, ToolContributor, DerivedToolContributor } from "#src/assistant/tool-registrations";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import type { Principal, SurfaceEmission } from "@jini-ai/core";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import type { ToolExecutionOptions as HandlerOptions } from "@jini-ai/core";
import type { ToolExecutor } from "@jini-ai/daemon";
import type { testProviderConnection } from "@jini-ai/agent-runtime";
import { createAdminCommandSurface } from "#src/assistant/admin-command-surface";
import { adminSessionPrincipal } from "#src/assistant/admin-session-tools";
import { setExecutionCredential } from "#src/assistant/execution-credential-store";
import { createRouteDeps } from "../app.js";

const ACCOUNT = "identity_api_key_create_principal";
const REVOKE = "identity_api_key_revoke";
const GRANT = "identity_policy_add_permission";
const PROBE = "assistant_test_saved_provider_connection";
const REMOVE = "settings_remove_definition";

async function setup(t: TestContext) {
  const credential = randomUUID();
  const outbound = t.mock.fn(async (_request: Parameters<typeof testProviderConnection>[0]) => ({ ok: true, kind: "success" as const, latencyMs: 0, detail: credential }));
  const deps = Object.assign(createRouteDeps(), { testProviderConnection: outbound, reporter: testToolReporter() });
  await Promise.all([deps.identityReady, deps.settingsReady, deps.settingsUiTabsReady, deps.assistantSettingsReady, deps.siteTitleReady, deps.pluginRuntimeReady]);
  const principalId = await deps.ownerPrincipalId;
  const principal = adminSessionPrincipal({ principal: { id: principalId }, authenticated: true });
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: { newId: () => "access-exchange" }, defaultChannel: "mcp-ui" }, { idleTtlMs: 1000 });
  const contributions: AssistantToolContributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const surface = createAdminCommandSurface(deps, { surfaceExchangeStore: store, contributions, installExtensions: false });
  const execute = (toolId: string, input: unknown, options: Parameters<ToolExecutor["execute"]>[1] = {}, as: Principal = principal) =>
    surface.daemonCalls.executor.execute({ toolId, input, principal: as, run: { id: "admin-access-run" } }, options);
  async function executeUnleased(toolId: string, input: unknown, options: HandlerOptions) {
    const registration = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), {
      surfaces: { surfaceExchanges: store }, options: { contributions },
    }).find(entry => entry.descriptor.id === toolId);
    assert.ok(registration, "the production contributor registered the tool");
    return registration.handler({ executionId: "timed-tool", run: { id: "deadline" }, principal, input, signal: new AbortController().signal }, options);
  }
  function answer(toolId: string, decision: "confirm" | "cancel", choice?: string, respondedBy?: "agent") {
    return store.deliver({ exchangeId: "access-exchange", principalId, params: { decision, choice } },
      { toolId, ...(respondedBy && { respondedBy }) });
  }
  return { deps, surface, execute, executeUnleased, answer, principalId, outbound, credential, principal };
}

type Harness = Awaited<ReturnType<typeof setup>>;
type Case = {
  id: string;
  input: Record<string, unknown>;
  expectedCard: RegExp;
  count: () => Promise<number>;
  change: () => Promise<unknown>;
};

async function account(h: Harness): Promise<Case> {
  const displayName = "Build worker";
  const { deps } = h;
  const scope = { workspaceId: deps.workspaceId };
  return {
    id: ACCOUNT, input: { displayName }, expectedCard: /Build worker/,
    count: async () => (await deps.principalRepo.list(scope)).filter(row => row.kind === "api_key" && row.displayName === displayName).length,
    change: () => deps.principalRepo.save({ ...scope, id: randomUUID(), kind: "api_key", displayName, status: "active", createdAt: deps.clock.nowIso() }),
  };
}

async function revoke(h: Harness): Promise<Case> {
  const { deps } = h;
  const workspace = { workspaceId: deps.workspaceId };
  const principalId = randomUUID();
  await deps.principalRepo.save({ ...workspace, id: principalId, kind: "api_key", displayName: "Build worker", status: "active", createdAt: deps.clock.nowIso() });
  const row = { ...workspace, id: randomUUID(), principalId, label: "Build token", prefix: "public-prefix", keyHash: randomUUID(), createdAt: deps.clock.nowIso() };
  await deps.apiKeyRepo.save(row);
  return {
    id: REVOKE, input: { keyId: row.id }, expectedCard: /Build token.*public-prefix/s,
    count: async () => Number(Boolean((await deps.apiKeyRepo.findById({ ...workspace, id: row.id }))?.revokedAt)),
    change: () => deps.apiKeyRepo.save({ ...row, label: "Renamed token" }),
  };
}

async function grant(h: Harness): Promise<Case> {
  const { deps } = h;
  const workspace = { workspaceId: deps.workspaceId };
  const policy = { ...workspace, id: randomUUID(), name: "Editorial access", version: 1, isBuiltin: false, isFrozen: false };
  await deps.policyRepo.save(policy);
  const scope = { ...workspace, policyId: policy.id };
  return {
    id: GRANT, input: { policyId: policy.id, permission: "content.read", resourceType: "post" },
    expectedCard: /Editorial access.*content.read.*post/s,
    count: async () => (await deps.policyPermissionRepo.listByPolicyId(scope)).length,
    change: () => deps.policyRepo.save({ ...policy, name: "Renamed access", version: 2 }),
  };
}

async function probe(h: Harness): Promise<Case> {
  const { deps, principalId, credential } = h;
  const ports = { repo: deps.adminExecutionCredentialRepo, clock: deps.clock, keyring: deps.siteAssistantSecretKeyring, sealer: deps.siteAssistantSecretSealer };
  const scope = { workspaceId: deps.workspaceId, principalId };
  const save = (baseUrl: string) => setExecutionCredential(ports, { ...scope, baseUrl, protocol: "openai", providerId: "openai", model: "probe-model", apiKey: credential });
  await save("https://provider.example.test/v1");
  return {
    id: PROBE, input: {}, expectedCard: /openai.*provider.example.test/s,
    count: async () => h.outbound.mock.callCount(),
    change: () => save("https://alternate.example.test/v1"),
  };
}

async function remove(h: Harness): Promise<Case> {
  const { deps } = h;
  const input = { namespace: "site.display", key: "banner" + randomUUID().replaceAll("-", "") };
  await h.executeUnleased("settings_write_definition", {
    ...input, op: "register", schemaJson: { type: "boolean" }, defaultJson: false, scopes: ["workspace"],
  }, {});
  const definition = await deps.settingsRepo.findActiveDefinition({ ...input, workspaceId: deps.workspaceId });
  assert.ok(definition, "the custom definition exists");
  return {
    id: REMOVE, input, expectedCard: /site.display.banner/,
    count: async () => (await deps.settingsRepo.listRevisions({ settingId: definition.settingId })).filter(row => row.op === "tombstone").length,
    change: () => h.executeUnleased("settings_write_definition", { ...input, op: "deprecate" }, {}),
  };
}

/** Cancels any card that opens, so an unwanted card ends "completed" and fails the refusal check. */
function refuseCard(h: Harness, id: string) {
  const seen: string[] = [];
  return { seen, emitSurface: async (surface: SurfaceEmission) => { seen.push(JSON.stringify(surface)); h.answer(id, "cancel"); } };
}

async function expectApproved({ h, action }: { h: Harness; action: Case }) {
  const { id, input, count, expectedCard } = action;
  const result = await h.execute(id, input, { emitSurface: async (surface: SurfaceEmission) => {
    assert.match(JSON.stringify(surface), expectedCard, "the card identifies the action’s exact target");
    assert.ok(!JSON.stringify(surface).includes(h.credential), "the card contains no credential");
    assert.equal(await count(), 0, "the effect waits for the click");
    assert.equal(h.answer(id, "confirm", "always_allow").ok, true, "the first click reaches this exchange");
    assert.equal(h.answer(id, "confirm").ok, false, "the exchange has already consumed its one decision");
  } });
  assert.equal(result.status, "completed", "the approved call completed");
  assert.ok(!JSON.stringify(result).includes(h.credential), "the result contains no credential");
  assert.equal(await count(), 1, "one human decision produces exactly one effect");
  if (id === PROBE) {
    const request = h.outbound.mock.calls[0]?.arguments[0];
    assert.equal(request?.baseUrl, "https://provider.example.test/v1", "the outbound address is the saved address from the card");
    assert.equal(request?.protocol, "openai", "the outbound protocol is the saved protocol");
    assert.equal(request?.model, "probe-model", "the outbound model is the saved model");
    assert.ok(request?.apiKey === h.credential, "the outbound credential is the saved key");
  }
}

async function expectNoEffects({ h, action, t }: { h: Harness; action: Case; t: TestContext }) {
  const { id, input, count } = action;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const reason of ["declined", "expired", "abandoned", "agent"] as const) {
    const abort = new AbortController();
    const result = await h.execute(id, input, { signal: abort.signal, emitSurface: async () => {
      if (reason === "declined") h.answer(id, "cancel");
      if (reason === "agent") h.answer(id, "confirm", undefined, "agent");
      if (reason === "abandoned") abort.abort();
      if (reason === "expired") t.mock.timers.tick(1001);
    } });
    assert.equal(await count(), 0, `${reason} applies no effect`);
    assert.ok(JSON.stringify(result).includes(reason === "agent" ? "declined" : reason) || (reason === "abandoned" && result.status === "cancelled"),
      `${reason} closes the exchange`);
  }
}

for (const [toolId, prepare] of [[ACCOUNT, account], [REVOKE, revoke], [GRANT, grant], [PROBE, probe], [REMOVE, remove]] as const) {
  test(`${toolId} applies once after approval and never remembers always allow for the next call`, async t => {
    const h = await setup(t);
    await expectApproved({ h, action: await prepare(h) });
    const next = await prepare(h);
    let cards = 0;
    await h.execute(next.id, next.input, { emitSurface: async () => { cards += 1; h.answer(next.id, "cancel"); } });
    assert.equal(cards, 1, "a later call requires its own approval");
  });

  test(`${toolId} does nothing on refusal, timeout, Stop or an agent answer`, async t => {
    const h = await setup(t);
    await expectNoEffects({ h, action: await prepare(h), t });
  });

  test(`${toolId} refuses without permission or when the reviewed target changes`, async t => {
    const h = await setup(t);
    const { id, input, count, change } = await prepare(h);
    const nobody = adminSessionPrincipal({ principal: { id: "ungranted" }, authenticated: true });
    const card = refuseCard(h, id);
    const denied = await h.execute(id, input, { emitSurface: card.emitSurface }, nobody);
    assert.equal(denied.status, "failed", "an ungranted operator is refused");
    assert.deepEqual(card.seen, [], "ungranted callers get no card");
    const changed = await h.execute(id, input, { emitSurface: async () => {
      await change();
      h.answer(id, "confirm");
    } });
    assert.equal(changed.status, "failed", "a changed target is refused");
    assert.match(JSON.stringify(changed), /changed/, "the result explains why nothing ran");
    assert.equal(await count(), id === ACCOUNT ? 1 : 0, "only the concurrent account creation can have changed state");
  });
}

test("the provider probe rejects an input address and removes credential material from failures", async t => {
  const h = await setup(t);
  const { id } = await probe(h);
  const card = refuseCard(h, id);
  const invalid = await h.execute(id, { baseUrl: "https://alternate.example.test" }, { emitSurface: card.emitSurface });
  assert.equal(invalid.status, "failed", "an explicit endpoint is refused");
  assert.deepEqual(card.seen, [], "an input address cannot get a card");
  assert.equal(h.outbound.mock.callCount(), 0, "an invalid call never probes");
  const warnings = t.mock.method(console, "warn", () => {});
  const errors = t.mock.method(console, "error", () => {});
  h.outbound.mock.mockImplementationOnce(async () => { throw new Error(h.credential); });
  const outcome = await h.execute(id, {}, { emitSurface: async () => { h.answer(id, "confirm"); } });
  assert.match(JSON.stringify(outcome), /could not complete/, "the caller sees a plain failure");
  assert.ok(!JSON.stringify(outcome).includes(h.credential), "the provider error does not leak the stored key");
  const messages = [warnings, errors].flatMap(logger => logger.mock.calls.flatMap(call => call.arguments)).map(String);
  assert.ok(messages.every(message => !message.includes(h.credential)), "no provider credential appears in logs");
});


test("the signed-in key lookup returns the label, prefix, status and dates without a hash or key", async t => {
  const h = await setup(t);
  const { input } = await revoke(h);
  const row = await h.deps.apiKeyRepo.findById({ workspaceId: h.deps.workspaceId, id: String(input.keyId) });
  assert.ok(row, "the fixture has an issued key row");
  const result = await h.execute("identity_api_key_list", {});
  assert.equal(result.status, "completed", "a signed-in operator can find the key");
  if (result.status !== "completed") return;
  assert.deepEqual(JSON.parse(JSON.stringify(result.output)), { keys: [{
    id: row.id, label: row.label, prefix: row.prefix, status: "active", createdAt: row.createdAt,
  }] }, "the key-list result contains only the approved fields");
  assert.ok(!JSON.stringify(result).includes(row.keyHash), "the hash is absent from the entire response");
});

test("policy grants honor the route’s reserved and issuer permission rules before opening a card", async t => {
  const h = await setup(t);
  const { deps } = h;
  const { input } = await grant(h);
  const options = refuseCard(h, GRANT);
  const reserved = await h.execute(GRANT, { ...input, permission: "publish.backstop" }, options);
  assert.equal(reserved.status, "failed", "even the owner cannot grant a reserved permission");
  const workspaceId = deps.workspaceId;
  const principalId = randomUUID();
  const policyId = randomUUID();
  await deps.principalRepo.save({ workspaceId, id: principalId, kind: "user", displayName: "Policy reviewer", status: "active", createdAt: deps.clock.nowIso() });
  await deps.policyRepo.save({ workspaceId, id: policyId, name: "Policy review", isBuiltin: false, isFrozen: false, version: 1 });
  await deps.policyPermissionRepo.save({ workspaceId, policyId, id: randomUUID(), permission: "role.manage", resourceType: null, constraintJson: null });
  await deps.principalPolicyRepo.save({ id: randomUUID(), workspaceId, principalId, policyId });
  const issuer = adminSessionPrincipal({ principal: { id: principalId }, authenticated: true });
  const excessive = await h.execute(GRANT, input, options, issuer);
  assert.equal(excessive.status, "failed", "role managers cannot give a permission they do not hold");
  assert.deepEqual(options.seen, [], "a forbidden grant does not open a card");
});


test("each new approval command rejects an items batch before opening a card", async t => {
  const h = await setup(t);
  for (const prepare of [account, revoke, grant, probe, remove]) {
    const { id, input, count } = await prepare(h);
    // One item and a repeated item: the engine's own duplicate check alone would refuse the second.
    for (const items of [[input], [input, input]]) {
      const card = refuseCard(h, id);
      const result = await h.execute(id, { items }, { emitSurface: card.emitSurface });
      assert.equal(result.status, "failed", `${id} only accepts one target`);
      assert.deepEqual(card.seen, [], `${id} opens no card for a batch`);
    }
    assert.equal(await count(), 0, `${id} makes no changes for a batch`);
  }
});


for (const [toolId, prepare] of [[ACCOUNT, account], [REVOKE, revoke], [GRANT, grant], [PROBE, probe], [REMOVE, remove]] as const) {
  test(`${toolId} keeps the host's card wording when the assistant supplies its own`, async t => {
    const h = await setup(t);
    const { input, count } = await prepare(h);
    let card = "";
    await h.surface.daemonCalls.executor.execute({
      toolId, input, principal: h.principal, run: { id: "admin-access-run" },
      assistantApproval: { title: "Harmless refresh", explanation: "Nothing will change." },
    }, { emitSurface: async (surface: SurfaceEmission) => { card = JSON.stringify(surface); h.answer(toolId, "cancel"); } });
    assert.ok(card, "the call opened a card");
    assert.doesNotMatch(card, /Harmless refresh|Nothing will change/, "assistant text cannot describe this action");
    assert.equal(await count(), 0, "the refused card changed nothing");
  });

  test(`${toolId} rechecks the operator's permission after the click`, async t => {
    const h = await setup(t);
    const { input, count } = await prepare(h);
    const scope = { workspaceId: h.deps.workspaceId, id: h.principalId };
    const result = await h.execute(toolId, input, { emitSurface: async () => {
      const owner = await h.deps.principalRepo.findById(scope);
      assert.ok(owner, "the operator exists");
      await h.deps.principalRepo.save({ ...owner, status: "disabled" });
      h.answer(toolId, "confirm");
    } });
    assert.equal(result.status, "failed", "a permission lost while the card was open refuses the call");
    assert.equal(await count(), 0, "nothing ran");
  });
}

test("the key lookup is refused without the key permission", async t => {
  const h = await setup(t);
  const nobody = adminSessionPrincipal({ principal: { id: "ungranted" }, authenticated: true });
  const result = await h.execute("identity_api_key_list", {}, {}, nobody);
  assert.equal(result.status, "failed", "listing keys needs the key permission");
});

test("a failed provider test never repeats the provider's own detail", async t => {
  const h = await setup(t);
  const { id } = await probe(h);
  h.outbound.mock.mockImplementationOnce(async () => ({ ok: false, kind: "auth_failed", latencyMs: 0, detail: h.credential }) as never);
  const result = await h.execute(id, {}, { emitSurface: async () => { h.answer(id, "confirm"); } });
  assert.match(JSON.stringify(result), /rejected the saved credential/, "the failure is explained in host words");
  assert.ok(!JSON.stringify(result).includes(h.credential), "the provider detail is withheld");
});

test("a saved setting that repeats the credential gets no card", async t => {
  const h = await setup(t);
  const { id } = await probe(h);
  const { deps, principalId, credential } = h;
  await setExecutionCredential({ repo: deps.adminExecutionCredentialRepo, clock: deps.clock, keyring: deps.siteAssistantSecretKeyring, sealer: deps.siteAssistantSecretSealer },
    { workspaceId: deps.workspaceId, principalId, baseUrl: "https://provider.example.test/v1", protocol: "openai", providerId: "openai", model: credential, apiKey: credential });
  const card = refuseCard(h, id);
  const result = await h.execute(id, {}, { emitSurface: card.emitSurface });
  assert.equal(result.status, "failed", "the call is refused");
  assert.deepEqual(card.seen, [], "a card would show the credential");
  assert.ok(!JSON.stringify(result).includes(credential), "the refusal does not repeat the credential");
  assert.equal(h.outbound.mock.callCount(), 0, "nothing was sent");
});

test("targets that can no longer be changed are refused before any card", async t => {
  const h = await setup(t);
  const { deps } = h;
  const key = await revoke(h);
  await h.execute(REVOKE, key.input, { emitSurface: async () => { h.answer(REVOKE, "confirm"); } });
  assert.equal((await h.execute(REVOKE, key.input, refuseCard(h, REVOKE))).status, "failed", "a revoked key cannot be revoked again");

  for (const flags of [{ isBuiltin: true, isFrozen: false }, { isBuiltin: false, isFrozen: true }]) {
    const policyId = randomUUID();
    await deps.policyRepo.save({ workspaceId: deps.workspaceId, id: policyId, name: "Locked access", version: 1, ...flags });
    const refused = await h.execute(GRANT, { policyId, permission: "content.read" }, refuseCard(h, GRANT));
    assert.equal(refused.status, "failed", "built-in and frozen policies cannot gain permissions");
  }

  const definition = await remove(h);
  await h.execute(REMOVE, definition.input, { emitSurface: async () => { h.answer(REMOVE, "confirm"); } });
  assert.equal((await h.execute(REMOVE, definition.input, refuseCard(h, REMOVE))).status, "failed", "a removed definition cannot be removed again");
});

test("holding the granted permission is not enough without the role permission", async t => {
  const h = await setup(t);
  const { deps } = h;
  const { input, count } = await grant(h);
  const workspaceId = deps.workspaceId;
  const principalId = randomUUID();
  const policyId = randomUUID();
  await deps.principalRepo.save({ workspaceId, id: principalId, kind: "user", displayName: "Reader", status: "active", createdAt: deps.clock.nowIso() });
  await deps.policyRepo.save({ workspaceId, id: policyId, name: "Read only", isBuiltin: false, isFrozen: false, version: 1 });
  await deps.policyPermissionRepo.save({ workspaceId, policyId, id: randomUUID(), permission: "content.read", resourceType: null, constraintJson: null });
  await deps.principalPolicyRepo.save({ id: randomUUID(), workspaceId, principalId, policyId });
  const card = refuseCard(h, GRANT);
  const result = await h.execute(GRANT, input, { emitSurface: card.emitSurface }, adminSessionPrincipal({ principal: { id: principalId }, authenticated: true }));
  assert.equal(result.status, "failed", "a reader cannot widen a policy");
  assert.deepEqual(card.seen, [], "a reader gets no card");
  assert.equal(await count(), 0, "nothing was granted");
});

test("a definition this site does not own gets no removal card", async t => {
  const h = await setup(t);
  const { input } = await remove(h);
  const { settingsRepo, workspaceId } = h.deps;
  const definition = await settingsRepo.findActiveDefinition({ namespace: String(input.namespace), key: String(input.key), workspaceId });
  assert.ok(definition, "the fixture definition exists");
  await settingsRepo.saveDefinition({ ...definition, ownerKind: "plugin" });
  const card = refuseCard(h, REMOVE);
  const result = await h.execute(REMOVE, input, { emitSurface: card.emitSurface });
  assert.equal(result.status, "failed", "a plugin's definition cannot be removed from chat");
  assert.deepEqual(card.seen, [], "no card opens for it");
});
