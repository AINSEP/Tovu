import assert from 'node:assert/strict';
import test from 'node:test';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { translateRunFrame } from '#src/contracts/core/assistant-run-events';
import { InMemorySettingsRepo } from '@jini-ai/core/settings';
import { assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_CLI_PERMISSIONS_KEY, ASSISTANT_SUBAGENTS_KEY } from '@tovu/contracts/assistant-subagents-policy';
import { assistantRunPlan, assistantToolSetupMessage, readAssistantRunToolPolicy, resolveRunFilesystemAccess, runFilesystemAccess, type AssistantRunToolPolicyInput } from '../assistant-run-tool-policy.js';

test('setup distinguishes an uninstalled CLI from an installed CLI that needs a sign-in', () => {
  assert.equal(assistantToolSetupMessage({ name: 'Codex', reason: 'not_installed' }),
    "Codex isn't installed. Install it or pick another agent.");
  assert.equal(assistantToolSetupMessage({ name: 'Codex', reason: 'not_signed_in' }),
    "Codex isn't signed in. Open a terminal on the computer running the assistant and sign in with the CLI. Then send your message again.");
});

test('a signed-out Local CLI run keeps its recovery instructions in the chat error and saved status', () => {
  const message = assistantToolSetupMessage({ name: 'Example CLI', reason: 'not_signed_in' });
  const frame = translateRunFrame({ kind: 'error', raw: JSON.stringify({ payload: { message } }) });
  const expected = "Example CLI isn't signed in. Open a terminal on the computer running the assistant and sign in with the CLI. Then send your message again.";
  assert.equal(frame.error?.message, expected);
  assert.deepEqual(frame.events, [{ kind: 'status', label: expected }]);
});

test('setup explains the applicable host lock and names the requested tool switches', () => {
  const required = { name: 'Claude Code', reason: 'tool_access', keys: ['web', 'subagents'] as const };
  assert.equal(assistantToolSetupMessage({ ...required, lock: 'not_owner' }),
    'Claude Code needs web, subagents on, and only the owner can turn them on.');
  assert.equal(assistantToolSetupMessage({ ...required, lock: 'hosted' }),
    "Claude Code needs web, subagents on, and they're off on hosted sites.");
  assert.equal(assistantToolSetupMessage({ ...required, lock: 'TOVU_AGENT_FULL_CLI_ACCESS' }),
    'Claude Code needs web, subagents on, and TOVU_AGENT_FULL_CLI_ACCESS turns them off here.');
  assert.equal(assistantToolSetupMessage(required),
    'Claude Code needs web, subagents on, and the host policy turns them off here.');
});

test('setup without requested switches still names the host reason', () => {
  assert.equal(assistantToolSetupMessage({ name: 'Codex', reason: 'tool_access', lock: 'hosted' }),
    "Codex needs  on, and they're off on hosted sites.");
});

test('the site-side file access resolver reuses the launch decision: local owner is local-full, hosted and non-owner stay restricted', async () => {
  const deps = {
    settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
    workspaceId: 'site-one', ownerPrincipalId: Promise.resolve('owner'), getEffective: async () => null,
  } as AssistantRunToolPolicyInput['deps'];
  const read = (principalId: string, env: NodeJS.ProcessEnv) => resolveRunFilesystemAccess({ deps, principalId,
    agentId: 'claude', env, getDef: ({ id }) => getAgentDef({ id }) ?? null });

  assert.equal(await read('owner', {}), 'local-full');
  // Tovu's own tools are not limited to the Claude CLI the way the native launch is.
  assert.equal(await resolveRunFilesystemAccess({ deps, principalId: 'owner', agentId: 'codex', env: {}, getDef: ({ id }) => getAgentDef({ id }) ?? null }), 'local-full');
  assert.equal(await read('owner', { TOVU_HOSTED: '1' }), 'restricted');
  assert.equal(await read('guest', {}), 'restricted');
});

