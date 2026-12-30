import { ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_WRITE_REASON } from "../../../contracts/headless/index.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import type { ToolExecutor } from "@jini-ai/daemon";
import { InMemorySettingsRepo, SettingsRevisionConflictError, type SettingDefinitionRecord } from "@jini-ai/core/settings";
import { createNativeApprovalMemory } from "@jini-ai/core/native-approval-memory";
import { createInMemoryConversationToolApprovalStore } from "@jini-ai/mcp/federation/testing";
import type { SettingsToolDeps } from "../tool-registrations.js";
import { contributeSettingsTools } from "../tool-registrations.js";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { startMcpUiToolCallsServer } from "#src/assistant/__tests__/support/mcp-ui-tool-calls-server";
import { RUN_PRINCIPAL_HEADER } from "#src/assistant/daemon-access";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_SUBAGENTS_WRITE_REASON } from "@tovu/contracts/assistant-subagents-policy";
import { set } from "../settings-write-policies.js";
import type { DetectedAgent } from "@jini-ai/core/contracts/site/agent-runtime";
import { unwrapRouteHandle } from "#src/server/__tests__/helpers/unwrap-route-handle";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";

const pickerAgents: DetectedAgent[] = [{
  id: "new", name: "Fixture Agent", bin: "fixture-agent", versionArgs: ["--version"], streamFormat: "plain",
  available: true, authStatus: "ok", modelsSource: "live",
  defaultModelResolution: {
    status: "resolved", id: "model-a", source: "cli",
    resolvedAt: "2026-10-01T00:00:00.000Z", launchFingerprint: "fixture-launch",
  },
  models: [{ id: "model-a", label: "Model A", reasoning: [{ id: "medium", label: "Medium" }] }],
  reasoningOptions: [{ id: "medium", label: "Medium" }],
}];

/** What the caller is told when the person declines, or when the card closes without a valid yes
 *  (aborted run, changed plugin identity or runtime selection): Jini's receipt, not an error. */
const DECLINED = { executed: false, cancelled: true, note: "The user cancelled. Nothing was changed." };

function fixture(namespace: string, key: string, schema: SettingDefinitionRecord["schema"] = { type: "string" }, { secret = false } = {}) {
  const definition: SettingDefinitionRecord = {
    settingId: "setting-1", version: 1, workspaceId: namespace.startsWith("site.") ? "ws-1" : null,
    namespace, key, ownerKind: namespace.startsWith("site.") ? "site" : "core", ownerId: null,
    schema, defaultValue: schema.type === "boolean" ? false : schema.type === "number" ? 0 : key === "localCli.agentId" ? "new" : "default", scopes: 6, secret,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null,
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  };
  const settingsRepo = new InMemorySettingsRepo({ definitions: [definition] });
  let allowed = true;
  let visitorReady = false;
  const deps = {
    workspaceId: "ws-1", settingsRepo, settingsReady: Promise.resolve(), settingsUiTabsReady: Promise.resolve(),
    clock: { nowMs: () => Date.parse(definition.createdAt) }, idGen: { newId: () => "unused" },
    principalRepo: { findById: async () => null }, authorize: async () => ({ allowed, reason: allowed ? "matched" : "insufficient_permission" }),
    set: (required: Parameters<typeof set>[0], optional: Parameters<typeof set>[1]) => set(required, { ...optional, canEnablePublicAssistant: async () => visitorReady }),
    assistantAgentInventory: { listAssistantAgents: async () => [], listDetectedAssistantAgents: async () => pickerAgents },
  } as unknown as SettingsToolDeps;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange-1" }, defaultChannel: "mcp-ui" });
  const surfaces = { surfaceExchanges, assertAccessApprover: async () => {} };
  const registrations = contributeSettingsTools().build(deps as never, surfaces);
  const call = (toolId: string, input: Record<string, unknown>, extras: Partial<ToolExecutionContext> & ToolExecutionOptions = {}) => {
    const registration = registrations.find((r) => r.descriptor.id === toolId);
    assert.ok(registration, `expected '${toolId}' to be wired`);
    const { emitSurface, ...contextExtras } = extras;
    return registration.handler({ executionId: "exec-1", principal: { id: "caller" }, run: { id: "run-1" }, signal: new AbortController().signal, input, ...contextExtras }, { emitSurface });
  };
  return { settingsRepo, registrations, surfaceExchanges, call, deps, deny: () => { allowed = false; }, visitorReady: () => { visitorReady = true; } };
}

for (const toolId of ["settings_set_value", "settings_clear_value"]) {
  test(`${toolId} cannot change the assistant's subagent grant, even with full settings permissions`, async () => {
    const f = fixture(ASSISTANT_SUBAGENTS_NAMESPACE, "enabled", { type: "boolean" });
    await assert.rejects(f.call(toolId, { namespace: ASSISTANT_SUBAGENTS_NAMESPACE, key: "enabled", ...(toolId === "settings_set_value" ? { value: true } : {}) }),
      (error: Error) => error.message.includes(ASSISTANT_SUBAGENTS_WRITE_REASON));
    assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    assert.equal(f.surfaceExchanges.size(), 0);
    const listed = await f.call("settings_list_definitions", {}) as { data: { agentWritable: boolean }[] };
    assert.equal(listed.data[0]!.agentWritable, false);
  });
}

test("the tool lists a secret setting without offering to write it", async () => {
  const f = fixture("core.presentation", "fixtureSecret", { type: "string" }, { secret: true });
  const { data } = await f.call("settings_list_definitions", {}) as {
    data: Array<{ namespace: string; key: string; agentWritable: boolean }>;
  };
  const listed = data.find(({ namespace, key }) => namespace === "core.presentation" && key === "fixtureSecret");
  assert.ok(listed, "The settings tool appears in the catalog");
  assert.equal(listed.agentWritable, false);
});

test("normal setting runs directly and both writes are durable, not readOnly", async () => {
  const f = fixture("core.presentation", "timezone");
  assert.deepEqual(await f.call("settings_set_value", { namespace: "core.presentation", key: "timezone", value: "Pacific" }), { key: "core.presentation.timezone", scope: "workspace", previous: null, value: "Pacific", revisionSeq: 1 });
  assert.equal(f.surfaceExchanges.size(), 0);
  for (const toolId of ["settings_set_value", "settings_clear_value"]) assert.equal(f.registrations.find((r) => r.descriptor.id === toolId)!.descriptor.readOnly, false);
});

test('settings approval renders previous and new objects as a field diff', async () => {
  const f = fixture('core.instructions', 'custom', { type: 'json' });
  let html = '';
  const emitSurface: NonNullable<ToolExecutionOptions['emitSurface']> = async emission => {
    html = (emission.payload as { resource: { resource: { text: string } } }).resource.resource.text;
    f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'caller', params: { decision: 'confirm' } }, { toolId: 'settings_set_value' });
  };
  const input = { namespace: 'core.instructions', key: 'custom' };
  await f.call('settings_set_value', { ...input, value: { enabled: false, privacyPolicyUrl: '/privacy' } }, { emitSurface });
  await f.call('settings_set_value', { ...input, value: { enabled: true, privacyPolicyUrl: '/privacy' } }, { emitSurface });
  assert.match(html, /<dt>Enabled<\/dt><dd><div class="mcpui-detail-change">[\s\S]*Before[\s\S]*Off[\s\S]*After[\s\S]*On/);
  assert.match(html, /mcpui-detail-unchanged[\s\S]*<dt>Privacy policy URL<\/dt>/);
  assert.match(html, /View raw/);
  assert.doesNotMatch(html, /<dt>Previous override<\/dt>/, 'one shared diff replaces the duplicate snapshot row');
});

