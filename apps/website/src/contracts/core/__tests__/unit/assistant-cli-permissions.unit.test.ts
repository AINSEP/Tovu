import assert from "node:assert/strict";
import test from "node:test";
import { resolveAssistantCliPermissions, assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_CLI_CAPABILITIES } from "@tovu/contracts/assistant-subagents-policy";

test("local owner capabilities default on and explicit off choices survive", () => {
  for (const { key } of ASSISTANT_CLI_CAPABILITIES) {
    const settings = assistantCliPermissions({ enabled: true, capabilities: { [key]: false } });
    const actual = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings });
    assert.equal(actual.capabilities[key], false);
    for (const other of ASSISTANT_CLI_CAPABILITIES.filter(item => item.key !== key)) assert.equal(actual.capabilities[other.key], true);
  }
});
test("the master resets every capability default and individual switches can override", () => {
  const settings = assistantCliPermissions({ enabled: false, capabilities: { shell: true } });
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings }), settings);
  assert.ok(Object.values(assistantCliPermissions({ enabled: false }).capabilities).every(value => !value));
  const defaults = assistantCliPermissions({ enabled: true }).capabilities;
  for (const { key } of ASSISTANT_CLI_CAPABILITIES) assert.equal(defaults[key], true);
});
// Owner 2026-12-30: personal MCP servers are removed. No saved value, master or agent entry turns them on.
for (const enabled of [false, true]) test(`personal MCP servers stay off whatever was saved, with master ${enabled}`, () => {
  assert.equal(ASSISTANT_CLI_CAPABILITIES.some(item => (item.key as string) === "userMcp"), false, "no owner switch for personal MCP");
  for (const userMcp of [true, false]) {
    const settings = assistantCliPermissions({ enabled, capabilities: { userMcp }, byAgent: { codex: { capabilities: { userMcp: true } } } });
    assert.equal(settings.capabilities.userMcp, false);
    assert.deepEqual(settings.byAgent, { codex: { capabilities: {} } });
    for (const agentId of [undefined, "codex"]) {
      const actual = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings: { ...settings, byAgent: { codex: { capabilities: { userMcp: true } } } }, ...(agentId ? { agentId } : {}) });
      assert.equal(actual.capabilities.userMcp, false, `agent ${agentId}`);
      for (const { key } of ASSISTANT_CLI_CAPABILITIES) assert.equal(actual.capabilities[key], enabled);
    }
  }
});
for (const env of [{ TOVU_HOSTED: "1" }, { TOVU_RUNTIME_MODE: "production" }, { TOVU_PUBLIC_URL: "https://tovu.dev" }]) {
  test(`host restrictions override every individual grant: ${JSON.stringify(env)}`, () => {
    const settings = assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } });
    const actual = resolveAssistantCliPermissions({ isOwner: true, env, settings });
    assert.ok(Object.values(actual.capabilities).every(value => !value));
  });
}
test("non-owners cannot establish an individual grant", () => {
  const actual = resolveAssistantCliPermissions({ isOwner: false, env: {}, settings: assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } }) });
  assert.ok(Object.values(actual.capabilities).every(value => !value));
});

test("fill and owner/local projection retain the supplied per-agent map", () => {
  const byAgent = { codex: { capabilities: { shell: false } } };
  const settings = assistantCliPermissions({ enabled: true, byAgent });
  assert.strictEqual(settings.byAgent, byAgent);
  const projected = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: "codex" });
  assert.strictEqual(projected.byAgent, byAgent);
});