test('a non-owner whose agent definition is missing gets SETUP not_installed with every switch off', async () => {
  const lookups: string[] = [];
  const snapshot = await readAssistantRunToolPolicy({
    deps: { ownerPrincipalId: Promise.resolve('owner') } as AssistantRunToolPolicyInput['deps'],
    principalId: 'guest', agentId: 'gone-agent', env: {},
    getDef: ({ id }) => { lookups.push(id); return null; },
  });
  assert.deepEqual(lookups, ['gone-agent']);
  assert.equal(snapshot.isOwner, false);
  assert.equal(snapshot.def, null);
  assert.equal(snapshot.lock, 'not_owner');
  assert.equal(snapshot.settingsSource, 'default');
  assert.equal(snapshot.policy.nativeToolAccess, false);
  assert.deepEqual(assistantRunPlan({ snapshot, installed: true, auth: 'ok' }), { verdict: 'SETUP', reason: 'not_installed' });
});

test('a saved owner snapshot reports site provenance and applies only the selected agent override', async () => {
  const reads: unknown[] = [];
  const snapshot = await readAssistantRunToolPolicy({
    deps: {
      settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
      workspaceId: 'site-one', ownerPrincipalId: Promise.resolve('owner'),
      getEffective: async ({ deps: _deps, ...input }) => {
        reads.push(input);
        assert.equal(input.key, ASSISTANT_CLI_PERMISSIONS_KEY, 'a saved snapshot must bypass the legacy grant');
        return { sourceLayer: 'user', defVersion: 1, value: {
          enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true }).capabilities },
          byAgent: { claude: { capabilities: { shell: false } }, codex: { capabilities: { web: false } } },
        } };
      },
    },
    principalId: 'owner', agentId: 'claude', env: {}, getDef: ({ id }) => getAgentDef({ id }) ?? null,
  });
  assert.deepEqual(reads, [{ namespace: ASSISTANT_SUBAGENTS_NAMESPACE, key: ASSISTANT_CLI_PERMISSIONS_KEY,
    scopeContext: { workspaceId: 'site-one', principalId: 'owner' } }]);
  assert.equal(snapshot.settingsSource, 'site');
  assert.equal(snapshot.lock, undefined);
  assert.equal(snapshot.effective.enabled, true);
  assert.equal(snapshot.effective.capabilities.shell, false);
  assert.equal(snapshot.effective.capabilities.web, true);
  assert.equal(snapshot.settings.capabilities.shell, true, 'the agent override must not rewrite the site defaults');
});

for (const { sourceLayer, expectedSource } of [
  { sourceLayer: 'workspace', expectedSource: 'site' },
  { sourceLayer: 'default', expectedSource: 'default' },
] as const) {
  test(`a legacy ${sourceLayer} denial reports its provenance and disables the launch`, async () => {
    const reads: unknown[] = [];
    const snapshot = await readAssistantRunToolPolicy({
      deps: {
        settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
        workspaceId: 'site-one', ownerPrincipalId: Promise.resolve('owner'),
        getEffective: async ({ deps: _deps, ...input }) => {
          reads.push(input);
          assert.equal(input.namespace, ASSISTANT_SUBAGENTS_NAMESPACE);
          if (input.key === ASSISTANT_CLI_PERMISSIONS_KEY) return null;
          assert.equal(input.key, ASSISTANT_SUBAGENTS_KEY);
          return { sourceLayer, defVersion: 1, value: false };
        },
      },
      principalId: 'owner', agentId: 'claude', env: {}, getDef: ({ id }) => getAgentDef({ id }) ?? null,
    });
    assert.deepEqual(reads, [
      { namespace: ASSISTANT_SUBAGENTS_NAMESPACE, key: ASSISTANT_CLI_PERMISSIONS_KEY,
        scopeContext: { workspaceId: 'site-one', principalId: 'owner' } },
      { namespace: ASSISTANT_SUBAGENTS_NAMESPACE, key: ASSISTANT_SUBAGENTS_KEY, scopeContext: { workspaceId: 'site-one' } },
    ]);
    assert.equal(snapshot.settingsSource, expectedSource);
    assert.equal(snapshot.lock, undefined);
    assert.equal(snapshot.effective.enabled, false);
    assert.equal(snapshot.policy.nativeToolAccess, false);
  });
}