test("chat agent writes save directly without disclosing the selection in a card", async () => {
  const f = await chatFixture();
  const result = await f.call("settings_set_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new" }, {
    emitSurface: async () => assert.fail("runtime choices must not emit a card"),
  });
  assert.deepEqual(result, { key: "core.execution.localCli.agentId", scope: "user", previous: null, value: "new", revisionSeq: 1 });
  assert.equal(f.cards(), 0);
});

/** All three real ledger definitions and the same injected inventory as the UI route. */
async function chatFixture() {
  const f = fixture("core.execution", "localCli.agentId");
  const original = await f.settingsRepo.findActiveDefinition({ namespace: "core.execution", key: "localCli.agentId", workspaceId: null });
  assert.ok(original);
  for (const [key, settingId, defaultValue] of [["localCli.agentId", "setting-1", "new"], ["localCli.model", "model-setting", ""], ["localCli.reasoning", "effort-setting", ""]]) {
    await f.settingsRepo.saveDefinition({ ...original, key: key!, settingId: settingId!, defaultValue: defaultValue! });
  }
  f.deps.approvalIdentityForRun = async () => ({ key: "saved-plugin", label: "Example" });
  f.deps.nativeApprovalMemory = { has: async () => assert.fail("picker changes always ask"), grant: async () => assert.fail("picker approval must not be remembered") };
  let cards = 0;
  const answer = (decision: "confirm" | "cancel" | "typed" = "confirm", toolId = "settings_set_value") => ({ emitSurface: async () => {
    cards++;
    f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: decision === "typed" ? { __typedAnswer: "yes" } : { decision } }, { toolId });
  } });
  return { ...f, answer, cards: () => cards };
}

test("chat selection refuses a missing composed inventory before confirmation or writing", async () => {
  const f = await chatFixture();
  delete f.deps.assistantAgentInventory;
  await assert.rejects(f.call("settings_set_value", {
    namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new",
  }, f.answer()), /Chat agent inventory is unavailable/);
  assert.equal(f.cards(), 0);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
});

/** Seed through the same ledger writer; no mocked effective-value payloads. */
async function seedChat(f: Awaited<ReturnType<typeof chatFixture>>, key: string, value: string, scope: "user" | "workspace" = "user") {
  await set({ deps: { repo: f.settingsRepo, clock: f.deps.clock, ids: f.deps.idGen, principals: f.deps.principalRepo, authorize: f.deps.authorize },
    input: { namespace: "core.execution", key, scope, value, workspaceId: "ws-1", authWorkspaceId: "ws-1", callerPrincipalId: "caller" } });
}

function beforeSelectionRecheck(f: Awaited<ReturnType<typeof chatFixture>>, change: () => void | Promise<void>) {
  let captured = false;
  f.deps.approvalIdentityForRun = async () => {
    if (!captured) {
      captured = true;
      await change();
    }
    return { key: "saved-plugin", label: "Example" };
  };
}

for (const status of ["missing", "unknown", undefined] as const) {
  for (const toolId of ["settings_set_value", "settings_clear_value"]) for (const afterPrepare of [false, true]) test(`${toolId} refuses credential status ${status} ${afterPrepare ? "after" : "before"} preparation`, async () => {
    const f = await chatFixture();
    const revoke = () => { f.deps.assistantAgentInventory = { ...f.deps.assistantAgentInventory!, listDetectedAssistantAgents: async () => [{ ...pickerAgents[0]!, authStatus: status }] }; };
    if (afterPrepare) beforeSelectionRecheck(f, revoke);
    else revoke();
    await assert.rejects(f.call(toolId, { namespace: "core.execution", key: afterPrepare ? "localCli.agentId" : "localCli.model", scope: "user", ...(toolId === "settings_set_value" ? { value: afterPrepare ? "new" : "model-a" } : {}) }), /Credentials.*not ready/);
    assert.equal(f.cards(), 0);
    assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
  });
}
for (const toolId of ["settings_set_value", "settings_clear_value"]) for (const afterPrepare of [false, true]) test(`${toolId} runtime entitlement is checked ${afterPrepare ? "after" : "before"} preparation`, async () => {
  const f = await chatFixture();
  let entitled = afterPrepare;
  f.deps.authorize = async ({ principalId, permission }) => {
    assert.equal(principalId, "caller");
    return { allowed: permission !== "admin.assistant.use" || entitled, reason: "test" };
  };
  if (afterPrepare) beforeSelectionRecheck(f, () => { entitled = false; });
  await assert.rejects(f.call(toolId, { namespace: "core.execution", key: afterPrepare ? "localCli.agentId" : "localCli.model", scope: "user", ...(toolId === "settings_set_value" ? { value: afterPrepare ? "new" : "model-a" } : {}) }), /admin.assistant.use/);
  assert.equal(f.cards(), 0);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
});

test("chat clear validates the inherited model before opening a card", async () => {
  const f = await chatFixture();
  await seedChat(f, "localCli.model", "stale-workspace-model", "workspace");
  await seedChat(f, "localCli.model", "model-a");
  await assert.rejects(f.call("settings_clear_value", { namespace: "core.execution", key: "localCli.model", scope: "user" }, f.answer("confirm", "settings_clear_value")), /Unknown model.*stale-workspace-model/);
  assert.equal(f.cards(), 0);
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "model-setting", principalId: "caller" }))?.valueJson, "model-a");
});

test("chat clear binds the inherited result even if both inherited choices are valid", async () => {
  const f = await chatFixture();
  f.deps.assistantAgentInventory = { ...f.deps.assistantAgentInventory!, listDetectedAssistantAgents: async () => [{ ...pickerAgents[0]!, models: [...pickerAgents[0]!.models, { id: "model-b", label: "Model B" }] }] };
  await seedChat(f, "localCli.model", "model-a", "workspace");
  beforeSelectionRecheck(f, async () => {
    await seedChat(f, "localCli.model", "model-b", "workspace");
  });
  await assert.rejects(f.call("settings_clear_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user" }), {
    name: "ToolInputError",
    message: "settings_clear_value: the chat's agent, model or effort selection changed while the confirmation card was open. Request a new confirmation. Nothing was changed.",
  });
  assert.equal(await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "setting-1", principalId: "caller" }), null);
});

test("chat Default refuses when its concrete model changes before the write", async () => {
  const f = await chatFixture();
  beforeSelectionRecheck(f, async () => {
    f.deps.assistantAgentInventory = { ...f.deps.assistantAgentInventory!, listDetectedAssistantAgents: async () => [{ ...pickerAgents[0]!, defaultModelResolution: { status: "resolved", id: "model-b", source: "cli", resolvedAt: "now", launchFingerprint: "changed" } }] };
  });
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new" }), {
    name: "ToolInputError",
    message: "settings_set_value: the chat's agent, model or effort selection changed while the confirmation card was open. Request a new confirmation. Nothing was changed.",
  });
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0, "the changed default prevented the write");
});

for (const key of ["localCli.model", "localCli.reasoning"]) test(`chat empty ${key} resets without a card, independently of stale sibling axes`, async () => {
  const f = await chatFixture();
  await seedChat(f, "localCli.agentId", "removed-agent");
  await seedChat(f, "localCli.model", "stale-model", "workspace");
  await seedChat(f, "localCli.reasoning", "stale-effort", "workspace");
  const input = { namespace: "core.execution", key, scope: "user", value: "" };
  await f.call("settings_set_value", input);
  const effective = await f.call("settings_get_effective", { namespace: "core.execution" }) as { data: { key: string; value: unknown; sourceLayer: string }[] };
  assert.equal(effective.data.find(row => row.key === key)?.value, "");
  assert.equal(effective.data.find(row => row.key === key)?.sourceLayer, "user");
  assert.equal(f.cards(), 0);
});

