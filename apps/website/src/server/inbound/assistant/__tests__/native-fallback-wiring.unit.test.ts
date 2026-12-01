import { tmpdir } from "node:os";
import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { assistantCliPermissions, TOOLS_FIRST_RULE } from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_CLI_CAPABILITIES } from "@tovu/contracts/assistant-subagents-policy";
import { getAgentDef } from "@jini-ai/agent-runtime";
import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { statementsFor, captureDaemonRun, daemonInitializer, evaluateDaemonExpression } from './helpers/daemon-source.js';
import { buildBaseSystemOverlay, buildAssistantSubagentsOverlay } from '../assistant-system-overlay.js';
import { evaluateHostSignals } from "@tovu/contracts/host-signals";
import type { RunProtocolEvent } from '@jini-ai/protocol';
import type { ToolAttemptEvent } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { buildAssistantRuntimeGuidance } from "../assistant-runtime-guidance.js";

test('real local-owner dispatch grants Bash/edit while retaining security denies and audit subscription', async () => {
  let subscribed = false;
  const input = await captureDaemonRun({ prompt: 'Compile it' }, {
    bindings: { routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } } },
    lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => { subscribed = true; return { kind: 'ok', unsubscribe() {} }; } },
  });
  assert.equal(input.nativeToolAccess, true);
  assert.equal(input.disallowedTools?.includes('Bash'), false);
  assert.equal(input.disallowedTools?.includes('Edit'), false);
  assert.equal(input.disallowedTools?.includes('Read(//**/.tovu/**)'), true);
  assert.equal(input.disallowedTools?.includes('CronCreate'), false);
  assert.equal(subscribed, true);
});

test('A7: the actual owner launch subscription records a Bash event with production secret redaction', async () => {
  const rows: { event: ToolAttemptEvent; detail: string }[] = [];
  const secret = 'Sw0rdFish!'.repeat(2);
  await captureDaemonRun({ prompt: 'Download the file' }, {
    bindings: { routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: '/site' },
      toolAttemptAuditSink: { append: async (event: ToolAttemptEvent, optional: { detail?: string }) => { rows.push({ event, detail: optional.detail ?? '' }); } },
    } },
    lifecycle: {
      waitForTerminal: () => new Promise(() => {}),
      stream: async ({ onEvent }: { onEvent(event: RunProtocolEvent): void }) => {
        onEvent({ runId: 'daemon-test-run', eventId: 'daemon-test-run:1', opaqueCursor: '1', ts: 1000,
          protocolVersion: 1, durability: 'durable', kind: 'agent',
          payload: { type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: `curl password=${secret}` } },
        } as RunProtocolEvent);
        return { kind: 'ok', unsubscribe() {} };
      },
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.event.workspaceId, 'w');
  assert.equal(rows[0]!.event.principalId, 'daemon-test-principal');
  assert.equal(JSON.stringify(rows).includes(secret), false);
  assert.deepEqual({ ...JSON.parse(rows[0]!.detail), id: 'generated' }, {
    id: 'generated', at: '1970-01-01T00:00:01.000Z', site: '/site', chatId: 'daemon-test-run', runId: 'daemon-test-run',
    provider: 'claude', toolUsed: 'Bash', summary: 'curl password=[REDACTED:labeled_secret]', type: 'tool_gap', gapLine: null,
  });
});

test('non-owner and hosted owner launches explicitly lock native tools', async () => {
  const nonOwner = await captureDaemonRun({ prompt: 'Hello' });
  assert.equal(nonOwner.nativeToolAccess, false);
  assert.equal(nonOwner.disallowedTools?.includes('Bash'), true);
  const hosted = await captureDaemonRun({ prompt: 'Hello' }, { bindings: {
    routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), siteBinding: { dir: '/site' } },
    process: { env: { TOVU_RUNTIME_MODE: 'production', TOVU_AGENT_NATIVE_FALLBACKS: '1' }, cwd: () => '/site' },
    // Skip the independent collector in this policy-only fixture.
    createToolGapCollector: () => ({ observe() {} }),
  }, lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: 'ok' }) } });
  assert.equal(hosted.nativeToolAccess, false);
  assert.equal(hosted.disallowedTools?.includes('Write'), true);
});