// Owner 2026-12-15: Jini refuses local-full for any agent but the Claude CLI (FILESYSTEM_POLICY_UNSUPPORTED),
// so asking for it broke every OpenCode/Codex owner chat with Full CLI on.
test('Full CLI asks Jini for local-full only for the Claude CLI; other agents get the default level', () => {
  const base = { isOwner: true, lock: undefined, effective: assistantCliPermissions({ enabled: true }) };
  assert.equal(runFilesystemAccess({ snapshot: { ...base, def: getAgentDef({ id: 'claude' }) ?? null } }), 'local-full');
  for (const id of ['opencode', 'codex']) {
    const def = getAgentDef({ id });
    assert.ok(def, `${id} is a registered agent`);
    assert.equal(runFilesystemAccess({ snapshot: { ...base, def } }), 'restricted', id);
  }
  assert.equal(runFilesystemAccess({ snapshot: { ...base, def: null } }), 'restricted');
});

// Owner 2026-10-29: everybody gets Gemini. Antigravity has only a full-access mode.
// Owner 2026-12-30: Antigravity, the only full-access-only CLI, always loads its own personal MCP servers,
// so it is refused for everyone, even with every owner switch granted.
test('another admin gets every owner switch for a full-access-only CLI, but Antigravity is still refused for its personal MCP servers', async () => {
  const deps = {
    settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
    workspaceId: 'site-one', ownerPrincipalId: Promise.resolve('owner'), getEffective: async () => null,
  } as AssistantRunToolPolicyInput['deps'];
  const read = (agentId: string, env: NodeJS.ProcessEnv = {}) => readAssistantRunToolPolicy({
    deps, principalId: 'other-admin', agentId, env, getDef: ({ id }) => getAgentDef({ id }) ?? null });

  const gemini = await read('antigravity');
  assert.deepEqual(assistantRunPlan({ snapshot: gemini, installed: true }), { verdict: 'SETUP', reason: 'personal_mcp', keys: ['userMcp'] });
  assert.equal(gemini.effective.enabled, true);
  assert.equal(gemini.nativeCapabilities.userMcp, false);
  assert.equal(gemini.lock, 'not_owner', 'the switches stay owner-only');
  assert.equal(runFilesystemAccess({ snapshot: gemini }), 'restricted');

  for (const agentId of ['claude', 'codex']) {
    const other = await read(agentId);
    assert.equal(other.effective.enabled, false, agentId);
    assert.ok(Object.values(other.nativeCapabilities).every(value => !value), agentId);
  }
  for (const env of [{ TOVU_HOSTED: '1' }, { TOVU_AGENT_FORBID_BASH: '1' }]) {
    const locked = await read('antigravity', env);
    assert.equal(locked.effective.enabled, false);
    assert.equal(assistantRunPlan({ snapshot: locked, installed: true }).verdict, 'SETUP');
  }
});

test('a plan that needs personal MCP servers is refused with a fixed reason, while Claude Code and Codex still run', async () => {
  const deps = {
    settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
    workspaceId: 'site-one', ownerPrincipalId: Promise.resolve('owner'),
    // A site saved before the removal, with personal MCP servers on site-wide and for two agents.
    getEffective: async () => ({ sourceLayer: 'user', defVersion: 1, value: {
      enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true }).capabilities, userMcp: true },
      byAgent: { antigravity: { capabilities: { userMcp: true } }, opencode: { capabilities: { userMcp: true } } },
    } }),
  } as AssistantRunToolPolicyInput['deps'];
  const plan = async (agentId: string) => assistantRunPlan({ installed: true, snapshot: await readAssistantRunToolPolicy({
    deps, principalId: 'owner', agentId, env: {}, getDef: ({ id }) => getAgentDef({ id }) ?? null }) });

  for (const agentId of ['claude', 'codex']) assert.equal((await plan(agentId)).verdict, 'RUN', agentId);
  for (const agentId of ['antigravity', 'opencode']) {
    const refused = await plan(agentId);
    assert.equal(refused.verdict, 'SETUP', agentId);
    assert.equal(refused.verdict === 'SETUP' && refused.reason, 'personal_mcp', agentId);
    assert.ok(refused.verdict === 'SETUP' && refused.keys?.includes('userMcp'), agentId);
  }
  assert.equal(assistantToolSetupMessage({ name: 'Antigravity', reason: 'personal_mcp', keys: ['userMcp'] }),
    "Antigravity can't run here: it would load the MCP servers set up in its own settings, which the site assistant never uses. Pick another agent.");
});