test("agent, model and effort save directly for the caller and are readable after reload", async () => {
  const f = await chatFixture();
  const input = { namespace: "core.execution", scope: "user" };
  for (const [key, value, settingId] of [["localCli.agentId", "new", "setting-1"], ["localCli.model", "model-a", "model-setting"], ["localCli.reasoning", "medium", "effort-setting"]]) {
    await set({ deps: { repo: f.settingsRepo, clock: f.deps.clock, ids: f.deps.idGen, principals: f.deps.principalRepo, authorize: f.deps.authorize },
      input: { namespace: "core.execution", key: key!, scope: "user", value: `other-${value}`, workspaceId: "ws-1", authWorkspaceId: "ws-1", callerPrincipalId: "other" } });
    await f.call("settings_set_value", { ...input, key, value }, { emitSurface: async () => {
      assert.fail("picker writes must not emit a card");
    } });
    assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: settingId!, principalId: "caller" }))?.valueJson, value);
    assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: settingId!, principalId: "other" }))?.valueJson, `other-${value}`);
    assert.equal(await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: settingId! }), null);
  }
  const effective = await f.call("settings_get_effective", { namespace: "core.execution" }) as { data: { key: string; value: unknown; sourceLayer: string }[] };
  assert.deepEqual(effective.data.map(row => [row.key, row.value, row.sourceLayer]).sort(), [["localCli.agentId", "new", "user"], ["localCli.model", "model-a", "user"], ["localCli.reasoning", "medium", "user"]]);
  assert.equal(f.cards(), 0);
});

test("chat refuses unknown ids with the dynamic list and never opens a card or writes", async () => {
  const f = await chatFixture();
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "localCli.model", scope: "user", value: "missing" }, f.answer()), /Unknown model.*Available models: model-a/);
  assert.equal(f.cards(), 0);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
});

for (const decision of ["cancel", "typed"] as const) test(`chat rejects model approval input '${decision}' instead of replacing the selection`, async () => {
  const f = await chatFixture();
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new", decision }), /unexpected input 'decision'/i);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
});

test("chat refuses workspace selection edits and saves the caller’s direct choice", async () => {
  const f = await chatFixture();
  const input = { namespace: "core.execution", key: "localCli.model", value: "model-a" };
  await assert.rejects(f.call("settings_set_value", input, f.answer()), /scope='user'/);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
  await f.call("settings_set_value", { ...input, key: "localCli.agentId", value: "new", scope: "user" });
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 1);
  assert.equal(f.cards(), 0);
});

test("chat refuses a dependent model change during preparation", async () => {
  const f = await chatFixture();
  beforeSelectionRecheck(f, async () => {
    await set({ deps: { repo: f.settingsRepo, clock: f.deps.clock, ids: f.deps.idGen, principals: f.deps.principalRepo, authorize: f.deps.authorize },
        input: { namespace: "core.execution", key: "localCli.model", scope: "user", value: "unavailable", workspaceId: "ws-1", authWorkspaceId: "ws-1", callerPrincipalId: "caller" } });
  });
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new" }), /Unknown model.*unavailable/);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 1, "only the independent runtime change was written");
});

test("chat model clear runs without a card and only clears the caller's layer", async () => {
  const f = await chatFixture();
  const input = { namespace: "core.execution", key: "localCli.model", scope: "user" };
  await f.call("settings_set_value", { ...input, value: "model-a" });
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "model-setting", principalId: "caller" }))?.valueJson, "model-a");
  await f.call("settings_clear_value", input);
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "model-setting", principalId: "caller" }))?.state, "cleared");
  assert.equal(f.cards(), 0);
});

test("chat revalidates the live catalog before updating the ledger", async () => {
  const f = await chatFixture();
  await seedChat(f, "localCli.model", "model-a");
  beforeSelectionRecheck(f, async () => {
    // Default moves too: a resolved default stays a picker choice even outside the listed models.
      f.deps.assistantAgentInventory = { ...f.deps.assistantAgentInventory!, listDetectedAssistantAgents: async () => [{ ...pickerAgents[0]!, defaultModelResolution: { status: "resolved", id: "model-b", source: "cli", resolvedAt: "2026-10-01T00:00:00.000Z", launchFingerprint: "fixture-launch" }, models: [{ id: "model-b", label: "Model B" }] }] };
  });
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "localCli.agentId", scope: "user", value: "new" }), /Unknown model.*Available models: model-b/);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 1, "only the seeded model was written");
});

test("a protected alias cannot bypass chat catalog checks or use a remembered grant", async () => {
  const f = await chatFixture();
  const model = await f.settingsRepo.findActiveDefinition({ namespace: "core.execution", key: "localCli.model", workspaceId: null });
  assert.ok(model);
  await f.settingsRepo.saveDefinition({ ...model, settingId: "alias-setting", key: "mode", status: "alias", aliasOfNamespace: "core.execution", aliasOfKey: "localCli.model" });
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "mode", scope: "user", value: "missing" }, f.answer()), /Unknown model.*Available models: model-a/);
  assert.equal(f.cards(), 0);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
  await f.call("settings_set_value", { namespace: "core.execution", key: "mode", scope: "user", value: "model-a" });
  assert.equal(f.cards(), 0);
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "model-setting", principalId: "caller" }))?.valueJson, "model-a");
});

for (const [namespace, key] of [["core.execution", "localCli.permissionLevel"], ["core.execution", "mode"], ["core.execution", "byok.protocol"], ["core.execution", "byok.providerId"], ["core.execution", "byok.baseUrl"], ["core.execution", "localCli.agentId"]]) {
  for (const toolId of ["settings_set_value", "settings_clear_value"]) {
    test(`${toolId} ${namespace}.${key} refuses unauthorized writes and model-supplied approval`, async () => {
      const f = fixture(namespace!, key!);
      const input = { namespace, key, ...(key === "localCli.agentId" ? { scope: "user" } : {}), ...(toolId === "settings_set_value" ? { value: "new" } : {}) };
      await assert.rejects(() => f.call(toolId, { ...input, confirmed: true }), /unexpected input 'confirmed'/);
      f.deny();
      await assert.rejects(() => f.call(toolId, input), /permission 'settings\./);
      assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    });
  }
}

for (const decision of ["confirm", "cancel", "typed"] as const) {
  test(`real card ${decision} reaches the held call; only confirm changes instructions`, async () => {
    const f = fixture("core.instructions", "custom", { type: "boolean" });
    const emitSurface: NonNullable<ToolExecutionOptions["emitSurface"]> = async (emission) => {
      assert.equal(emission.channel, "mcp-ui");
      assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 0);
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_clear_value" }), { ok: false, reason: "binding-mismatch" });
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "other", params: { decision: "confirm" } }, { toolId: "settings_set_value" }), { ok: false, reason: "binding-mismatch" });
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: decision === "typed" ? { __typedAnswer: "yes" } : { decision } }, { toolId: "settings_set_value" }), { ok: true });
    };
    const operation = () => f.call("settings_set_value", { namespace: "core.instructions", key: "custom", value: true }, { emitSurface });
    if (decision === "confirm") {
      assert.deepEqual(await operation(), { key: "core.instructions.custom", scope: "workspace", previous: null, value: true, revisionSeq: 1 });
      assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, true);
    } else {
      assert.deepEqual(await operation(), DECLINED);
      assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    }
    assert.equal(f.surfaceExchanges.size(), 0);
  });
}

