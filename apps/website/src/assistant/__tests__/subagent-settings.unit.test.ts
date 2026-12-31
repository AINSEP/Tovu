import assert from "node:assert/strict";
import test from "node:test";
import { readAssistantCliPermissions, readAssistantSubagentsEnabled } from "../subagent-settings.js";
import { ASSISTANT_CLI_PERMISSIONS_KEY, ASSISTANT_SUBAGENTS_KEY } from "@tovu/contracts/assistant-subagents-policy";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";

type CliRequired = Parameters<typeof readAssistantCliPermissions>[0];
type Effective = Awaited<ReturnType<CliRequired["getEffective"]>>;
const SAFE_WARNING = "[agent-daemon] Full CLI access settings unavailable; access remains OFF.";
const DENIED = assistantCliPermissions({ enabled: false });

/** Builds typed fake ports answering the owner snapshot and legacy boolean keys independently. */
function cliRequired(answers: { snapshot?: Effective | Error; legacy?: Effective | Error }): CliRequired {
  return {
    settingsRepo: {} as CliRequired["settingsRepo"], settingsReady: Promise.resolve(), workspaceId: "site", principalId: "owner",
    getEffective: async (input) => {
      const answer = input.key === ASSISTANT_CLI_PERMISSIONS_KEY ? answers.snapshot : answers.legacy;
      if (answer instanceof Error) throw answer;
      return answer ?? null;
    },
  };
}
const userLayer = (value: NonNullable<Effective>["value"]): Effective => ({ value, sourceLayer: "user", defVersion: 1 });

// Personal MCP servers were removed on 2026-12-30: whatever an older snapshot saved, it reads as off.
for (const userMcp of [false, true]) test(`a saved personal MCP value of ${userMcp} reads as off and keeps the owner switches`, async () => {
  const saved = { enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true, capabilities: { web: false } }).capabilities, userMcp }, userMcpDefaultOn: true };
  const result = await readAssistantCliPermissions(cliRequired({ snapshot: userLayer(saved) }));
  assert.deepEqual(result, assistantCliPermissions({ enabled: true, capabilities: { web: false } }));
  assert.equal(result.capabilities.userMcp, false);
});

test("a per-agent personal MCP choice saved before the removal is dropped on read", async () => {
  const byAgent = { codex: { capabilities: { userMcp: true, shell: false } } };
  const saved = { ...assistantCliPermissions({ enabled: true }), byAgent };
  const result = await readAssistantCliPermissions(cliRequired({ snapshot: userLayer(saved) }));
  assert.equal(result.enabled, true);
  assert.deepEqual(result.byAgent, { codex: { capabilities: { shell: false } } });
  assert.equal(result.capabilities.userMcp, false);
});

test("a snapshot from the definition default inherits the legacy boolean", async () => {
  const result = await readAssistantCliPermissions(cliRequired({
    snapshot: { value: { enabled: false, capabilities: {} }, sourceLayer: "default", defVersion: 1 }, legacy: userLayer(true) }));
  assert.deepEqual(result, assistantCliPermissions({ enabled: true }));
});

test("a snapshot with a null value inherits the legacy boolean", async () => {
  const result = await readAssistantCliPermissions(cliRequired({ snapshot: userLayer(null), legacy: userLayer(false) }));
  assert.deepEqual(result, DENIED);
});

test("no snapshot and no legacy value defaults full CLI access ON with personal MCP off", async () => {
  const settings = await readAssistantCliPermissions(cliRequired({}));
  assert.equal(settings.enabled, true);
  assert.equal(settings.capabilities.userMcp, false);
  assert.equal(settings.capabilities.shell, true);
});

for (const [name, value] of [
  ["a non-boolean enabled flag", { enabled: "yes", capabilities: assistantCliPermissions({ enabled: true }).capabilities }],
  ["missing capabilities", { enabled: true }],
  ["a non-boolean capability", { enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true }).capabilities, shell: 1 } }],
  ["a missing capability", { enabled: true, capabilities: { shell: true } }],
] as const) {
  test(`a snapshot with ${name} denies all access and logs only the safe warning`, async () => {
    const warnings: string[] = [];
    const result = await readAssistantCliPermissions(cliRequired({ snapshot: userLayer(value) }), { warn: message => warnings.push(message) });
    assert.deepEqual(result, DENIED);
    assert.deepEqual(warnings, [SAFE_WARNING]);
  });
}

test("a malformed snapshot rethrows the validation error when the caller opts into propagation", async () => {
  await assert.rejects(readAssistantCliPermissions(cliRequired({ snapshot: userLayer({ enabled: true }) }), { readFailure: "throw" }),
    { name: "InvalidNativePermissionsError", message: "Invalid CLI permissions" });
});