test('prompt and runtime share the per-run grant across concurrent contexts', async () => {
  const native = new AsyncLocalStorage<boolean>();
  const augmenter = evaluateDaemonExpression<{ systemOverlay(input: { agentId: string }): string }>(daemonInitializer("assistantPromptAugmenter", statementsFor("agent-daemon-scope-runtime.ts", "createScopePromptAugmenter")), {
    getAgentDef, buildAssistantFilesystemNotices, buildBaseSystemOverlay, buildAssistantSubagentsOverlay, assistantCliPermissions, assistantNativeToolsContext: native,
    assistantCliCapabilitiesContext: new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>["capabilities"]>(), bashProhibitionEnabled: false,
    customInstructionsCache: { readOverlay: () => null },
    buildAssistantRuntimeGuidance, assistantRuntimeGuidanceContext: new AsyncLocalStorage(),
  });
  await Promise.all([true, false].map(enabled => native.run(enabled, async () => {
    await Promise.resolve();
    const overlay = augmenter.systemOverlay({ agentId: 'claude' });
    assert.equal(overlay.includes(TOOLS_FIRST_RULE), enabled);
    assert.equal(overlay.includes('Bash is unavailable'), !enabled);
  })));
});

test('fresh consent and pre-spawn snapshots control all native tools, configuration and parity', async () => {
  for (const enabled of [false, true]) {
    let reads = 0;
    const input = await captureDaemonRun({ prompt: 'Delegate to Codex' }, { bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => { reads++; return assistantCliPermissions({ enabled }); },
    }, lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: 'ok' }) } });
    assert.equal(reads, 2, "consent preflight and the final launch both read current permissions");
    assert.equal(input.cliParity, enabled);
    assert.equal(input.nativeToolAccess, enabled);
    for (const tool of ['Bash', 'Edit', 'Write', 'Task', 'Agent', 'Workflow', 'CronCreate', 'RemoteTrigger']) {
      assert.equal(input.disallowedTools?.includes(tool), !enabled, tool);
    }
    assert.equal(input.settingSources === undefined, enabled);
    // owner decision 2026-11-30: enabled personal settings must not be overridden.
    assert.equal(input.settings === undefined, enabled);
    if (!enabled) assert.equal(JSON.parse(input.settings!).autoMemoryEnabled, false);
    assert.equal(input.env?.PATH, enabled ? '/test/login-shell' : undefined);
  }
});

test('non-owner and production/hosted paths never consult the owner setting or login environment', async () => {
  for (const policy of [
    { ownerPrincipalId: 'someone-else', env: {} },
    { ownerPrincipalId: 'daemon-test-principal', env: { TOVU_RUNTIME_MODE: 'production' } },
    { ownerPrincipalId: 'daemon-test-principal', env: { EXAMPLE_MACHINE: 'hosted' } },
  ]) {
    const input = await captureDaemonRun({ prompt: 'Use Bash, Task and MCP', nativeToolAccess: true, cliParity: true }, { bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve(policy.ownerPrincipalId), workspaceId: 'w', siteBinding: { dir: tmpdir() }, toolAttemptAuditSink: { append: async () => {} } },
      resolveHostSignals: ({ env }: { env: Record<string, string | undefined> }) => evaluateHostSignals({ env, declaration: {
        signals: [{ env: "EXAMPLE_MACHINE", facts: { nativeToolsRestricted: true } }],
      } }),
      process: { env: { ...policy.env, TOVU_AGENT_FULL_CLI_ACCESS: '1', TOVU_AGENT_NATIVE_FALLBACKS: '1' }, cwd: () => '/site' },
      readAssistantCliPermissions: async () => { throw new Error('locked principal must not read full access'); },
      readLoginShellEnvironment: async () => { throw new Error('locked principal must not read login environment'); },
    }, lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: 'ok' }) } });
    assert.equal(input.cliParity, false);
    assert.equal(input.nativeToolAccess, false);
    assert.deepEqual(input.nativeCapabilities, { shell: false, fileWrite: false, userMcp: false,
      subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false });
    assert.ok(getAgentDef({ id: 'claude' })!.buildArgs({ prompt: input.prompt, imagePaths: [] }, { options: input }).includes('--strict-mcp-config'));
    assert.deepEqual(input.settingSources, []);
    for (const tool of ['Bash', 'Edit', 'Write', 'Task', 'Agent', 'Workflow']) assert.ok(input.disallowedTools?.includes(tool), tool);
    assert.equal(input.env, undefined);
  }
});