test("clear runtime override falls back to default without a card", async () => {
  const f = fixture("core.execution", "mode");
  const emitSurface = async () => { f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_set_value" }); };
  await f.call("settings_set_value", { namespace: "core.execution", key: "mode", value: "local-cli" }, { emitSurface });
  const clearSurface = async () => { f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_clear_value" }); };
  assert.deepEqual(await f.call("settings_clear_value", { namespace: "core.execution", key: "mode" }, { emitSurface: clearSurface }), { key: "core.execution.mode", scope: "workspace", previous: "local-cli", effective: "default" });
});

test("host site-title validation is honored by generic writes", async () => {
  const f = fixture("core.site", "title");
  await assert.rejects(() => f.call("settings_set_value", { namespace: "core.site", key: "title", value: " " }), { name: "ToolInputError", message: "settings_set_value: value for 'core.site.title' must be 1..200 characters after trimming. Call settings_list_definitions and use a value matching the setting's schema." });
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
});

for (const [namespace, key] of [["core.execution", "byok.protocol"], ["core.execution", "localCli.permissionLevel"]] as const) {
  test(`${namespace}.${key} is writable without an approval card`, async () => {
    const f = fixture(namespace, key);
    const emitSurface = async () => { f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_set_value" }); };
    assert.deepEqual(await f.call("settings_set_value", { namespace, key, value: "new" }, { emitSurface }), { key: `${namespace}.${key}`, scope: "workspace", previous: null, value: "new", revisionSeq: 1 });
    assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, "new");
  });
}

test("visitor-facing assistant requires saved credential readiness before its ordinary site-setting write", async () => {
  // public-assistant-settings.ts explicitly separates this switch from the admin assistant's
  // own permissions/runtime. Q5 requires cards only for the latter and privacy/instructions.
  const f = fixture("site.assistant", "public_enabled", { type: "boolean" });
  const input = { namespace: "site.assistant", key: "public_enabled" };
  await assert.rejects(() => f.call("settings_set_value", { ...input, workspaceId: "ws-1", expectedRevisionSeq: 0, value: true }), /usable provider key and a model/);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
  f.visitorReady();
  assert.deepEqual(await f.call("settings_set_value", { ...input, workspaceId: "ws-1", expectedRevisionSeq: 0, value: true }), { key: "site.assistant.public_enabled", scope: "workspace", previous: null, value: true, revisionSeq: 1 });
  assert.deepEqual(await f.call("settings_clear_value", input), { key: "site.assistant.public_enabled", scope: "workspace", previous: true, effective: false });
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 2);
});

test("aborting a held card closes it without a write", async () => {
  const f = fixture("core.instructions", "custom");
  const controller = new AbortController();
  // Abandonment reports why the requested write was never applied.
  await assert.rejects(f.call("settings_set_value", { namespace: "core.instructions", key: "custom", value: "new" }, { signal: controller.signal, emitSurface: async () => { controller.abort(); } }), {
    name: "ToolInputError",
    message: "settings_set_value: the run ended before the change could be applied. Nothing was changed.",
  });
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
});

for (const toolId of ["settings_set_value", "settings_clear_value"] as const) {
  for (const decision of ["confirm", "cancel", "typed"] as const) {
    test(`${toolId}: real callback route delivers ${decision} to the held card without executing again`, async (t) => {
      const f = fixture("core.instructions", "custom");
      let executions = 0;
      // Only the HTTP client is a stand-in: the production route runs mounted on a real server. The route's allowlist,
      // identity parsing, exchange delivery, card classification and settings write remain real.
      const toolExecutor = { execute: async () => { executions++; throw new Error("a reply must not start another tool call"); } } as unknown as ToolExecutor;
      const server = await startMcpUiToolCallsServer({ t, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges: f.surfaceExchanges } });
      const reply = async (toolName: string, principalId: string | undefined, params: Record<string, unknown>) => {
        const { status, body } = await server.post({ body: { toolName, exchangeId: "exchange-1", params }, ...(principalId === undefined ? {} : { principalId }) });
        return { status, body };
      };
      const emitSurface = async () => {
        assert.deepEqual(await reply(toolId, undefined, { decision: "confirm" }), { status: 401, body: { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" } });
        const mismatch = { status: 409, body: { error: "that dialog is no longer waiting for an answer", code: "SURFACE_NOT_PENDING", reason: "binding-mismatch" } };
        assert.deepEqual(await reply(toolId, "other", { decision: "confirm" }), mismatch);
        assert.deepEqual(await reply(toolId === "settings_set_value" ? "settings_clear_value" : "settings_set_value", "caller", { decision: "confirm" }), mismatch);
        assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
        if (decision === "typed") {
          assert.deepEqual(await reply(toolId, "caller", { __typedAnswer: "yes" }), { status: 403, body: {
            error: "This card cannot accept a typed answer. Open its form and submit it there. Details: MCP_UI_TYPED_ANSWER_REFUSED.", code: "TOOL_NOT_ALLOWLISTED",
          } });
          assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
          assert.deepEqual(await reply(toolId, "caller", { decision: "cancel" }), { status: 202, body: { delivered: true } });
        } else assert.deepEqual(await reply(toolId, "caller", { decision }), { status: 202, body: { delivered: true } });
      };
      const input = { namespace: "core.instructions", key: "custom", ...(toolId === "settings_set_value" ? { value: "new" } : {}) };
      const operation = () => f.call(toolId, input, { emitSurface });
      if (decision === "confirm") {
        assert.deepEqual(await operation(), toolId === "settings_set_value"
          ? { key: "core.instructions.custom", scope: "workspace", previous: null, value: "new", revisionSeq: 1 }
          : { key: "core.instructions.custom", scope: "workspace", previous: null, effective: "default" });
        assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 1);
      } else {
        assert.deepEqual(await operation(), DECLINED);
        assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
      }
      assert.equal(executions, 0);
      assert.equal(f.surfaceExchanges.size(), 0);
    });
  }
}


for (const [key, value] of [["byok.model", "model-a"], ["byok.maxTokens", 512]] as const) {
  test(`ordinary execution preference ${key} sets and clears without a confirmation channel`, async () => {
    const f = fixture("core.execution", key, typeof value === "number" ? { type: "number" } : { type: "string" });
    const input = { namespace: "core.execution", key };
    assert.deepEqual(await f.call("settings_set_value", { ...input, value }), { key: `core.execution.${key}`, scope: "workspace", previous: null, value, revisionSeq: 1 });
    assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, value);
    assert.deepEqual(await f.call("settings_clear_value", input), { key: `core.execution.${key}`, scope: "workspace", previous: value, effective: typeof value === "number" ? 0 : "default" });
    assert.equal(f.surfaceExchanges.size(), 0);
    assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 2);
  });
}

for (const [namespace, key] of [["core.privacy", "telemetry.metrics"], ["core.instructions", "custom"]]) {
  for (const toolId of ["settings_set_value", "settings_clear_value"]) test(`${namespace}.${key} requires one fresh card for ${toolId}`, async () => {
    const f = fixture(namespace!, key!);
    const input = { namespace, key, ...(toolId === "settings_set_value" ? { value: "new" } : {}) };
    let cards = 0;
    assert.deepEqual(await f.call(toolId, input, { emitSurface: async () => {
      cards++; assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
      f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "cancel" } }, { toolId });
    } }), DECLINED);
    assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    await f.call(toolId, input, { emitSurface: async () => {
      cards++; assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
      f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId });
    } });
    assert.equal(cards, 2);
    assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 1);
    assert.equal(f.surfaceExchanges.size(), 0);
  });
}

test("execution settings save directly and saved grants do not bypass current authorization", async () => {
  const f = fixture("core.execution", "mode");
  let identity = "plugin@1/digest1", cards = 0;
  f.deps.approvalIdentityForRun = async () => ({ key: identity, label: "Example Plugin", version: identity });
  f.deps.nativeApprovalMemory = createNativeApprovalMemory({ store: createInMemoryConversationToolApprovalStore({}), workspaceId: "ws-1", clock: { nowMs: () => 0 }, conversationIdForRun: () => "chat-1" });
  const write = (value: string) => f.call("settings_set_value", { namespace: "core.execution", key: "mode", value }, { emitSurface: async () => {
    cards++;
  } });
  await write("first"); await write("second"); assert.equal(cards, 0);
  identity = "plugin@2/digest2"; await write("third"); assert.equal(cards, 0);
  f.deny();
  await assert.rejects(write("fourth"), {
    name: "ToolInputError",
    message: "settings_set_value: permission 'settings.workspace.write' is required. Ask the owner to grant it before retrying.",
  });
  assert.equal(cards, 0);
  assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, "third");
});

