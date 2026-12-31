import { tmpdir } from "node:os";
import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { assistantCliPermissions, TOOLS_FIRST_RULE } from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_CLI_CAPABILITIES } from "@tovu/contracts/assistant-subagents-policy";
import { getAgentDef, startupFailureMessage } from "@jini-ai/agent-runtime";
import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { statementsFor, captureDaemonRun, daemonInitializer, evaluateDaemonExpression } from './helpers/daemon-source.js';
import { buildBaseSystemOverlay, buildAssistantSubagentsOverlay } from '../assistant-system-overlay.js';
import { evaluateHostSignals } from "@tovu/contracts/host-signals";
import type { RunProtocolEvent } from '@jini-ai/protocol';
import type { ToolAttemptEvent } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { buildAssistantRuntimeGuidance } from "../assistant-runtime-guidance.js";
import { SiteCatalogTooLargeError } from "../agent-daemon-site-tools.js";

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
    assert.equal(JSON.parse(input.settings!).autoMemoryEnabled, false, "site host settings remain active with personal settings ON");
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
    assert.ok(args.includes('--strict-mcp-config'), 'personal MCP servers stay out whatever else is off');
    if (key === 'userSettings') {
      assert.ok(args.includes('--disable-slash-commands'));
      assert.deepEqual(input.settingSources, []);
    }
    if (key === 'loginEnvironment') assert.equal(input.env, undefined);
  }
});

test('the owner who switched tools off is asked before Antigravity runs', async () => {
    let bridgeChecked = false;
    let consentKeys: readonly string[] | undefined;
    let spawned = false;
    const incidents = createRouteIncidentReporter();
    const sentinel = new Error('owner consent required');
    const capture = captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
      reporter: incidents.reporter,
      routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: false }),
      verifyJsonAgentInstall: async () => { bridgeChecked = true; },
      requestAssistantToolConsent: async ({ keys }: { keys: readonly string[] }) => { consentKeys = keys; throw sentinel; },
      agentExecutor: { run: async () => { spawned = true; } },
    } });
    await assert.rejects(capture, (error: Error) => {
      assert.equal(incidents.reports.length, 1);
      const [report] = incidents.reports;
      const id = assertRecordedIncidentId({ report });
      assert.strictEqual(report?.error, sentinel);
      assert.equal(error.message, `startup failed at tool access consent\nReference ${id}.`);
      return true;
    });
    assert.equal(spawned, false);
    assert.equal(bridgeChecked, false, 'personal settings must not be repaired before Allow');
    assert.deepEqual(new Set(consentKeys), new Set(['enabled', ...ASSISTANT_CLI_CAPABILITIES.map(({ key }) => key)]));
});

test('another admin gets Antigravity with full access and is never shown the owner card', async () => {
  let connectorName: string | undefined;
  const input = await captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
    routeDeps: { ownerPrincipalId: Promise.resolve('another-admin'), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
    readAssistantCliPermissions: async () => assert.fail('the switches belong to the owner'),
    requestAssistantToolConsent: async () => assert.fail('only the owner can be asked'),
    verifyJsonAgentInstall: async ({ ctx }: { ctx: { serverName: string } }) => { connectorName = ctx.serverName; },
  }, lifecycle: { waitForTerminal: () => new Promise(() => {}), emit: async () => {} } });
  assert.equal(input.nativeToolAccess, true);
  assert.equal(connectorName, 'tovu-site');
  assert.equal(input.permissionMode, 'bypass');
  assert.deepEqual(input.nativeCapabilities, { ...assistantCliPermissions({ enabled: true }).capabilities, userMcp: true });
  assert.equal(input.filesystemAccess, 'restricted', 'the whole-machine file level stays owner-only');
  assert.equal(input.disallowedTools?.includes('Read(//**/.tovu/**)'), true);
});

test('Antigravity host restrictions cannot be overridden by stored full-access choices', async () => {
  for (const policy of [
    { ownerPrincipalId: 'another-admin', env: { TOVU_RUNTIME_MODE: 'production' } },
    { ownerPrincipalId: 'another-admin', env: { TOVU_AGENT_FORBID_BASH: '1' } },
    { ownerPrincipalId: 'daemon-test-principal', env: { TOVU_RUNTIME_MODE: 'production' } },
    { ownerPrincipalId: 'daemon-test-principal', env: { TOVU_AGENT_FORBID_BASH: '1' } },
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
  test(`Antigravity bridge repair failure stops the launch (owner: ${ownerPrincipalId})`, async () => {
    let bridgeChecked = false;
    let spawned = false;
    await assert.rejects(captureDaemonRun({ prompt: 'Hello' }, { request: { agentId: 'antigravity' }, bindings: {
      routeDeps: { ownerPrincipalId: Promise.resolve(ownerPrincipalId), siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } }),
      verifyJsonAgentInstall: async () => { bridgeChecked = true; throw new Error('fixture bridge unavailable'); },
      agentExecutor: { run: async () => { spawned = true; } },
    } }), /Antigravity's connector could not be installed safely in its personal settings\. Choose another available agent/);
    assert.equal(bridgeChecked, true);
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

async function failedCatalogStart(error: Error) {
  const incidents = createRouteIncidentReporter();
  const capture = captureDaemonRun({ prompt: 'Hello' }, { bindings: {
    reporter: incidents.reporter, startupMessage: startupFailureMessage,
    routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal'), workspaceId: 'w', siteBinding: { dir: '/site' }, toolAttemptAuditSink: { append: async () => {} } },
    siteTools: { start: async () => { throw error; }, withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
  } });
  let message = '';
  await assert.rejects(capture, (failure: Error) => { message = failure.message; return true; });
  return { message, id: assertRecordedIncidentId({ report: incidents.reports[0] }) };
}

const START_FAILED = 'The assistant could not start. Correct the reported cause, then send again.\nStartup stage: site tool catalog\nCause: ';

test('a run that cannot get ready says which step failed and why', async () => {
  const { message, id } = await failedCatalogStart(new Error('site catalog refused (503)'));
  assert.equal(message, `${START_FAILED}site catalog refused (503)\nReference ${id}.`);
});

test('a run stopped by an oversized tool list says what to turn off', async () => {
  const tooLarge = new SiteCatalogTooLargeError({ what: 'tools', limitBytes: 16 * 1024 * 1024 });
  const { message, id } = await failedCatalogStart(tooLarge);
  assert.equal(message, `${START_FAILED}${tooLarge.message}\nReference ${id}.`);
});

test('a secret or a local path in the cause is not shown', async () => {
  const appKey = `tovu_ak_0123456789ab.${'S'.repeat(32)}`;
  const vendorKey = `sk-ant-api03-${'A1b2'.repeat(12)}`;
  const { message } = await failedCatalogStart(new Error(`refused for ${appKey} and ${vendorKey} at /Users/someone/site/config.json`));
  assert.match(message, /Cause: refused for /);
  for (const secret of ['S'.repeat(32), vendorKey, '/Users/someone']) assert.equal(message.includes(secret), false, secret);
});