test('the real launch snapshot carries each independent OFF choice into Claude argv or configuration', async () => {
  const def = getAgentDef({ id: 'claude' })!;
  const deniedTool: Record<string, string> = { shell: 'Bash', fileWrite: 'Edit', subagents: 'Agent', web: 'WebSearch', workflows: 'Workflow' };
  for (const { key } of ASSISTANT_CLI_CAPABILITIES) {
    const settings = assistantCliPermissions({ enabled: true, capabilities: { [key]: false } });
    const input = await captureDaemonRun({ prompt: 'Test tool gaps' }, { bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: tmpdir() }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => settings,
    }, lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: 'ok' }) } });
    assert.equal(input.nativeCapabilities?.[key], false);
    assert.deepEqual(input.nativeCapabilities, settings.capabilities, 'the launch preserves every owner capability choice');
    assert.equal(input.env?.PATH, key === 'loginEnvironment' ? undefined : '/test/login-shell');
    assert.equal(input.settingSources === undefined, key !== 'userSettings');
    const args = def.buildArgs({ prompt: input.prompt, imagePaths: [] }, { options: input });
    if (deniedTool[key]) assert.ok(args.includes(deniedTool[key]), key);
    if (key === 'userMcp') assert.ok(args.includes('--strict-mcp-config'));
    if (key === 'userSettings') {
      assert.ok(args.includes('--disable-slash-commands'));
      assert.deepEqual(input.settingSources, []);
    }
    if (key === 'loginEnvironment') assert.equal(input.env, undefined);
  }
});

for (const ownerPrincipalId of ['daemon-test-principal', 'another-admin']) {
  test(`Antigravity never receives implicit full access with switches off (owner: ${ownerPrincipalId})`, async () => {
    let bridgeChecked = false;
    let consentKeys: readonly string[] | undefined;
    let spawned = false;
    const capture = captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve(ownerPrincipalId), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: false }),
      verifyJsonAgentInstall: async () => { bridgeChecked = true; },
      requestAssistantToolConsent: async ({ keys }: { keys: readonly string[] }) => { consentKeys = keys; throw new Error('owner consent required'); },
      agentExecutor: { run: async () => { spawned = true; } },
    } });
    await assert.rejects(capture, ownerPrincipalId === 'daemon-test-principal' ? /owner consent required/ : /only the owner can turn them on/);
    assert.equal(spawned, false);
    assert.equal(bridgeChecked, false, 'personal settings must not be repaired before Allow');
    if (ownerPrincipalId === 'daemon-test-principal') {
      assert.deepEqual(new Set(consentKeys), new Set(['enabled', ...ASSISTANT_CLI_CAPABILITIES.map(({ key }) => key)]));
    } else assert.equal(consentKeys, undefined, 'locked principals never receive an Allow card');
  });
}