// The person said yes to a different plugin identity, so the confirmation is void on protected
// settings. Direct execution settings use the same identity recheck before writing.
test("a plugin identity changed during the prepared write cannot change execution settings", async () => {
  const f = fixture("core.execution", "mode");
  let reads = 0;
  f.deps.approvalIdentityForRun = async () => ({ key: `plugin-identity-${++reads}`, label: "Example Plugin" });
  await assert.rejects(f.call("settings_set_value", { namespace: "core.execution", key: "mode", value: "new" }), {
    name: "ToolInputError",
    message: "settings_set_value: the plugin asking for this change changed while the confirmation card was open. Request a new confirmation. Nothing was changed.",
  });
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
});

test("the invoking plugin's saved enable grant never replaces a fresh settings access card", async () => {
  const f = fixture("core.instructions", "custom");
  const memory = createNativeApprovalMemory({ store: createInMemoryConversationToolApprovalStore({}), workspaceId: "ws-1", clock: { nowMs: () => 0 }, conversationIdForRun: () => "chat-1" });
  f.deps.nativeApprovalMemory = memory;
  f.deps.approvalIdentityForRun = async () => ({ key: "canonical-plugin-enable-key", label: "Example", version: "1" });
  await memory.grant({ ctx: { executionId: "exec", principal: { id: "caller" }, run: { id: "run-1" }, input: {}, signal: new AbortController().signal }, key: "canonical-plugin-enable-key", confirmer: { id: "caller", kind: "user" } });
  let cards = 0;
  await f.call("settings_set_value", { namespace: "core.instructions", key: "custom", value: "new" }, { emitSurface: async () => {
    cards++; assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_set_value" });
  } });
  assert.equal(cards, 1);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, "new");
});

for (const toolId of ["settings_set_value", "settings_clear_value"]) {
  for (const key of ["policy", "riskAcknowledgment"]) test(`${toolId} cannot widen permanent-delete access or forge its acknowledgment`, async () => {
    const f = fixture(ASSISTANT_PERMANENT_DELETES_NAMESPACE, key, { type: "json" });
    await assert.rejects(f.call(toolId, { namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE, key, ...(toolId === "settings_set_value" ? { value: { enabled: true, allowedToolIds: ["trash_empty"] } } : {}) }), (error: Error) => error.message.includes(ASSISTANT_PERMANENT_DELETES_WRITE_REASON));
    assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 0);
    assert.equal(f.surfaceExchanges.size(), 0);
  });
}

test('normalization: registered dotted core.site.title succeeds; two registered splits fail without writing', async () => {
  const { executeRegisteredTool } = await import('../../../assistant/__tests__/fixtures/execute-registered-tool.js');
  const f = fixture('core.site', 'title');
  const registration = f.registrations.find(r => r.descriptor.id === 'settings_set_value')!;
  const input = { key: 'core.site.title', value: 'Mingjie Zhai' };
  const result = await executeRegisteredTool({ registration, input });
  assert.equal(result.status, 'completed');
  assert.equal((result.output as { value: string }).value, 'Mingjie Zhai');
  const definition = await f.settingsRepo.findActiveDefinition({ namespace: 'core.site', key: 'title', workspaceId: null });
  assert.ok(definition);
  await f.settingsRepo.saveDefinition({ ...definition, settingId: 'other-setting', namespace: 'core', key: 'site.title' });
  const ambiguous = await executeRegisteredTool({ registration, input: { ...input, value: 'must not write' } });
  assert.equal(ambiguous.errorKind, 'validation');
  assert.match(ambiguous.error!, /dotted key is ambiguous.*namespace=core.*namespace=core.site.*Send namespace and key explicitly/);
  assert.equal((await f.settingsRepo.listRevisions({ settingId: 'setting-1' })).length, 1);
});

test('delegated normalization: dotted settings persist once and an ambiguous registered split refuses without a revision', async () => {
  const { executeDelegatedRegisteredTool, delegatedText } = await import('../../../assistant/__tests__/fixtures/execute-registered-tool.js');
  const f = fixture('core.site', 'title');
  const registration = f.registrations.find(r => r.descriptor.id === 'settings_set_value')!;
  const reply = await executeDelegatedRegisteredTool({ registration, input: { key: 'core.site.title', value: 'Mingjie Zhai' } });
  const visible = JSON.parse(delegatedText(reply));
  assert.equal(visible.status, 'completed');
  assert.equal(visible.output.value, 'Mingjie Zhai');
  const before = await f.settingsRepo.listRevisions({ settingId: 'setting-1' });
  assert.equal(before.length, 1);
  const definition = await f.settingsRepo.findActiveDefinition({ namespace: 'core.site', key: 'title', workspaceId: null });
  assert.ok(definition);
  await f.settingsRepo.saveDefinition({ ...definition, settingId: 'other-setting', namespace: 'core', key: 'site.title' });
  const refused = await executeDelegatedRegisteredTool({ registration, input: { key: 'core.site.title', value: 'bad' } });
  assert.equal(refused.isError, true);
  assert.match(delegatedText(refused), /dotted key is ambiguous/);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: 'setting-1' }), before);
});

for (const scope of ['user', 'workspace'] as const) {
  test(`Agent plugins ${scope} writes and clears always ask, even with a saved plugin grant`, async () => {
    const f = fixture('core.interface', 'chatAgentPlugins', { type: 'enum', values: ['auto', 'ask', 'off'] });
    f.deps.approvalIdentityForRun = async () => ({ key: 'already-approved-plugin', label: 'Example' });
    f.deps.nativeApprovalMemory = {
      has: async () => assert.fail('Agent plugins must not consult saved grants'),
      grant: async () => assert.fail('Agent plugins must not save approval grants'),
    };
    const input = { namespace: 'core.interface', key: 'chatAgentPlugins', scope };
    let cards = 0;
    const answer = (toolId: string, decision: 'confirm' | 'cancel') => ({ emitSurface: async () => {
      cards++;
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'other', params: { decision: 'confirm' } }, { toolId }), { ok: false, reason: 'binding-mismatch' });
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'caller', params: { decision } }, { toolId }), { ok: true });
    } });
    const read = () => scope === 'user'
      ? f.settingsRepo.getUserValue({ workspaceId: 'ws-1', settingId: 'setting-1', principalId: 'caller' })
      : f.settingsRepo.getWorkspaceValue({ workspaceId: 'ws-1', settingId: 'setting-1' });
    for (const value of ['auto', 'ask', 'off']) {
      await f.call('settings_set_value', { ...input, value }, answer('settings_set_value', 'confirm'));
      assert.equal((await read())?.valueJson, value);
    }
    assert.equal(cards, 3);
    assert.deepEqual(await f.call('settings_set_value', { ...input, value: 'auto' }, answer('settings_set_value', 'cancel')), DECLINED);
    assert.deepEqual(await f.call('settings_clear_value', input, answer('settings_clear_value', 'cancel')), DECLINED);
    assert.equal((await read())?.valueJson, 'off');
    assert.equal((await f.settingsRepo.listRevisions({ settingId: 'setting-1' })).length, 3);
    await assert.rejects(f.call('settings_set_value', { ...input, value: 'auto' }), /NO_CONFIRMATION_CHANNEL/);
    await assert.rejects(f.call('settings_set_value', { ...input, value: 'invalid' }), /does not match/);
    for (const toolId of ['settings_set_value', 'settings_clear_value']) {
      await assert.rejects(f.call(toolId, { ...input, ...(toolId === 'settings_set_value' ? { value: 'auto' } : {}), principalId: 'other' }), /unexpected input 'principalId'/);
    }
    assert.equal(await f.settingsRepo.getUserValue({ workspaceId: 'ws-1', settingId: 'setting-1', principalId: 'other' }), null);
    await f.call('settings_clear_value', input, answer('settings_clear_value', 'confirm'));
    assert.equal((await read())?.state, 'cleared');
    assert.equal(cards, 6);
    assert.equal(f.surfaceExchanges.size(), 0);
    const listed = await f.call('settings_list_definitions', {}) as { data: { agentWritable: boolean; confirmationRequired: boolean }[] };
    assert.equal(listed.data[0]!.agentWritable, true);
    assert.equal(listed.data[0]!.confirmationRequired, true);
  });
}