test("a failed legacy fallback denies all access instead of defaulting ON", async () => {
  const warnings: string[] = [];
  const result = await readAssistantCliPermissions(cliRequired({ legacy: new Error("secret-db-detail") }), { warn: message => warnings.push(message) });
  assert.deepEqual(result, DENIED);
  assert.deepEqual(warnings, [SAFE_WARNING]);
});

test("a settings-ready failure rethrows the original error when propagation is requested", async () => {
  const failure = new Error("settings boot failed");
  await assert.rejects(readAssistantCliPermissions({ ...cliRequired({}), settingsReady: Promise.reject(failure) }, { readFailure: "throw" }),
    error => error === failure);
});

test("without a warn port the CLI permissions denial is logged through console.warn", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.deepEqual(await readAssistantCliPermissions(cliRequired({ snapshot: new Error("down") })), DENIED);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[SAFE_WARNING]]);
});

test("the legacy boolean reads the workspace-scoped enabled key", async () => {
  const inputs: unknown[] = [];
  const required = { ...cliRequired({}), getEffective: async ({ deps: _deps, ...input }: { deps: unknown }) => { inputs.push(input); return null; } };
  assert.equal(await readAssistantSubagentsEnabled(required), true);
  assert.deepEqual(inputs, [{ namespace: "core.assistant-full-cli", key: ASSISTANT_SUBAGENTS_KEY, scopeContext: { workspaceId: "site" } }]);
});

for (const [value, expected] of [[true, true], [false, false], ["true", false]] as const) {
  test(`the legacy boolean value ${JSON.stringify(value)} reads as ${expected}`, async () => {
    assert.equal(await readAssistantSubagentsEnabled(cliRequired({ legacy: userLayer(value) })), expected);
  });
}

test("a failed legacy read denies access with the safe warning and no storage detail", async () => {
  const warnings: string[] = [];
  assert.equal(await readAssistantSubagentsEnabled(cliRequired({ legacy: new Error("secret-db-detail") }), { warn: message => warnings.push(message) }), false);
  assert.deepEqual(warnings, [SAFE_WARNING]);
});

test("a failed legacy read rethrows the original error when propagation is requested", async () => {
  const failure = new Error("down");
  await assert.rejects(readAssistantSubagentsEnabled(cliRequired({ legacy: failure }), { readFailure: "throw" }), error => error === failure);
});

test("without a warn port the legacy denial is logged through console.warn", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(await readAssistantSubagentsEnabled(cliRequired({ legacy: new Error("down") })), false);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[SAFE_WARNING]]);
});

test("per-agent choices survive reads and apply only to the selected agent after the host gate", async () => {
  const { resolveAssistantCliPermissions } = await import("@tovu/contracts/assistant-native-fallbacks");
  const saved = { ...assistantCliPermissions({ enabled: true }), byAgent: { antigravity: { capabilities: { web: false } }, claude: { capabilities: { shell: false } } } };
  const parsed = await readAssistantCliPermissions(cliRequired({ snapshot: userLayer(saved) }));
  assert.deepEqual(parsed.byAgent, saved.byAgent);
  assert.strictEqual(parsed.byAgent, saved.byAgent);
  const resolve = (agentId: string, isOwner = true) => resolveAssistantCliPermissions({ isOwner, env: {}, settings: parsed, agentId });
  assert.equal(resolve("antigravity").capabilities.web, false);
  assert.equal(resolve("antigravity").capabilities.shell, true);
  assert.equal(resolve("claude").capabilities.shell, false);
  assert.equal(resolve("claude").capabilities.web, true);
  assert.equal(resolve("antigravity", false).capabilities.web, false);
  // Personal MCP servers stay off for every agent, even with a leftover per-agent "on".
  const leftover = { ...parsed, byAgent: { antigravity: { capabilities: { userMcp: true } } } };
  assert.equal(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings: leftover, agentId: "antigravity" }).capabilities.userMcp, false);
});

test("the permissions source distinguishes a saved snapshot, a saved legacy grant and a default", async () => {
  const saved = assistantCliPermissions({ enabled: true, capabilities: { web: false } });
  for (const { answers, source, enabled } of [
    { answers: { snapshot: userLayer({ enabled: saved.enabled, capabilities: { ...saved.capabilities } }), legacy: new Error("legacy must not be read") }, source: "site", enabled: true },
    { answers: { legacy: userLayer(false) }, source: "site", enabled: false },
    { answers: {}, source: "default", enabled: true },
  ]) {
    const sources: unknown[] = [];
    const result = await readAssistantCliPermissions(cliRequired(answers), {
      onSource: input => { sources.push(input); }, readFailure: "throw",
    });
    assert.deepEqual(sources, [{ source }]);
    assert.equal(result.enabled, enabled);
  }
});