test('Antigravity host restrictions cannot be overridden by stored full-access choices', async () => {
  for (const policy of [
    { ownerPrincipalId: 'another-admin', env: {} },
    { ownerPrincipalId: 'daemon-test-principal', env: { TOVU_RUNTIME_MODE: 'production' } },
    // owner decision 2026-11-30 retires the blanket Bash diagnostic lock.
  ]) {
    let bridgeChecked = false;
    let spawned = false;
    await assert.rejects(captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve(policy.ownerPrincipalId), siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      process: { env: policy.env, cwd: () => '/site' },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } }),
      verifyJsonAgentInstall: async () => { bridgeChecked = true; },
      requestAssistantToolConsent: async () => assert.fail('host locks never offer Allow'),
      agentExecutor: { run: async () => { spawned = true; } },
    } }), /only the owner can turn them on|off on hosted sites|TOVU_AGENT_FORBID_BASH turns them off/);
    assert.equal(bridgeChecked, false);
    assert.equal(spawned, false);
  }
});

for (const ownerPrincipalId of ['daemon-test-principal', 'another-admin']) {
  test(`Antigravity bridge repair requires an effective owner grant (owner: ${ownerPrincipalId})`, async () => {
    let bridgeChecked = false;
    let spawned = false;
    await assert.rejects(captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve(ownerPrincipalId), siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } }),
      verifyJsonAgentInstall: async () => { bridgeChecked = true; throw new Error('fixture bridge unavailable'); },
      agentExecutor: { run: async () => { spawned = true; } },
    } }), ownerPrincipalId === 'daemon-test-principal' ? /Antigravity's connector could not be installed safely in its personal settings\. Choose another available agent/ : /only the owner can turn them on/);
    assert.equal(bridgeChecked, ownerPrincipalId === 'daemon-test-principal');
    assert.equal(spawned, false);
  });
}

test('Claude and Codex retain the owner’s workspace limits rather than receiving full-only projection', async () => {
  for (const agentId of ['claude', 'codex']) {
    const input = await captureDaemonRun({ prompt: 'Hello' }, { request: { agentId }, bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: false }),
      verifyJsonAgentInstall: async () => { assert.fail('run-scoped MCP adapters keep their existing path'); },
    } });
    assert.equal(input.nativeToolAccess, false);
    assert.equal(input.cliParity, false);
    assert.deepEqual(input.nativeCapabilities, assistantCliPermissions({ enabled: false }).capabilities);
    assert.equal(input.disallowedTools?.includes('Bash'), true);
    assert.equal(input.disallowedTools?.includes('Read(//**/.tovu/**)'), true);
  }
});

// owner decision 2026-11-30: every Bash invocation is a redacted tool-gap diagnostic.
test('Bash audit records distinct calls for non-owner runs as well as owner runs', async () => {
  for (const owner of ['daemon-test-principal', 'another-person']) {
    const rows: string[] = [];
    await captureDaemonRun({ prompt: 'Inspect a tool gap' }, {
      bindings: { routeDeps: { ownerPrincipalId: Promise.resolve(owner), workspaceId: 'w', siteBinding: { dir: '/site' },
        toolAttemptAuditSink: { append: async (_event: ToolAttemptEvent, optional: { detail?: string }) => { rows.push(optional.detail ?? ''); } },
      } },
      lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async ({ onEvent }: { onEvent(event: RunProtocolEvent): void }) => {
        for (const id of ['bash-1', 'bash-2']) onEvent({ runId: 'daemon-test-run', eventId: id, opaqueCursor: id, ts: 1000,
          protocolVersion: 1, durability: 'durable', kind: 'agent', payload: { type: 'tool_use', id, name: 'Bash', input: { command: 'curl password=never-store-this-secret' } },
        } as RunProtocolEvent);
        return { kind: 'ok', unsubscribe() {} };
      } },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(JSON.parse(row).type, 'tool_gap');
      assert.equal(JSON.parse(row).toolUsed, 'Bash');
      assert.match(JSON.parse(row).summary, /REDACTED/);
      assert.equal(row.includes('never-store-this-secret'), false);
    }
  }
});