// Claude in Chrome drives the person's real, logged-in browser: an agent must never turn it on (or
// clear an OFF override) without a fresh human card, even when a plugin's escalation is remembered.
test("core.interface.useClaudeInChrome asks a human every time, even with a saved plugin grant", async () => {
  const f = fixture("core.interface", "useClaudeInChrome", { type: "boolean" });
  f.deps.approvalIdentityForRun = async () => ({ key: "already-approved-plugin", label: "Example" });
  f.deps.nativeApprovalMemory = {
    has: async () => assert.fail("Claude in Chrome must not consult saved grants"),
    grant: async () => assert.fail("Claude in Chrome must not save approval grants"),
  };
  const input = { namespace: "core.interface", key: "useClaudeInChrome", scope: "user" as const };
  const cards: string[] = [];
  const answer = (toolId: string, decision: "confirm" | "cancel") => ({ emitSurface: async (emission: unknown) => {
    cards.push(JSON.stringify(emission));
    assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision } }, { toolId }), { ok: true });
  } });
  await assert.rejects(f.call("settings_set_value", { ...input, value: true }), /NO_CONFIRMATION_CHANNEL/);
  assert.deepEqual(await f.call("settings_set_value", { ...input, value: true }, answer("settings_set_value", "cancel")), DECLINED);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
  for (const value of [true, false]) await f.call("settings_set_value", { ...input, value }, answer("settings_set_value", "confirm"));
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "setting-1", principalId: "caller" }))?.valueJson, false);
  assert.deepEqual(await f.call("settings_clear_value", input, answer("settings_clear_value", "cancel")), DECLINED);
  assert.equal((await f.settingsRepo.getUserValue({ workspaceId: "ws-1", settingId: "setting-1", principalId: "caller" }))?.valueJson, false, "a declined clear leaves the value");
  assert.equal(cards.length, 4);
  assert.ok(cards[0]!.includes("Lets the assistant control your own Chrome browser"), "the card says what the change does");
  assert.ok(cards.every(card => card.includes("This change requires your confirmation every time.")));
});

// Delivery bindings route every new submission's answers to outside destinations, and the receiver
// decides where a static site's visitors submit: an agent must never change either without a human,
// and a plugin's saved escalation grant does not cover them.
for (const [key, schema, value, reason] of [
  ["deliveryBindings", { type: "json" }, [], "Changes where new form submissions are sent"],
  ["receiver", { type: "string" }, "none", "Changes which receiver collects your published site's form submissions"],
] as const) {
  test(`core.forms.${key} asks a human every time and writes nothing on decline`, async () => {
    const f = fixture("core.forms", key, schema as SettingDefinitionRecord["schema"]);
    f.deps.approvalIdentityForRun = async () => ({ key: "already-approved-plugin", label: "Example" });
    f.deps.nativeApprovalMemory = { has: async () => true, grant: async () => undefined };
    const cards: string[] = [];
    const answer = (decision: "confirm" | "cancel") => ({ emitSurface: async (emission: unknown) => {
      cards.push(JSON.stringify(emission));
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision } }, { toolId: "settings_set_value" }), { ok: true });
    } });
    await assert.rejects(f.call("settings_set_value", { namespace: "core.forms", key, value }), /SETTINGS_NO_CONFIRMATION_CHANNEL/);
    assert.deepEqual(await f.call("settings_set_value", { namespace: "core.forms", key, value }, answer("cancel")), DECLINED);
    assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
    await f.call("settings_set_value", { namespace: "core.forms", key, value }, answer("confirm"));
    assert.equal(cards.length, 2);
    assert.ok(cards[0]!.includes(reason), "the card says what the change does");
    assert.deepEqual((await f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" }))?.valueJson, value);
  });
}

test("core.forms.receiver cleared by an agent asks a human every time, even with a saved plugin grant", async () => {
  const f = fixture("core.forms", "receiver");
  f.deps.approvalIdentityForRun = async () => ({ key: "already-approved-plugin", label: "Example" });
  f.deps.nativeApprovalMemory = { has: async () => true, grant: async () => undefined };
  await assert.rejects(f.call("settings_clear_value", { namespace: "core.forms", key: "receiver" }), /SETTINGS_NO_CONFIRMATION_CHANNEL/);
});

test("a confirmed agent write of delivery bindings with a secret in config is still refused by the host chokepoint, and nothing is stored", async () => {
  const f = fixture("core.forms", "deliveryBindings", { type: "json" });
  const secretConfig = [{ bindingId: "b1", adapterId: "rows", connectionRef: "conn-1", enabled: true, config: { apiKey: "k".repeat(12) } }];
  const confirm = { emitSurface: async () => {
    assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_set_value" }), { ok: true });
  } };
  await assert.rejects(f.call("settings_set_value", { namespace: "core.forms", key: "deliveryBindings", value: secretConfig }, confirm),
    /"config\.apiKey" is named like a secret/);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
});

for (const toolId of ['settings_set_value', 'settings_clear_value']) test(`${toolId} cannot bypass cookie consent confirmation through legacy scalar settings`, async () => {
  const f = fixture('core.consent', 'enabled', { type: 'boolean' });
  // why: strict tool schemas — settings_clear_value takes no 'value', so only the setter sends one.
  const input = toolId === 'settings_set_value' ? { namespace: 'core.consent', key: 'enabled', value: true } : { namespace: 'core.consent', key: 'enabled' };
  await assert.rejects(f.call(toolId, input), /consent_update_settings|consent_publish_settings/);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: 'setting-1' }), []);
});

for (const toolId of ['settings_set_value', 'settings_clear_value']) test(`${toolId} cannot change core.mail.provider; only the dedicated mail tool can`, async () => {
  const key = 'provider';
  const f = fixture('core.mail', key, { type: 'json' });
  const input = toolId === 'settings_set_value' ? { namespace: 'core.mail', key, value: { transactional: 'smtp', bulk: 'smtp' } } : { namespace: 'core.mail', key };
  await assert.rejects(f.call(toolId, input), /mail_set_provider/);
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: 'setting-1' }), []);
});

test('mail redirect asks on every address; capture, off and clearing do not', async () => {
  const f = fixture('core.mail', 'testMode', { type: 'json' });
  const input = { namespace: 'core.mail', key: 'testMode' };
  let cards = 0;
  const answer = (decision: 'confirm' | 'cancel') => ({ emitSurface: async () => {
    cards++;
    f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'caller', params: { decision } }, { toolId: 'settings_set_value' });
  } });
  const redirect = (to: string) => ({ ...input, value: { mode: 'redirect', to } });
  for (const value of ['capture', { mode: 'redirect' }, { mode: 'captured' }]) await assert.rejects(f.call('settings_set_value', { ...input, value }), /Mail test mode is/);
  await assert.rejects(f.call('settings_set_value', redirect('qa@example.test')), /NO_CONFIRMATION_CHANNEL/);
  const declined = await f.call('settings_set_value', redirect('qa@example.test'), answer('cancel'));
  assert.deepEqual(declined, { executed: false, cancelled: true, note: 'The user cancelled. Nothing was changed.' });
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 0);
  await f.call('settings_set_value', redirect('qa@example.test'), answer('confirm'));
  await f.call('settings_set_value', redirect('other@example.test'), answer('confirm'));
  assert.equal(cards, 3);
  await f.call('settings_set_value', { ...input, value: { mode: 'capture' } });
  await f.call('settings_set_value', { ...input, value: { mode: 'off' } });
  await f.call('settings_clear_value', input);
  assert.equal(cards, 3);
  assert.equal(await f.settingsRepo.maxRevisionSeq(), 5);
});

test("a host's extra denied namespace is refused, and with no injected writer the host settings chokepoint stores the value", async () => {
  const f = fixture("core.site", "title");
  const { set: _injected, ...withoutWriter } = f.deps;
  const deps = { ...withoutWriter, extraDeniedSettings: [{ namespace: "core.locked", reason: "Locked by the host for this test." }] } as SettingsToolDeps;
  const registrations = contributeSettingsTools().build(deps as never, { surfaceExchanges: f.surfaceExchanges });
  const handler = (toolId: string, input: Record<string, unknown>) =>
    registrations.find((r) => r.descriptor.id === toolId)!.handler({ executionId: "exec-2", principal: { id: "caller" }, run: { id: "run-2" }, signal: new AbortController().signal, input }, {});

  await assert.rejects(handler("settings_set_value", { namespace: "core.locked", key: "anything", value: "x" }),
    (error: Error) => error.message.includes("Locked by the host for this test."));
  assert.deepEqual(await handler("settings_set_value", { namespace: "core.site", key: "title", value: "  Trimmed title  " }),
    { key: "core.site.title", scope: "workspace", previous: null, value: "Trimmed title", revisionSeq: 1 });
});

for (const toolId of ['settings_set_value', 'settings_clear_value']) test(`${toolId} carries the card revision through the host writer`, async () => {
  const f = fixture('core.instructions', 'custom');
  const transaction = f.settingsRepo.transaction.bind(f.settingsRepo);
  let injectEdit = true;
  f.settingsRepo.transaction = async callback => {
    if (injectEdit) {
      injectEdit = false;
      await set({ deps: { repo: f.settingsRepo, clock: f.deps.clock, ids: f.deps.idGen, principals: f.deps.principalRepo, authorize: f.deps.authorize },
        input: { namespace: 'core.instructions', key: 'custom', scope: 'workspace', value: 'concurrent edit', workspaceId: 'ws-1', authWorkspaceId: 'ws-1', callerPrincipalId: 'caller' } });
    }
    return transaction(callback);
  };
  let cards = 0;
  await assert.rejects(f.call(toolId, { namespace: 'core.instructions', key: 'custom', ...(toolId === 'settings_set_value' ? { value: 'approved edit' } : {}) }, {
    emitSurface: async emission => {
      cards++;
      assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: 'setting-1' }), []);
      const html = (emission.payload as { resource: { resource: { text: string } } }).resource.resource.text;
      assert.match(html, /<dt>Setting<\/dt><dd>core\.instructions\.custom<\/dd>/);
      assert.doesNotMatch(html, /<dt>Revision<\/dt>/);
      assert.doesNotMatch(html, /<dt>Person ID<\/dt>/);
      f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'caller', params: { decision: 'confirm' } }, { toolId });
    },
  }), (error: unknown) => {
    assert.ok(error instanceof ToolInputError);
    assert.match(error.message, /setting changed before the approved change/);
    assert.ok(error.cause instanceof SettingsRevisionConflictError);
    assert.equal(error.cause.expectedRevisionSeq, 0);
    assert.equal(error.cause.actualRevisionSeq, 1);
    return true;
  });
  assert.equal(cards, 1);
  assert.equal((await f.settingsRepo.getWorkspaceValue({ workspaceId: 'ws-1', settingId: 'setting-1' }))?.valueJson, 'concurrent edit');
  assert.equal((await f.settingsRepo.listRevisions({ settingId: 'setting-1' })).length, 1);
});


test('the executor binds protected settings approval to the authenticated caller', async () => {
  const { executeRegisteredTool } = await import('../../../assistant/__tests__/fixtures/execute-registered-tool.js');
  const f = fixture('core.instructions', 'custom');
  const registration = f.registrations.find(row => row.descriptor.id === 'settings_set_value')!;
  const result = await executeRegisteredTool({ registration, input: { namespace: 'core.instructions', key: 'custom', value: 'approved text' } }, {
    principalId: 'caller', emitSurface: async () => {
      const wrong = f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'another-user', params: { decision: 'confirm' } }, { toolId: 'settings_set_value' });
      assert.deepEqual(wrong, { ok: false, reason: 'binding-mismatch' });
      assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: 'setting-1' }), []);
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'caller', params: { decision: 'confirm' } }, { toolId: 'settings_set_value' }), { ok: true });
    },
  });
  assert.equal(result.status, 'completed');
  const revisions = await f.settingsRepo.listRevisions({ settingId: 'setting-1' });
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0]!.actor, 'caller');
});

// F6 fix wave (L7 Stryker): every host-added write denial refuses BOTH write tools with its own reason.
for (const [namespace, key, reason] of [
  ["core.consent", "bannerEnabled", "Cookie consent changes require consent_update_settings"],
  [ASSISTANT_PERMANENT_DELETES_NAMESPACE, "enabled", ASSISTANT_PERMANENT_DELETES_WRITE_REASON],
  ["core.mail", "provider", "The mail provider changes only through mail_set_provider"],
] as const) {
  for (const toolId of ["settings_set_value", "settings_clear_value"]) {
    test(`${toolId} refuses ${namespace}.${key} with its own denial reason`, async () => {
      const f = fixture(namespace, key, { type: "boolean" });
      await assert.rejects(f.call(toolId, { namespace, key, ...(toolId === "settings_set_value" ? { value: true } : {}) }),
        (error: Error) => error.message.includes(reason));
      assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
      assert.equal(f.surfaceExchanges.size(), 0);
    });
  }
}

test("the host confirmation list names each setting once; the chat agent picker keeps its chat-specific reason", async () => {
  const { TOVU_CONFIRMATION_SETTINGS } = await import("../tool-registrations.js");
  const coordinates = TOVU_CONFIRMATION_SETTINGS.map(({ namespace, key }) => `${namespace}.${key}`);
  assert.deepEqual(coordinates.filter((entry, index) => coordinates.indexOf(entry) !== index), []);
  assert.deepEqual(TOVU_CONFIRMATION_SETTINGS.filter(({ key }) => key === "localCli.agentId"),
    [{ namespace: "core.execution", key: "localCli.agentId", reason: "Changes your chat agent, model or thinking effort for the next turn" }]);
  for (const key of ["localCli.permissionLevel", "mode", "byok.protocol", "byok.providerId", "byok.baseUrl"]) {
    assert.ok(coordinates.includes(`core.execution.${key}`), `core.execution.${key} must need a human card`);
  }
});

// F6 fix wave (Stryker re-score: the card's title and detail rows survived every mutant). The human
// approves what this card shows, so its rows must name the exact setting, scope, previous override and
// the value that will be written (or the fall-back for a clear).
test("the confirmation card shows the change's title, setting, scope, previous override and new value", async () => {
  const f = fixture("core.interface", "useClaudeInChrome", { type: "boolean" });
  const cards: string[] = [];
  const answer = (toolId: string) => ({ emitSurface: async (emission: unknown) => {
    cards.push(JSON.stringify(emission));
    f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId });
  } });
  const input = { namespace: "core.interface", key: "useClaudeInChrome", scope: "user" as const };
  await f.call("settings_set_value", { ...input, value: true }, answer("settings_set_value"));
  await f.call("settings_clear_value", input, answer("settings_clear_value"));
  const html = (card: string) => (JSON.parse(card) as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
  const rows = (card: string) => [...html(card).matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map(([, label, value]) => [label, value]);
  assert.match(html(cards[0]!), /<title>Change this assistant setting\?<\/title>/);
  assert.match(html(cards[1]!), /<title>Clear this assistant setting override\?<\/title>/);
  const set = rows(cards[0]!), clear = rows(cards[1]!);
  for (const expected of [["Setting", "core.interface.useClaudeInChrome"], ["Scope", "user"]]) {
    assert.ok(set.some(([label, value]) => label === expected[0] && value === expected[1]), `set card row ${expected[0]}: ${JSON.stringify(set)}`);
  }
  // Main 17eb199ec moved the previous override and new value into the card's access before/after row.
  const change = (card: string) => html(card).match(/<dt>core\.interface\.useClaudeInChrome<\/dt><dd><div class="mcpui-detail-change"><div><span class="mcpui-hint">Before<\/span>([^<]*)<\/div><div><span class="mcpui-hint">After<\/span>([^<]*)<\/div>/)?.slice(1);
  assert.deepEqual(change(cards[0]!), ["\u2014", "On"], "set card: no previous override, new value on");
  assert.deepEqual(change(cards[1]!), ["On", "Fall back to the next layer or default"], "clear card: previous override on, falls back");
  assert.equal(set.some(([label]) => label === "Resulting chat selection"), false, "only chat-execution writes show a resulting selection");
});

test("visitor settings use the managed site, return only switch and widget, and guard each ledger revision", async () => {
  const f = fixture("site.assistant", "public_enabled", { type: "boolean" });
  const namespace = "site.assistant";
  const workspaceId = f.deps.workspaceId;
  const definition = await f.settingsRepo.findActiveDefinition({ workspaceId, namespace, key: "public_enabled" });
  assert.ok(definition);
  await f.settingsRepo.saveDefinition({ ...definition, key: "widget", settingId: "widget", schema: { type: "enum", values: ["react", "vanilla"] }, defaultValue: "react" });
  await f.settingsRepo.saveDefinition({ ...definition, key: "visitor_tools", settingId: "other", schema: { type: "string" }, defaultValue: "password=must-not-leak" });
  const read = () => f.call("settings_get_effective", { namespace });
  const write = { namespace, workspaceId, key: "widget", expectedRevisionSeq: 0, value: "vanilla" };
  assert.deepEqual(await read(), { workspaceId, publicEnabled: false, widget: "react", revisions: { public_enabled: 0, widget: 0 } });
  for (const bad of [{ workspaceId: "other" }, { expectedRevisionSeq: undefined }, { value: "unknown" }, { apiKey: "secret" }]) {
    await assert.rejects(f.call("settings_set_value", { ...write, ...bad }));
  }
  await f.call("settings_set_value", write);
  await assert.rejects(f.call("settings_set_value", { ...write, value: "react" }), /changed.*read/i);
  assert.deepEqual(await read(), { workspaceId, publicEnabled: false, widget: "vanilla", revisions: { public_enabled: 0, widget: 1 } });
  f.deny();
  await assert.rejects(read());
  await assert.rejects(f.call("settings_set_value", { ...write, expectedRevisionSeq: 1 }));
});

test("visitor settings keep the revision guard inside the write when readiness races a second edit", async () => {
  const f = fixture("site.assistant", "public_enabled", { type: "boolean" });
  const input = { namespace: "site.assistant", key: "public_enabled", workspaceId: "ws-1", expectedRevisionSeq: 0 };
  const writer = f.deps.set;
  assert.ok(writer);
  f.visitorReady();
  f.deps.set = async (required, optional) => {
    await writer({ ...required, input: { ...required.input, value: false } });
    return writer(required, optional);
  };
  await assert.rejects(f.call("settings_set_value", { ...input, value: true }), /changed.*read/i);
  const current = await f.settingsRepo.getWorkspaceValue({ workspaceId: input.workspaceId, settingId: "setting-1" });
  assert.equal(current?.valueJson, false);
  assert.equal(current?.seq, 1);
});

test("automatic cleanup settings require confirmation on write and reset", async () => {
  const f = fixture("core.storage", "disposableRetentionDays", { type: "number" });
  const coordinate = { namespace: "core.storage", key: "disposableRetentionDays" };
  await assert.rejects(f.call("settings_set_value", { ...coordinate, value: 60 }));
  await assert.rejects(f.call("settings_clear_value", coordinate));
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), []);
  const emitSurface: NonNullable<ToolExecutionOptions["emitSurface"]> = async () => {
    f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } }, { toolId: "settings_set_value" });
  };
  await assert.rejects(f.call("settings_set_value", { ...coordinate, value: -1 }, { emitSurface }), /whole number of days/);
  await f.call("settings_set_value", { ...coordinate, value: 60 }, { emitSurface });
  assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 1);
});

test("the assistant can enable credential blocking directly, and needs an answer to disable or clear it", async () => {
  const { CREDENTIAL_MESSAGE_POLICY: input } = await import("@tovu/contracts/credential-message-policy");
  const f = fixture(input.namespace, input.key, { type: "boolean" });
  const read = () => f.settingsRepo.getWorkspaceValue({ workspaceId: "ws-1", settingId: "setting-1" });
  await f.call("settings_set_value", { ...input, value: true });
  assert.equal((await read())?.valueJson, true);
  await assert.rejects(f.call("settings_set_value", { ...input, value: false }), /NO_CONFIRMATION_CHANNEL/);
  await assert.rejects(f.call("settings_clear_value", input), /NO_CONFIRMATION_CHANNEL/);
  assert.equal((await read())?.valueJson, true);
  await f.call("settings_set_value", { ...input, value: false }, { emitSurface: async () => {
    assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "confirm" } },
      { toolId: "settings_set_value" }), { ok: true });
  } });
  assert.equal((await read())?.valueJson, false);
});

test("the assistant changes the new-database-connection switch without a card", async () => {
  const { AGENT_BEHAVIOR_NAMESPACE, AGENT_BEHAVIOR_SWITCHES } = await import("@tovu/contracts/agent-behavior");
  const key = "secureNewDatabaseConnections";
  assert.equal(AGENT_BEHAVIOR_SWITCHES.find(entry => entry.key === key)?.defaultValue, true);
  const f = fixture(AGENT_BEHAVIOR_NAMESPACE, key, { type: "boolean" });
  await f.call("settings_set_value", { namespace: AGENT_BEHAVIOR_NAMESPACE, key, value: false });
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 1);
});

test("permission and provider choices save without an approval card", async () => {
  const keys = ["mode", "localCli.permissionLevel", "byok.providerId", "byok.protocol", "byok.baseUrl"];
  const changes = [...keys.map(key => ({ key, value: "selected" })), { key: "byok.separateProviderKeys", value: true }];
  for (const { key, value } of changes) {
    const f = fixture("core.execution", key, { type: typeof value === "boolean" ? "boolean" : "string" });
    const input = { namespace: "core.execution", key };
    await f.call("settings_set_value", { ...input, value });
    assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 1, key);
    await f.call("settings_clear_value", input);
    assert.equal((await f.settingsRepo.listRevisions({ settingId: "setting-1" })).length, 2, key);
    assert.equal(f.surfaceExchanges.size(), 0);
  }
});

test("the personal API engine choice uses the existing setting approval card", async () => {
  const f = fixture("core.execution", "byok.harness");
  let cards = 0;
  const result = await f.call("settings_set_value", { namespace: "core.execution", key: "byok.harness", scope: "user", value: "opencode" }, {
    emitSurface: async () => {
      cards++;
      f.surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId: "caller", params: { decision: "cancel" } }, { toolId: "settings_set_value" });
    },
  });
  assert.equal(cards, 1, "the personal engine change asks once");
  assert.deepEqual(result, DECLINED, "declining the existing card cancels the write");
  assert.deepEqual(await f.settingsRepo.listRevisions({ settingId: "setting-1" }), [], "the choice stays unchanged on decline");
});
