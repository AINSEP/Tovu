import { omitPlaybook } from "../playbook.js";
import { getEffective } from "#src/features/settings/index";
import { composeAgentPluginPreferences } from "#src/server/runtime/composition/agent-plugin-service-ports";
import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { writeFileSync } from 'node:fs';
import { cp, mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureSettingDefinitions, InMemorySettingsRepo } from '@jini-ai/core/settings';
import { InMemoryPrincipalRepo } from '@jini-ai/user-management/server';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createToolRegistry } from '@jini-ai/core';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { createAccessApprover } from '../tool-registrations.js';
import { createToolExecutor } from '@jini-ai/daemon';
import { AWAITING_ANSWER_NOTICE, createDurableRecovery, type DurableRun, type DurableRunStore, type RecoveryPorts } from '@jini-ai/chat/server/durable-runs';
import { createTempSiteLayoutFixture } from '#src/__tests__/fixtures/site-layout-context';
import { toolMetadata as themeMetadata } from '../../contracts/core/tool-metadata/theme.js';
import { ASK_CHOICE_TOOL_ID, askAgentPluginChoice } from '../ask-choice-tool.js';
import { ensureAdminInterfaceSettingDefinitions } from '@jini-ai/cms/settings/site/admin-interface';
import { createSettingsPrincipalLookup, set } from '../../features/settings/index.js';
import { pluginPreflightFixture } from "#src/server/runtime/composition/modules/__tests__/assistant-agent-plugin-preflight.fixture";
import { captureDaemonRun } from '../../server/inbound/assistant/__tests__/helpers/daemon-source.js';
import { buildAgentPluginSearchRegistrations } from '../../features/agent-plugins/tool-registrations.js';
import { rankInstalledAgentPlugins, resolveAgentPluginRefs, resolveAgentPluginGuidance } from '../../features/agent-plugins/lifecycle.js';
import { setAgentPluginEnabled } from '../../features/agent-plugins/set-enabled.js';
import { createAutomaticPluginRuns } from '../../features/agent-plugins/automatic-agent-plugins.js';
import { bindAutomaticGuidanceResolver, type AutomaticPluginRun } from '@jini-ai/agent-plugins/site/automatic-agent-plugins';
import { loadAgentPluginSearchCandidates } from '../../features/agent-plugins/tool-registrations.js';
import { createAutomaticAgentPluginUse } from '@jini-ai/agent-plugins/lifecycle';
import { agentPluginSourceDir } from '../../../../../development/test-support/agent-plugin-source.mjs';

// Real catalog, activation, ranker, skill resolution and effective settings. No daemon boot.
async function fixture(t: TestContext, { pluginId = 'synthetic-author', count = 1, trusted = true, maturity, linked = [] }: { pluginId?: string; count?: number; trusted?: boolean; maturity?: 'untested' | 'soon'; linked?: readonly string[] } = {}) {
  const site = createTempSiteLayoutFixture({});
  t.after(site.cleanup);
  const workspaceId = 'workspace-auto';
  const layout = site.deps.agentPluginLayout;
  const workspace = layout.forWorkspace({ workspaceId });
  const pluginIds = Array.from({ length: count }, (_, i) => count === 1 ? pluginId : `synthetic-${String(i).padStart(2, '0')}`);
  for (const id of pluginIds) {
    const packageDir = path.join(workspace.pluginPackagesDir({ pluginId: id }), 'a'.repeat(64));
    await mkdir(path.join(packageDir, 'skills', id), { recursive: true });
    await writeFile(path.join(packageDir, 'plugin.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: id, version: '1.0.0', keywords: ['holography'], extensions: { tovu: { id: `test/${id}`, displayName: count === 1 ? 'Synthetic Author' : id, provides: ['theme-authoring'], maturity } } }));
    await writeFile(path.join(packageDir, 'skills', id, 'SKILL.md'), `---\nname: ${id}\ndescription: Holography instructions\n---\nUse holographic layout discipline.\n`);
  }
  // Linked = the real package bytes Tovu ships from the linked Jini checkout, manifests unchanged.
  for (const id of linked) {
    await cp(agentPluginSourceDir({ pluginId: id }), path.join(workspace.pluginPackagesDir({ pluginId: id }), 'a'.repeat(64)), { recursive: true });
    pluginIds.push(id);
  }
  await writeFile(path.join(workspace.root, 'activations.json'), JSON.stringify({ schemaVersion: 1, plugins: Object.fromEntries(pluginIds.map(id => [id, { enabled: true, origin: 'bundled', updatedAt: '2026-10-18T00:00:00.000Z', updatedBy: 'fixture' }])) }));
  // The fixture represents a build-seeded package; untrusted = a bundled id at a digest the build did not ship.
  await writeFile(path.join(workspace.root, 'bundled-digests.json'), JSON.stringify({ schemaVersion: 1, plugins: Object.fromEntries(pluginIds.map(id => [id, { archiveDigest: (trusted ? 'a' : 'b').repeat(64) }])) }));
  const settingsRepo = new InMemorySettingsRepo();
  const clock = { nowIso: () => '2026-10-18T00:00:00.000Z', nowMs: () => 0 };
  let counter = 0;
  const idGen = { newId: () => `id-${++counter}` };
  const principalRecords = new InMemoryPrincipalRepo({});
  const principalRepo = Object.assign(principalRecords, createSettingsPrincipalLookup({ repo: principalRecords }));
  const settingsUiTabsReady = ensureAdminInterfaceSettingDefinitions({ settingsRepo, ensureSettingDefinitions, clock, ids: idGen, principals: { findActiveById: async ({ id }) => ({ id }) } }, { systemPrincipalId: 'system' });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const preferences = composeAgentPluginPreferences({ settings: { repo: settingsRepo, clock, ids: idGen,
    principals: createSettingsPrincipalLookup({ repo: principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) } });
  const runs = createAutomaticPluginRuns({ askAgentPluginChoice, deps: { workspaceId, agentPluginLayout: layout, siteTitleReady: settingsUiTabsReady,
    preferences,
  }, surfaces: { surfaceExchanges, assertAccessApprover: createAccessApprover({ principalRepo, workspaceId }) } }, { rank: (input, optional) => omitPlaybook({ items: rankInstalledAgentPlugins(input, optional) }) });
  const published: Parameters<AutomaticPluginRun['publish']>[0][] = [];
  const context: AutomaticPluginRun = { principal: { id: 'alice' }, conversationId: 'chat', state: { decision: null, excluded: [] }, query: 'Design holography', pinned: [], signal: new AbortController().signal, emitSurface: async () => { assert.fail('Auto must not ask'); }, publish: async value => { published.push(value); } };
  await settingsUiTabsReady;
  return { runs, context, published, workspaceId, workspace, layout, pluginId, principalRepo, settingsRepo, clock, idGen, surfaceExchanges, preferences };
}

test('Auto preflight delivers full primary guidance once before guarded writes', async t => {
  const { runs, context, published, pluginId } = await fixture(t);
  const note = await runs.start({ runId: 'preflight', context });
  assert.match(note, /AGENT_PLUGIN pluginId="synthetic-author"/);
  assert.match(note, /Use holographic layout discipline/);
  assert.equal(published.length, 1, 'complete preflight guidance marks the primary loaded');
  const gate = { principal: context.principal, run: { id: 'preflight' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: context.signal };
  assert.equal(await runs.prepareGuidance(gate), '');
  assert.deepEqual(published.at(-1)?.plugins, [{ id: pluginId, name: 'Synthetic Author' }]);
  assert.equal(await runs.prepareGuidance(gate), '', 'backstop must load only once');
  await runs.start({ runId: 'backstop', context: { ...context, query: 'hello' } });
  assert.match(await runs.prepareGuidance({ ...gate, run: { id: 'backstop' } }), /Use holographic layout discipline/);
  assert.equal(await runs.prepareGuidance({ ...gate, run: { id: 'backstop' } }), '');
  runs.forget({ runId: 'preflight' });
  runs.forget({ runId: 'backstop' });
});

for (const action of ['use', 'skip'] as const) {
  for (const checkpointed of [false, true]) {
    test(`pending Ask ${action}: ${checkpointed ? 'process loss ends the turn and honours a late answer' : 'real recovery replaces the attempt without another card'}`, async t => {
      const f = await fixture(t, { count: 2 });
      const { createSettingsPrincipalLookup } = await import('../../features/settings/index.js');
      await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
      await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
        input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: 'ask' } });
      const selected = action === 'use' ? ['synthetic-00'] : [];
      let cards = 0;
      let exchangeId = '';
      let savedCard: unknown;
      let opened!: () => void;
      const opening = new Promise<void>(resolve => { opened = resolve; });
      const answer = (id: string) => f.surfaceExchanges.deliver({ exchangeId: id, principalId: 'alice', params: { __choiceAction: action, selections: selected } }, { toolId: ASK_CHOICE_TOOL_ID });
      const abort = new AbortController();
      const context = { ...f.context, signal: abort.signal,
        publish: async (value: Parameters<AutomaticPluginRun['publish']>[0]) => {
          if (abort.signal.aborted) throw new Error('cannot emit on a terminal attempt');
          await f.context.publish(value);
        }, emitSurface: async (emission: Parameters<AutomaticPluginRun['emitSurface']>[0]) => {
          if (emission.channel === 'user_message') {
            assert.equal(typeof emission.payload.surfaceUri, 'string');
            assert.equal(typeof emission.payload.text, 'string');
            return;
          }
        cards++;
        savedCard = emission.payload.resource;
        const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
        const id = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
        assert.ok(id);
        if (cards === 1) { exchangeId = id; opened(); }
        else answer(id); // Let broken duplicate-card behavior settle instead of hanging the test.
      } };
      const first = f.runs.start({ runId: 'old', messageId: 'answer', context });
      t.after(() => { answer(exchangeId); f.runs.forget({ runId: 'old' }); f.runs.forget({ runId: 'next' }); });
      await opening;
      let current: DurableRun = {
        messageId: 'answer', conversationId: 'chat', runId: 'old', workspaceId: f.workspaceId, principalId: 'alice', engine: 'daemon',
        request: { agentId: 'claude', contextRef: JSON.stringify({ prompt: 'Design holography', conversationId: 'chat', agentPluginState: context.state }) },
        // The card can be emitted before its checkpoint reaches storage. Recovery must still
        // share the in-memory exchange when it advances this logical message to a new attempt.
        message: { id: 'answer', role: 'assistant', content: '', runId: 'old', runStatus: 'running', events: checkpointed ? [{ kind: 'ext', name: 'mcp-ui', data: savedCard }] : [] },
        transcript: [], recoveryCount: 0, recoveryDeadline: null, attemptStartedAt: 0, lastProgressAt: 20_000,
        cancelReason: null, sessionId: null, sessionConfirmed: false, child: null, attemptBase: [],
      };
      const settlements: Parameters<RecoveryPorts['settle']>[0][] = [];
      const launches: string[] = [];
      let retry: Promise<string> | undefined;
      const store = {
        load: async () => current,
        advance: async ({ nextRunId, events }: Parameters<DurableRunStore['advance']>[0]) => {
          current = { ...current, runId: nextRunId, message: { ...current.message, runId: nextRunId, events: [...events] } };
          return true;
        },
        recoveryClock: async () => {},
      } as unknown as DurableRunStore;
      const recovery = createDurableRecovery({
        store, now: () => 20_000, mintRunId: () => 'next', probe: async () => 'dead', attach: () => {},
        cancelAttempt: async ({ runId }) => { abort.abort(); f.runs.forget({ runId }, { preservePending: true }); },
        verifyChildDead: async () => true, supportsNativeResume: () => false,
        launch: async ({ run, request }) => {
          launches.push(run.runId);
          const decoded = JSON.parse(request.contextRef);
          retry = f.runs.start({ runId: run.runId, messageId: decoded.assistantMessageId,
            context: { ...context, publish: f.context.publish, signal: new AbortController().signal, state: decoded.agentPluginState } });
        },
        settle: async value => { settlements.push(value); return true; },
      }, { report: { info() {} } });
      assert.equal(await recovery.recover({ messageId: 'answer', trigger: 'boot' }, {}), checkpointed ? 'finalized' : 'continued');
      if (checkpointed) {
        assert.deepEqual(launches, []);
        assert.equal(settlements.length, 1);
        assert.deepEqual(settlements[0]?.events.at(-1), { kind: 'status', label: AWAITING_ANSWER_NOTICE, code: 'run_terminal_answer_interrupted' });
      } else {
        assert.deepEqual(launches, ['next']);
        assert.equal(current.runId, 'next', 'exercise recover.ts minting a replacement attempt');
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(f.surfaceExchanges.size(), 1, 'attempt disposal must keep the unanswered exchange');
      assert.equal(answer(exchangeId).ok, true);
      const notes = [await first];
      if (retry) notes.push(await retry);
      const decidedContext = { ...context, publish: f.context.publish, signal: new AbortController().signal };
      notes.push(await f.runs.start({ runId: 'next', messageId: checkpointed ? 'following-answer' : 'answer', context: decidedContext }));
      assert.equal(cards, 1, 'pending, decided and late-answer retries must reuse the original question');
      assert.equal(f.surfaceExchanges.size(), 0);
      const decided = { decision: { selected, asked: true, ...(action === 'use' ? { delivered: ['synthetic-00'] } : {}) }, excluded: action === 'use' ? ['synthetic-01'] : ['synthetic-00', 'synthetic-01'] };
      assert.deepEqual(f.published.at(-1)?.state, decided);
      assert.equal(f.published.length, 1, 'late consent is carried into the following turn');
      for (const note of notes) {
        if (action === 'use') { assert.match(note, /synthetic-00/); assert.doesNotMatch(note, /synthetic-01/); }
        else assert.equal(note, '');
      }
      await assert.rejects(f.runs.start({ runId: 'next', context: { ...decidedContext, conversationId: 'another-chat' } }), /unavailable/);
      await assert.rejects(f.runs.start({ runId: 'next', context: { ...decidedContext, principal: { id: 'bob' } } }), /unavailable/);
      f.runs.forget({ runId: 'next' });
      f.runs.forget({ runId: 'old' });
      // Logical disposal allows a fresh controller, with no aliases pointing at the old one.
      await f.runs.start({ runId: 'next', messageId: 'answer', context: decidedContext });
      assert.equal(cards, 2);
      assert.equal(f.surfaceExchanges.size(), 0);
      f.runs.forget({ runId: 'next' });
    });
  }
}

test('controller identity binds principal and conversation; disposal removes every attempt alias', async t => {
  const f = await fixture(t);
  await f.runs.start({ runId: 'one', messageId: 'answer', context: { ...f.context, query: 'hello' } });
  await assert.rejects(f.runs.start({ runId: 'one', messageId: 'answer', context: { ...f.context, conversationId: 'other-chat' } }), /unavailable/);
  await assert.rejects(f.runs.start({ runId: 'two', messageId: 'answer', context: { ...f.context, conversationId: 'other-chat' } }), /unavailable/);
  await assert.rejects(f.runs.start({ runId: 'two', messageId: 'answer', context: { ...f.context, principal: { id: 'bob' } } }), /unavailable/);
  await f.runs.start({ runId: 'two', messageId: 'answer', context: { ...f.context, query: 'hello' } });
  f.runs.forget({ runId: 'one' });
  assert.match(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'two' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), /Use holographic layout discipline/);
  f.runs.forget({ runId: 'two' });
  assert.equal(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'two' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), '');
  // Reusing both identities after disposal constructs a clean, independently bound controller.
  await f.runs.start({ runId: 'two', messageId: 'answer', context: { ...f.context, conversationId: 'other-chat', principal: { id: 'bob' }, query: 'hello' } });
  assert.match(await f.runs.prepareGuidance({ principal: { id: 'bob' }, run: { id: 'two' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), /Use holographic layout discipline/);
  f.runs.forget({ runId: 'two' });
});

test("Don't ask again writes Auto only for the answering principal through the real setting service", async t => {
  const f = await fixture(t);
  const { createSettingsPrincipalLookup } = await import('../../features/settings/index.js');
  const principals = createSettingsPrincipalLookup({ repo: f.principalRepo });
  for (const id of ['alice', 'bob']) {
    await f.principalRepo.save({ id, workspaceId: f.workspaceId, kind: 'user', displayName: id, status: 'active', createdAt: f.clock.nowIso() });
    await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals, authorize: async () => ({ allowed: true, reason: 'test' }) },
      input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: id, callerPrincipalId: id, authWorkspaceId: f.workspaceId, value: 'ask' } });
  }
  const read = async (principalId: string) => {
    const setting = await getEffective({ deps: { repo: f.settingsRepo }, namespace: 'core.interface', key: 'chatAgentPlugins', scopeContext: { workspaceId: f.workspaceId, principalId } });
    assert.ok(setting, 'the registered preference must resolve');
    return setting;
  };
  assert.match(await f.runs.start({ runId: 'ask-auto', context: { ...f.context, emitSurface: async emission => {
    if (emission.channel === 'user_message') {
      assert.equal(typeof emission.payload.surfaceUri, 'string');
      assert.equal(typeof emission.payload.text, 'string');
      return;
    }
    assert.equal((await read('alice')).value, 'ask', 'opening the form must not change the setting');
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId: 'bob', params: { __choiceAction: 'auto', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, false);
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId: 'alice', params: { __choiceAction: 'auto', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, true);
  } } }), /Use holographic layout discipline/);
  assert.deepEqual(f.published.at(-1)?.plugins, [{ id: f.pluginId, name: 'Synthetic Author' }]);
  assert.equal((await read('alice')).value, 'auto');
  assert.equal((await read('bob')).value, 'ask');
  assert.equal(f.surfaceExchanges.size(), 0);
  f.runs.forget({ runId: 'ask-auto' });
});

test('CLI onStarted retains the Codex prompt carrier and explicit reads stay complete', async t => {
  const f = await fixture(t);
  // The daemon now asks the site's sole controller through its actual authenticated RPC.
  const siteTools = await pluginPreflightFixture({ t, context: { principalId: 'alice', conversationId: 'chat', prompt: 'Design holography', userPrompt: 'Design holography' },
    plugins: { controller: f.runs, pinnedPrefix: async () => '', emit: async () => {}, refusalPrefix: () => '' },
    tools: [f.runs.loadRegistration], prepareGuidance: f.runs.prepareGuidance });
  const input = await captureDaemonRun({ principalId: 'alice', conversationId: 'chat', prompt: 'Design holography', userPrompt: 'Design holography' }, {
    request: { agentId: 'codex' },
    lifecycle: { waitForTerminal: () => new Promise(() => {}), onCancelRequested: () => () => {}, stream: async () => {}, emit: async () => {} },
    bindings: {
      siteTools,
      routeDeps: { workspaceId: f.workspaceId, agentSessions: { getSessionId: async () => null, setSessionId: async () => {} } },
      liveRunTracker: { register() {}, hasConcurrentLiveRun: () => false },
      waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 20_000,
    },
  });
  assert.match(input.prompt, /load_agent_plugin/);
  assert.match(input.prompt, /Use holographic layout discipline/);
  assert.match(input.prompt, /Design holography/);
  const loaded = await siteTools.remote.execute({ principal: { id: 'alice' }, run: { id: 'daemon-test-run' },
    toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(loaded.status, 'completed');
  assert.equal((loaded.output as { status: string }).status, 'loaded', 'tool guidance must rejoin the controller retained after preflight returns');
  assert.match(JSON.stringify(loaded.output), /Use holographic layout discipline/);
  f.runs.forget({ runId: 'daemon-test-run' });
});

test('CLI preflight preserves the answer receipt channel in the durable run stream', async t => {
  const resource = { type: 'resource', resource: { uri: 'ui://tovu/ask-choice/alice/one', mimeType: 'text/html', text: '<form>Choose</form>' } };
  const receipt = { id: 'answer:one', surfaceUri: resource.resource.uri, text: 'Agent plugins: GitHub', answerText: 'GitHub' };
  const wire: Record<string, unknown>[] = [];
  const siteTools = await pluginPreflightFixture({ t, context: { principalId: 'alice', conversationId: 'chat', prompt: 'Use the repository' }, plugins: {
    controller: { forget() {}, start: async ({ context }) => {
      await context.emitSurface({ channel: 'mcp-ui', payload: { resource } });
      await context.emitSurface({ channel: 'user_message', payload: receipt });
      return '';
    } }, pinnedPrefix: async () => '', emit: async ({ payload }) => { wire.push(payload); }, refusalPrefix: () => '',
  } });
  await captureDaemonRun({ principalId: 'alice', conversationId: 'chat', prompt: 'Use the repository' }, {
    bindings: { siteTools,
      routeDeps: { agentSessions: { getSessionId: async () => null, setSessionId: async () => {} } },
      liveRunTracker: { register() {}, hasConcurrentLiveRun: () => false },
      waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 20_000,
    },
  });
  assert.deepEqual(wire, [
    { type: 'mcp-ui', toolUseId: 'agent-plugins:daemon-test-run', resource },
    { type: 'user_message', ...receipt },
  ]);
});

for (const maturity of ['untested', 'soon', undefined] as const) {
  test(`load_agent_plugin carries maturity ${maturity ?? '(absent)'}`, async t => {
    const f = await fixture(t, { maturity });
    t.after(() => f.runs.forget({ runId: 'maturity' }));
    await f.runs.start({ runId: 'maturity', context: { ...f.context, query: 'unrelated' } });
    const registry = createToolRegistry({});
    registry.register(f.runs.loadRegistration);
    const executor = createToolExecutor({ registry }, { prepareGuidance: f.runs.prepareGuidance });
    const result = await executor.execute({ principal: f.context.principal, run: { id: 'maturity' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
    assert.equal(result.status, 'completed');
    const output = result.output as { status: string; maturity?: string };
    assert.equal(output.status, 'loaded');
    assert.equal(output.maturity, maturity);
    assert.equal(Object.hasOwn(output, 'maturity'), maturity !== undefined);
    assert.equal(JSON.stringify(output).includes("Before saving keys or acting with this plugin"), maturity !== undefined);
  });
}

test('automatic tool guidance warns before actions for an untested plugin', async t => {
  const f = await fixture(t, { maturity: 'untested' });
  t.after(() => f.runs.forget({ runId: 'maturity-auto' }));
  await f.runs.start({ runId: 'maturity-auto', context: { ...f.context, query: 'hello' } });
  const guidance = await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'maturity-auto' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal });
  assert.match(guidance, /Before saving keys or acting with this plugin/);
  assert.match(guidance, /Use holographic layout discipline/);
});

test('load_agent_plugin uses the real resolver and publishes the loaded chip through the real executor', async t => {
  const f = await fixture(t);
  await f.runs.start({ runId: 'explicit', context: { ...f.context, query: 'unrelated' } });
  assert.equal(f.published.length, 0);
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const executor = createToolExecutor({ registry }, { prepareGuidance: f.runs.prepareGuidance });
  const result = await executor.execute({ principal: f.context.principal, run: { id: 'explicit' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(result.status, 'completed');
  assert.equal((result.output as { status: string }).status, 'loaded');
  assert.match(JSON.stringify(result.output), /Use holographic layout discipline/);
  assert.deepEqual(f.published.at(-1)?.plugins, [{ id: f.pluginId, name: 'Synthetic Author' }]);
  assert.equal(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'explicit' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), '');
  const missing = await executor.execute({ principal: f.context.principal, run: { id: 'explicit' }, toolId: 'load_agent_plugin', input: { pluginId: 'not-installed' } });
  assert.equal(missing.status, 'completed');
  assert.equal((missing.output as { status: string }).status, 'missing');
  assert.doesNotMatch((missing.output as { note: string }).note, /plugins_set_enabled|enabled:true|agent_plugin_not_installed/);
  f.runs.forget({ runId: 'explicit' });
});

test('an unavailable plugin file is a failed tool call with the reason', async t => {
  const f = await fixture(t);
  const run = { id: 'unavailable-file' };
  t.after(() => f.runs.forget({ runId: run.id }));
  await f.runs.start({ runId: run.id, context: { ...f.context, query: 'unrelated' } });
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const executor = createToolExecutor({ registry });
  const result = await executor.execute({ principal: f.context.principal, run, toolId: 'load_agent_plugin',
    input: { pluginId: f.pluginId, file: 'no-such-reference.md' } });

  assert.equal(result.status, 'failed', 'an unavailable load must never be reported as completed');
  assert.equal(result.errorKind, 'validation');
  assert.match(result.error ?? '', /not found|does not exist|could not be read|unreadable/i);
  assert.deepEqual(f.runs.guidanceIds({ runId: run.id }), []);
});

test('inactive plugin returns setup guidance and the activation call while tools remain off', async t => {
  const f = await fixture(t, { pluginId: 'higgsfield-media' });
  await setAgentPluginEnabled({ agentPluginLayout: f.layout, workspaceId: f.workspaceId, pluginId: f.pluginId, enabled: false, actor: 'fixture' });
  await f.runs.start({ runId: 'inactive', context: f.context });
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const executor = createToolExecutor({ registry });
  const input = { principal: f.context.principal, run: { id: 'inactive' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } };
  const result = await executor.execute(input);
  assert.equal(result.status, 'completed');
  const output = result.output as { status: string; guidance: string; note: string };
  assert.equal(output.status, 'installed-but-inactive');
  assert.match(output.guidance, /Use holographic layout discipline/);
  assert.match(output.guidance, /off/);
  assert.match(output.guidance, /tools are unavailable/);
  assert.ok(output.note.includes('plugins_set_enabled({family:"agent-plugin",pluginId:"higgsfield-media",enabled:true})'));
  assert.match(output.note, /Read-only guidance/);
  assert.doesNotMatch(output.note, /agent_plugin_higgsfield_media/);
  assert.equal(f.published.length, 0);
  const stillInactive = await executor.execute(input);
  assert.equal((stillInactive.output as { status: string }).status, 'installed-but-inactive');
  assert.equal((stillInactive.output as { guidance: string }).guidance, output.guidance);
  assert.equal(f.published.length, 0, 'repeated off guidance must not publish active plugin usage');
  const stillOff = await resolveAgentPluginRefs({ pluginRefIds: [f.pluginId], workspaceLayout: f.workspace }, { deliveryMode: 'inject' });
  assert.equal(stillOff.ok, false);
  if (!stillOff.ok) assert.match(stillOff.reason, /is not enabled/);
  await setAgentPluginEnabled({ agentPluginLayout: f.layout, workspaceId: f.workspaceId, pluginId: f.pluginId, enabled: true, actor: 'fixture' });
  const retry = await executor.execute(input);
  assert.equal((retry.output as { status: string }).status, 'loaded');
  assert.match((retry.output as { guidance: string }).guidance, /Use holographic layout discipline/);
  const again = await executor.execute(input);
  assert.equal((again.output as { status: string }).status, 'loaded');
  assert.equal((again.output as { guidance: string }).guidance, (retry.output as { guidance: string }).guidance);
  f.runs.forget({ runId: 'inactive' });
});

/** Write activations synchronously so a flip can land inside the synchronous rank port. O(p). */
function writeActivationsSync({ root, enabled }: { root: string; enabled: Record<string, boolean> }): void {
  writeFileSync(path.join(root, 'activations.json'), JSON.stringify({ schemaVersion: 1, plugins: Object.fromEntries(Object.entries(enabled).map(([id, on]) => [id, { enabled: on, origin: 'bundled', updatedAt: '2026-10-18T00:00:00.000Z', updatedBy: 'fixture' }])) }));
}

test('an off plugin is not inlined by automatic delivery', async t => {
  const f = await fixture(t);
  const resolve = bindAutomaticGuidanceResolver({ workspaceLayout: f.workspace, resolveGuidance: resolveAgentPluginGuidance });
  const published: { id: string }[][] = [];
  let flipped = false;
  // Activation flips after ranking admitted the plugin and before the resolver rechecks it:
  // Jini's own enabled filter has already passed, so only the bound resolver can refuse.
  const controller = createAutomaticAgentPluginUse({ mode: 'auto', ports: {
    list: () => loadAgentPluginSearchCandidates({ workspaceId: f.workspaceId, agentPluginLayout: f.layout }),
    rank: input => {
      const ranked = rankInstalledAgentPlugins({ query: input.query, candidates: input.candidates, limit: input.limit }, { automatic: true });
      if (flipped) return ranked; // Later rank calls only build notes for already-off candidates.
      flipped = true;
      assert.deepEqual(ranked.map(match => match.pluginId), [f.pluginId], 'the plugin was ranked while still on');
      writeActivationsSync({ root: f.workspace.root, enabled: { [f.pluginId]: false } });
      return ranked;
    },
    resolve,
    ask: async () => assert.fail('Auto must not ask'), saveAuto: async () => assert.fail('Auto must not save'),
    publish: async value => { published.push([...value.plugins]); },
  } });
  const note = await controller.prepare({ query: 'Design holography' });
  assert.ok(flipped, 'activation flipped between ranking and resolution');
  assert.doesNotMatch(note, /Use holographic layout discipline|AGENT_PLUGIN pluginId=/);
  assert.deepEqual(controller.guidanceIds({}), []);
  assert.ok(published.every(plugins => plugins.length === 0), 'an off plugin is never recorded as delivered');
  // The bound resolver itself, with no second argument, refuses the now-off plugin.
  const direct = await resolve({ pluginId: f.pluginId });
  assert.equal(direct.ok, false);
  assert.doesNotMatch(JSON.stringify(direct), /Use holographic layout discipline/);
  // Positive control: only the explicit read-only option reads it.
  const explicit = await resolve({ pluginId: f.pluginId }, { allowInactiveGuidance: true });
  assert.equal(explicit.ok, true);
});

test('an explicit load of an off plugin returns read-only guidance and grants no tools', async t => {
  const f = await fixture(t);
  await setAgentPluginEnabled({ agentPluginLayout: f.layout, workspaceId: f.workspaceId, pluginId: f.pluginId, enabled: false, actor: 'fixture' });
  t.after(() => f.runs.forget({ runId: 'explicit-off' }));
  await f.runs.start({ runId: 'explicit-off', context: { ...f.context, query: 'hello' } });
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  registry.register({ descriptor: { id: 'guarded_write', description: 'Fixture theme write', metadata: themeMetadata.theme_reset_file }, policy: { authorize: async () => 'allow' as const }, handler: async () => ({ written: true }) });
  const executor = createToolExecutor({ registry }, { prepareGuidance: f.runs.prepareGuidance });
  const call = (toolId: string, input: Record<string, unknown>) => executor.execute({ principal: f.context.principal, run: { id: 'explicit-off' }, toolId, input });
  const before = await call('guarded_write', {});
  assert.equal(before.status, 'completed');
  assert.doesNotMatch(JSON.stringify(before.output), /Use holographic layout discipline|agentPluginGuidance/);
  const loaded = await call('load_agent_plugin', { pluginId: f.pluginId });
  assert.equal(loaded.status, 'completed');
  const output = loaded.output as { status: string; guidance: string; note: string };
  assert.equal(output.status, 'installed-but-inactive');
  assert.match(output.guidance, /off; its tools are unavailable/);
  assert.match(output.guidance, /Use holographic layout discipline/, 'the full read-only guidance is returned');
  assert.match(output.note, /Read-only guidance/);
  assert.deepEqual(f.runs.guidanceIds({ runId: 'explicit-off' }), [], 'a read-only read is not delivery');
  assert.ok(f.published.every(event => event.plugins.length === 0), 'an off read never appears as loaded');
  const after = await call('guarded_write', {});
  const outcome = ({ status, output }: typeof before) => ({ status, output });
  assert.deepEqual(outcome(after), outcome(before), 'the guarded write is refused guidance exactly as before the read');
  assert.ok(f.published.every(event => event.plugins.length === 0));
});

test('kUInetic match delivers ui-ux-design as its companion in full and lists the rest as catalog lines', async t => {
  const f = await fixture(t, { count: 2, linked: ['kuinetic', 'ui-ux-design'] });
  t.after(() => f.runs.forget({ runId: 'companion' }));
  const note = await f.runs.start({ runId: 'companion', context: { ...f.context, query: 'Add a kUInetic scroll reveal' } });
  const primary = note.indexOf('AGENT_PLUGIN pluginId="kuinetic"');
  const companion = note.indexOf('AGENT_PLUGIN pluginId="ui-ux-design"');
  assert.ok(primary >= 0, 'the kUInetic match is delivered in full');
  assert.ok(companion > primary, 'its declared companion follows it in full');
  assert.match(note.slice(primary, companion), /# kUInetic Reference/);
  assert.match(note.slice(companion), /# Skill: UI\/UX Design/);
  assert.doesNotMatch(note, /Use holographic layout discipline/, 'unmatched plugins are not inlined');
  const catalog = note.slice(note.indexOf('Enabled agent plugins'));
  assert.deepEqual([...catalog.matchAll(/^- .+ \(([^)]+)\):/gm)].map(match => match[1]), ['synthetic-00', 'synthetic-01']);
  assert.deepEqual(f.published.at(-1)?.plugins.map(plugin => plugin.id), ['kuinetic', 'ui-ux-design']);
});

test('a missing companion is skipped, never an error', async t => {
  const f = await fixture(t, { count: 2, linked: ['kuinetic'] });
  t.after(() => f.runs.forget({ runId: 'no-companion' }));
  const note = await f.runs.start({ runId: 'no-companion', context: { ...f.context, query: 'Add a kUInetic scroll reveal' } });
  assert.match(note, /AGENT_PLUGIN pluginId="kuinetic"/);
  assert.match(note, /# kUInetic Reference/);
  assert.doesNotMatch(note, /ui-ux-design"|# Skill: UI\/UX Design/);
  assert.deepEqual(f.published.at(-1)?.plugins.map(plugin => plugin.id), ['kuinetic']);
  assert.deepEqual(f.runs.guidanceIds({ runId: 'no-companion' }), ['kuinetic']);
});

test('the first theme write loads installed tovu-theme after a note-only preflight', async t => {
  const f = await fixture(t, { pluginId: 'tovu-theme' });
  assert.doesNotMatch(await f.runs.start({ runId: 'theme', context: { ...f.context, query: 'hello' } }), /Use holographic layout discipline/);
  assert.equal(f.published.length, 0);
  const gate = { principal: f.context.principal, run: { id: 'theme' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal };
  assert.match(await f.runs.prepareGuidance(gate), /AGENT_PLUGIN pluginId="tovu-theme"/);
  assert.deepEqual(f.published.at(-1)?.plugins.map(plugin => plugin.id), ['tovu-theme']);
  assert.equal(await f.runs.prepareGuidance(gate), '');
  f.runs.forget({ runId: 'theme' });
});

test('the loader refuses another principal and exclusions, and reads revoked plugins only as off guidance', async t => {
  const f = await fixture(t);
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const executor = createToolExecutor({ registry });
  await f.runs.start({ runId: 'owner', context: { ...f.context, query: 'hello' } });
  const stolen = await executor.execute({ principal: { id: 'bob' }, run: { id: 'owner' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(stolen.status, 'failed');
  assert.equal(f.published.length, 0);
  await f.runs.start({ runId: 'excluded', context: { ...f.context, state: { decision: null, excluded: [f.pluginId] } } });
  const excluded = await executor.execute({ principal: f.context.principal, run: { id: 'excluded' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(excluded.status, 'completed');
  assert.equal((excluded.output as { status: string }).status, 'excluded');
  assert.doesNotMatch((excluded.output as { note: string }).note, /plugins_set_enabled|enabled:true/);
  assert.doesNotMatch(JSON.stringify(excluded.output), /Use holographic layout discipline/);
  assert.equal(f.published.length, 0);
  await writeFile(path.join(f.workspace.root, 'activations.json'), JSON.stringify({ schemaVersion: 1, plugins: { [f.pluginId]: { enabled: false, origin: 'operator-installed', updatedAt: '2026-10-18T00:00:00.000Z', updatedBy: 'fixture' } } }));
  const revoked = await executor.execute({ principal: f.context.principal, run: { id: 'owner' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(revoked.status, 'completed');
  const offGuidance = revoked.output as { status: string; guidance: string; note: string };
  assert.equal(offGuidance.status, 'installed-but-inactive');
  assert.match(offGuidance.guidance, /Use holographic layout discipline/);
  assert.match(offGuidance.note, /tools remain unavailable/);
  assert.equal(f.published.length, 0);
  for (const runId of ['owner', 'excluded']) f.runs.forget({ runId });
});

// Discover identities exclusively from the model-facing search response before attempting loads.
test('50 relevant ids are discoverable by paging the existing search tool and all load through the executor', async t => {
  const f = await fixture(t, { count: 50 });
  const note = await f.runs.start({ runId: 'paged', context: { ...f.context, pinned: ['pinned'] } });
  // Since Jini 0.7.43 (6a8c5f1646, recorded for the bundled relevance pins in c2f83ddeb2) the run
  // note no longer caps itself with a "+N more" search pointer: it lists every enabled plugin it did
  // not load, once each, with its own loader call. Search paging below still reaches every one.
  const listed = [...note.matchAll(/^- .+ \(([^()\s]+)\): .*\n {2}Use for: .*\n {2}Load: load_agent_plugin\(\{"pluginId":"\1","file":"SKILL\.md"\}\)$/gm)].map(match => match[1]);
  assert.equal(listed.length, 50);
  assert.equal(new Set(listed).size, 50, 'each enabled plugin is listed once');
  assert.equal(f.published.length, 0);
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  for (const registration of buildAgentPluginSearchRegistrations({ workspaceId: f.workspaceId, agentPluginLayout: f.layout, authorize: async () => ({ allowed: true, reason: 'test' }) })) registry.register(registration);
  const executor = createToolExecutor({ registry });
  const discovered = new Set<string>();
  let offset: number | null = 0;
  let pages = 0;
  do {
    assert.ok(++pages <= 50, 'pagination must advance');
    const result: Awaited<ReturnType<typeof executor.execute>> = await executor.execute({ principal: f.context.principal, run: { id: 'paged' }, toolId: 'search_agent_plugin_local', input: { query: 'holography', offset, limit: 25 } });
    assert.equal(result.status, 'completed');
    const page = result.output as { matches: { pluginId: string }[]; nextOffset: number | null; totalMatches: number };
    assert.equal(page.totalMatches, 50);
    for (const { pluginId } of page.matches) {
      assert.equal(discovered.has(pluginId), false, 'no duplicate ids across pages');
      discovered.add(pluginId);
      const loaded = await executor.execute({ principal: f.context.principal, run: { id: 'paged' }, toolId: 'load_agent_plugin', input: { pluginId } });
      assert.equal(loaded.status, 'completed');
      assert.match(JSON.stringify(loaded.output), /Use holographic layout discipline/);
    }
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(pages, 2);
  assert.equal(discovered.size, 50);
  assert.equal(f.published.at(-1)?.plugins.length, 50);
  for (const invalidOffset of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = await executor.execute({ principal: f.context.principal, run: { id: 'paged' }, toolId: 'search_agent_plugin_local', input: { query: 'holography', offset: invalidOffset } });
    assert.equal(invalid.status, 'failed');
  }
  const exhausted = await executor.execute({ principal: f.context.principal, run: { id: 'paged' }, toolId: 'search_agent_plugin_local', input: { query: 'holography', offset: 50 } });
  assert.equal(exhausted.status, 'completed');
  assert.deepEqual((exhausted.output as { matches: unknown[] }).matches, []);
  assert.equal((exhausted.output as { nextOffset: number | null }).nextOffset, null);
  f.runs.forget({ runId: 'paged' });
});

for (const denied of ['ask', 'off', 'untrusted', 'unavailable'] as const) {
  test(`explicit loader and guarded write refuse ${denied} through the real executor`, async t => {
    const f = await fixture(t, { trusted: denied !== 'untrusted' });
    if (denied === 'unavailable') await unlink(path.join(f.workspace.pluginPackagesDir({ pluginId: f.pluginId }), 'a'.repeat(64), 'skills', f.pluginId, 'SKILL.md'));
    if (denied === 'ask' || denied === 'off') {
      await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
      const { createSettingsPrincipalLookup } = await import('../../features/settings/index.js');
      await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'fixture' }) },
        input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: denied } });
    }
    const context = { ...f.context, state: { decision: { selected: [], asked: true }, excluded: [] } };
    const note = await f.runs.start({ runId: denied, context });
    if (denied === 'ask' || denied === 'off') assert.equal(note, '');
    const registry = createToolRegistry({});
    registry.register(f.runs.loadRegistration);
    registry.register({ descriptor: { id: 'guarded_write', description: 'Fixture theme write', metadata: themeMetadata.theme_reset_file }, policy: { authorize: async () => 'allow' as const }, handler: async () => ({ written: true }) });
    const executor = createToolExecutor({ registry }, { prepareGuidance: f.runs.prepareGuidance });
    const result = await executor.execute({ principal: context.principal, run: { id: denied }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
    if (denied === 'unavailable') {
      assert.equal(result.status, 'failed');
      assert.equal(result.errorKind, 'validation');
      assert.match(result.error ?? '', /guidance could not be resolved/);
      assert.equal(result.output, undefined, 'an unavailable load returns no success payload');
    } else {
      assert.equal(result.status, 'completed');
      assert.equal((result.output as { guidance: string }).guidance, '');
      assert.equal((result.output as { status: string }).status, denied === 'ask' ? 'excluded' : denied);
    }
    const explanation = result.error ?? (result.output as { note: string }).note;
    assert.doesNotMatch(explanation, /plugins_set_enabled|enabled:true|agent_plugin_synthetic_author/);
    const write = await executor.execute({ principal: context.principal, run: { id: denied }, toolId: 'guarded_write', input: {} });
    assert.equal(write.status, 'completed');
    assert.doesNotMatch(JSON.stringify(write.output), /Use holographic layout discipline|agentPluginGuidance/);
    assert.ok(f.published.every(event => event.plugins.length === 0), 'denied guidance never appears as loaded');
    if (denied === 'untrusted') {
      const resolved = await resolveAgentPluginRefs({ pluginRefIds: [f.pluginId], workspaceLayout: f.workspace }, { deliveryMode: 'inject' });
      assert.equal(resolved.ok, false, 'the shared lifecycle resolver must refuse active-but-untrusted guidance');
      if (!resolved.ok) assert.match(resolved.reason, /only plugins shipped with/);
    }
    f.runs.forget({ runId: denied });
  });
}

test('a turn whose signal is already aborted registers no controller and returns no note', async t => {
  const f = await fixture(t);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await f.runs.start({ runId: 'gone', context: { ...f.context, signal: aborted.signal } }), '');
  assert.equal(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'gone' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), '');
});

test('a tool without guidance capabilities loads no plugin guidance', async t => {
  const f = await fixture(t);
  await f.runs.start({ runId: 'plain', context: { ...f.context, query: 'hello' } });
  assert.equal(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'plain' }, tool: { id: 'plain_tool' }, signal: f.context.signal }), '');
  assert.equal(f.published.length, 0);
  f.runs.forget({ runId: 'plain' });
});

test('a failing guidance preparation is logged without detail and yields no guidance', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const f = await fixture(t);
  await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
  await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: 'ask' } });
  // The consent card cannot be shown, so asking fails inside the controller's preparation.
  const context = { ...f.context, emitSurface: async () => { throw new Error('surface closed: secret detail'); } };
  await assert.rejects(f.runs.start({ runId: 'broken', context }), { message: 'surface closed: secret detail' });
  assert.equal(await f.runs.prepareGuidance({ principal: f.context.principal, run: { id: 'broken' }, tool: { id: 'theme_reset_file', metadata: themeMetadata.theme_reset_file }, signal: f.context.signal }), '');
  assert.deepEqual(warn.mock.calls.map(call => call.arguments).filter(args => args[0] === '[agent-plugins] automatic tool guidance unavailable'), [['[agent-plugins] automatic tool guidance unavailable', 'Could not prepare plugin guidance. The tool call can proceed.']]);
  f.runs.forget({ runId: 'broken' });
});

test('load_agent_plugin refuses unknown input keys', async t => {
  const f = await fixture(t);
  await f.runs.start({ runId: 'strict', context: f.context });
  await assert.rejects(f.runs.loadRegistration.handler({ executionId: 'x', principal: f.context.principal, run: { id: 'strict' }, input: { pluginId: f.pluginId, extra: true }, signal: f.context.signal }),
    { name: 'ToolInputError', message: 'Only pluginId, skill and file are accepted' });
  f.runs.forget({ runId: 'strict' });
});

test('a disposed Ask turn publishes nothing after its pending question is aborted', async t => {
  const f = await fixture(t, { count: 2 });
  await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
  await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: 'ask' } });
  let opened!: () => void;
  const opening = new Promise<void>(resolve => { opened = resolve; });
  const started = f.runs.start({ runId: 'asked', context: { ...f.context, emitSurface: async () => { opened(); } } });
  await opening;
  f.runs.forget({ runId: 'asked' });
  await started.catch(() => '');
  assert.deepEqual(f.published, []);
});


test('load_agent_plugin reads a supporting file after load without any per-plugin registration', async t => {
  const f = await fixture(t);
  const skillRoot = path.join(f.workspace.pluginPackagesDir({ pluginId: f.pluginId }), 'a'.repeat(64), 'skills', f.pluginId);
  await mkdir(path.join(skillRoot, 'references'), { recursive: true });
  await writeFile(path.join(skillRoot, 'references', 'permissions.md'), 'Read-only permission reference.');
  await f.runs.start({ runId: 'supporting', context: f.context });
  t.after(() => f.runs.forget({ runId: 'supporting' }));
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const executor = createToolExecutor({ registry });
  const call = { principal: f.context.principal, run: { id: 'supporting' }, toolId: 'load_agent_plugin' };
  const first = await executor.execute({ ...call, input: { pluginId: f.pluginId } });
  assert.equal(first.status, 'completed');
  assert.equal((first.output as { status: string }).status, 'loaded');
  const reference = await executor.execute({ ...call, input: { pluginId: f.pluginId, skill: f.pluginId, file: 'references/permissions.md' } });
  assert.equal(reference.status, 'completed');
  const result = reference.output as { status: string; guidance: string };
  assert.equal(result.status, 'loaded');
  assert.match(result.guidance, /Read-only permission reference/);
  assert.doesNotMatch(result.guidance, /agent_plugin_synthetic_author/);
  assert.equal(f.published.length, 1);
});

for (const action of ['use', 'auto'] as const) test(`pending plugin ${action} cannot override a newer personal Off preference`, async t => {
  const f = await fixture(t);
  await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
  const writeMode = (value: 'ask' | 'off') => set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen,
    principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value } });
  await writeMode('ask');
  let cards = 0;
  const notices: unknown[] = [];
  await assert.rejects(f.runs.start({ runId: 'stale-personal-choice', context: { ...f.context, emitSurface: async emission => {
    if (emission.channel === 'text_delta') notices.push(emission.payload.delta);
    if (emission.channel !== 'mcp-ui') return;
    cards++;
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    await writeMode('off');
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId: 'alice', params: { __choiceAction: action, selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, true);
  } } }), /changed/);
  const mode = await getEffective({ deps: { repo: f.settingsRepo }, namespace: 'core.interface', key: 'chatAgentPlugins', scopeContext: { workspaceId: f.workspaceId, principalId: 'alice' } });
  assert.equal(mode?.value, 'off');
  assert.equal(cards, 1);
  assert.deepEqual(notices, ['\n\nYour Agent Plugins preference changed while this card was open. Nothing was changed by this answer. Start a new request using your current preference.\n\n']);
  assert.equal(f.published.length, 0);
  f.runs.forget({ runId: 'stale-personal-choice' });
});

test('automatic plugin access rechecks the real active person after the answer', async t => {
  const f = await fixture(t);
  const person = { id: 'alice', workspaceId: f.workspaceId, kind: 'user' as const, displayName: 'Alice', status: 'active' as const, createdAt: f.clock.nowIso() };
  await f.principalRepo.save(person);
  await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen,
    principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: 'ask' } });
  let cards = 0;
  await assert.rejects(f.runs.start({ runId: 'revoked-person', context: { ...f.context, emitSurface: async emission => {
    if (emission.channel !== 'mcp-ui') return;
    cards++;
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    await f.principalRepo.save({ ...person, status: 'disabled' });
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId: 'alice', params: { __choiceAction: 'auto', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, true);
  } } }), /active, signed-in person/);
  const mode = await getEffective({ deps: { repo: f.settingsRepo }, namespace: 'core.interface', key: 'chatAgentPlugins', scopeContext: { workspaceId: f.workspaceId, principalId: 'alice' } });
  assert.equal(mode?.value, 'ask');
  assert.equal(cards, 1);
  assert.equal(f.published.length, 0);
  f.runs.forget({ runId: 'revoked-person' });
});

test('a real Auto CAS failure after the post-card read retains no consent on the same controller', async t => {
  const f = await fixture(t);
  await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
  const writeMode = (value: 'ask' | 'off') => set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen,
    principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value } });
  await writeMode('ask');
  const saveAuto = f.preferences.saveAuto;
  f.preferences.saveAuto = async input => { await writeMode('off'); await saveAuto(input); };
  let cards = 0;
  const context = { ...f.context, emitSurface: async (emission: Parameters<AutomaticPluginRun['emitSurface']>[0]) => {
    if (emission.channel !== 'mcp-ui') return;
    cards++;
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId: 'alice', params: { __choiceAction: 'auto', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, true);
  } };
  await assert.rejects(f.runs.start({ runId: 'cas-retry', context }), /revision changed/);
  await assert.rejects(f.runs.start({ runId: 'cas-retry', context }), /preference changed/);
  assert.equal(await f.preferences.mode({ workspaceId: f.workspaceId, principalId: 'alice' }), 'off');
  assert.equal(cards, 1, 'Off does not reopen a card');
  assert.equal(f.published.length, 0, 'rejected access is never published as used');
  f.runs.forget({ runId: 'cas-retry' });
});


for (const delivery of ['pinned', 'explicit'] as const) test(`fresh child reads complete guidance after parent ${delivery} delivery`, async t => {
  const f = await fixture(t);
  const guidance = 'BEGIN_CHILD_SENTINEL\n' + 'x'.repeat(61309 - Buffer.byteLength('BEGIN_CHILD_SENTINEL\n\nEND_CHILD_SENTINEL')) + '\nEND_CHILD_SENTINEL';
  await writeFile(path.join(f.workspace.pluginPackagesDir({ pluginId: f.pluginId }), 'a'.repeat(64), 'skills', f.pluginId, 'SKILL.md'), guidance);
  await f.runs.start({ runId: 'parent-child', context: { ...f.context, query: '', pinned: delivery === 'pinned' ? [f.pluginId] : [] } });
  const registry = createToolRegistry({});
  registry.register(f.runs.loadRegistration);
  const request = { principal: f.context.principal, run: { id: 'parent-child' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } };
  const parent = delivery === 'pinned'
    ? await resolveAgentPluginGuidance({ pluginRefIds: [f.pluginId], workspaceLayout: f.workspace }, { deliveryMode: 'inject' })
    : await createToolExecutor({ registry }).execute(request);
  const expected = await resolveAgentPluginGuidance({ pluginRefIds: [f.pluginId], workspaceLayout: f.workspace }, { deliveryMode: 'inject' });
  assert.ok(expected.ok);
  assert.ok(expected.promptPrefix.includes(guidance));
  assert.ok(delivery === 'pinned' ? 'ok' in parent && parent.ok : 'status' in parent && parent.status === 'completed');
  // A fresh executor represents the child; the bridge retains exactly the same principal/run.
  const child = await createToolExecutor({ registry }).execute(request);
  assert.equal(child.status, 'completed');
  assert.deepEqual(child.output, { pluginId: f.pluginId, status: 'loaded', guidance: expected.promptPrefix });
  f.runs.forget({ runId: 'parent-child' });
});

test('replacement preflight retains the exact prepared bytes without another resolution', async t => {
  const f = await fixture(t);
  const first = await f.runs.start({ runId: 'first', messageId: 'retained-answer', context: f.context });
  assert.match(first, /Use holographic layout discipline/);
  await unlink(path.join(f.workspace.pluginPackagesDir({ pluginId: f.pluginId }), 'a'.repeat(64), 'skills', f.pluginId, 'SKILL.md'));
  const next = await f.runs.start({ runId: 'replacement', messageId: 'retained-answer', context: { ...f.context, query: 'different query', emitSurface: async () => assert.fail('replacement must not ask again') } });
  assert.equal(next, first);
  assert.equal(f.published.length, 1);
  for (const runId of ['first', 'replacement']) f.runs.forget({ runId });
});

test('a rejected preflight promise is cleared so the same turn can retry', async t => {
  const f = await fixture(t);
  await f.principalRepo.save({ id: 'alice', workspaceId: f.workspaceId, kind: 'user', displayName: 'Alice', status: 'active', createdAt: f.clock.nowIso() });
  await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen, principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) }, input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId: 'alice', callerPrincipalId: 'alice', authWorkspaceId: f.workspaceId, value: 'ask' } });
  await assert.rejects(f.runs.start({ runId: 'reject', messageId: 'retry-answer', context: { ...f.context, emitSurface: async () => { throw new Error('closed fixture surface'); } } }), /closed fixture surface/);
  const context = { ...f.context, emitSurface: async (emission: Parameters<AutomaticPluginRun['emitSurface']>[0]) => {
    if (emission.channel !== 'mcp-ui') return;
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    f.surfaceExchanges.deliver({ exchangeId, principalId: 'alice', params: { __choiceAction: 'use', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID });
  } };
  assert.match(await f.runs.start({ runId: 'retry', messageId: 'retry-answer', context }), /Use holographic layout discipline/);
  for (const runId of ['reject', 'retry']) f.runs.forget({ runId });
});



// Aider stands in for the argv-bound adapters: it is the one the site assistant still runs, since it has no
// MCP client to load personal servers with.
for (const { agentId, pinned } of [{ agentId: 'aider', pinned: false }, { agentId: 'claude', pinned: false }, { agentId: 'aider', pinned: true }]) test(`accepted adapter prompt budget preserves preflight delivery (${agentId}, pinned=${pinned})`, async t => {
  const f = await fixture(t);
  const body = `ARGV_BEGIN\n${'x'.repeat(15_920)}\nARGV_END`;
  await writeFile(path.join(f.workspace.pluginPackagesDir({ pluginId: f.pluginId }), 'a'.repeat(64), 'skills', f.pluginId, 'SKILL.md'), body);
  const full = await resolveAgentPluginGuidance({ pluginRefIds: [f.pluginId], workspaceLayout: f.workspace }, { deliveryMode: 'inject' });
  assert.ok(full.ok);
  assert.ok(Buffer.byteLength(full.promptPrefix) >= 16_300 && Buffer.byteLength(full.promptPrefix) <= 16_384, `fixture bytes: ${Buffer.byteLength(full.promptPrefix)}`);
  const context = { principalId: 'alice', conversationId: 'chat', prompt: `Design holography\n${'Tovu overlay and user request\n'.repeat(500)}`, pluginRefIds: pinned ? [f.pluginId] : [] };
  const host = await pluginPreflightFixture({ t, context, agentId,
    plugins: { controller: f.runs, pinnedPrefix: async () => pinned ? full.promptPrefix : '', emit: async () => {}, refusalPrefix: () => '' } });
  await host.start({ runId: 'daemon-test-run', principalId: 'alice' });
  const result = await host.preflight({ runId: 'daemon-test-run' });
  if (agentId === 'aider' && !pinned) {
    assert.equal(getAgentDef({ id: agentId })?.maxPromptArgBytes, 30_000);
    assert.match(result.prefix ?? '', /load_agent_plugin/);
    assert.doesNotMatch(result.prefix ?? '', /ARGV_BEGIN|ARGV_END/);
    assert.deepEqual(result.pluginIds, []);
    const input = await captureDaemonRun(context, { request: { agentId },
      bindings: { siteTools: host,
        env: {}, readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true }),
        routeDeps: { workspaceId: f.workspaceId, ownerPrincipalId: Promise.resolve('alice'), agentSessions: { getSessionId: async () => null, setSessionId: async () => {} } },
        liveRunTracker: { register() {}, hasConcurrentLiveRun: () => false },
        waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 20_000,
      } });
    assert.equal(input.agentId, agentId);
    assert.doesNotMatch(input.prompt, /ARGV_BEGIN|ARGV_END/);
    assert.ok(Buffer.byteLength(input.prompt) < 30_000);
    assert.ok(Buffer.byteLength(`${input.prompt}\n${full.promptPrefix}`) > 30_000);
  } else {
    assert.equal(result.prefix, full.promptPrefix);
    assert.deepEqual(result.pluginIds, [f.pluginId]);
  }
  f.runs.forget({ runId: 'daemon-test-run' });
});

for (const kind of ['automatic', 'pinned', 'pinned-off']) test(`preflight carries only delivered plugin ids through real RPC (${kind})`, async t => {
  const f = await fixture(t);
  const pinned = kind !== 'automatic';
  if (kind === 'pinned-off') t.mock.method(f.preferences, 'mode', async () => 'off' as const);
  const host = await pluginPreflightFixture({ t, context: { principalId: 'alice', conversationId: 'chat', prompt: 'Design holography', pluginRefIds: pinned ? [f.pluginId] : [] },
    plugins: { controller: f.runs, pinnedPrefix: async ({ pluginRefIds }) => {
      const result = await resolveAgentPluginGuidance({ pluginRefIds, workspaceLayout: f.workspace }, { deliveryMode: 'inject' });
      assert.ok(result.ok); return result.promptPrefix;
    }, emit: async () => {}, refusalPrefix: () => '' }, tools: [f.runs.loadRegistration] });
  await host.start({ runId: 'daemon-test-run', principalId: 'alice' });
  const result = await host.preflight({ runId: 'daemon-test-run' });
  assert.deepEqual(result.pluginIds, [f.pluginId]);
  assert.match(result.prefix ?? '', /Use holographic layout discipline/);
  assert.deepEqual(await host.preflight({ runId: 'daemon-test-run' }), result);
  const load = await host.remote.execute({ principal: f.context.principal, run: { id: 'daemon-test-run' }, toolId: 'load_agent_plugin', input: { pluginId: f.pluginId } });
  assert.equal(load.status, 'completed');
  assert.equal((load.output as { status: string }).status, 'loaded');
  assert.match((load.output as { guidance: string }).guidance, /Use holographic layout discipline/);
  f.runs.forget({ runId: 'daemon-test-run' });
});


test('later chat turns retain delivered IDs without repeating primary text', async t => {
  const f = await fixture(t);
  const first = await f.runs.start({ runId: 'first-delivery', context: f.context });
  assert.match(first, /Use holographic layout discipline/);
  const state = JSON.parse(JSON.stringify(f.published.at(-1)?.state));
  f.runs.forget({ runId: 'first-delivery' });
  const next = await f.runs.start({ runId: 'later-turn', context: { ...f.context, state } });
  assert.doesNotMatch(next, /Use holographic layout discipline/);
  assert.match(next, /load_agent_plugin/);
  assert.deepEqual(f.runs.guidanceIds({ runId: 'later-turn' }), [f.pluginId]);
  f.runs.forget({ runId: 'later-turn' });
});

for (const agentId of ['aider', 'claude']) test(`selected adapter chooses plugin preparation and only the spawned variant is committed (${agentId})`, async t => {
  const f = await fixture(t);
  const context = { principalId: 'alice', conversationId: 'chat', prompt: 'Design holography' };
  const host = await pluginPreflightFixture({ t, context, agentId,
    plugins: { controller: f.runs, pinnedPrefix: async () => '', emit: async () => {}, refusalPrefix: () => '' } });
  const input = await captureDaemonRun(context, { request: { agentId },
    bindings: { siteTools: host,
      env: {}, readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true }),
      routeDeps: { workspaceId: f.workspaceId, ownerPrincipalId: Promise.resolve('alice'), agentSessions: { getSessionId: async () => null, setSessionId: async () => {} } },
      liveRunTracker: { register() {}, hasConcurrentLiveRun: () => false },
      waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 20_000,
    } });
  if (agentId === 'claude') {
    assert.equal(input.argvPromptVariants, undefined, 'the selected non-argv adapter still uses one-shot preflight');
    assert.match(input.prompt, /Use holographic layout discipline/);
    f.runs.forget({ runId: 'daemon-test-run' });
    return;
  }
  const variants = input.argvPromptVariants;
  assert.ok(variants);
  assert.deepEqual(variants.candidates.map(({ id }) => id), ['full', 'catalog', 'pointer', 'base']);
  const [full, catalog, pointer, base] = variants.candidates.map(({ prompt }) => prompt);
  assert.equal(base, input.prompt, 'the executor prompt stays the unmodified base');
  for (const prompt of [full, catalog, pointer]) assert.ok(prompt?.endsWith(input.prompt), 'optional text never trims the base');
  assert.match(full ?? '', /Use holographic layout discipline/);
  assert.doesNotMatch(catalog ?? '', /Use holographic layout discipline/);
  assert.match(pointer ?? '', /search_agent_plugin_local starting at offset: 0[^]*nextOffset[^]*load_agent_plugin/);
  assert.doesNotMatch(input.prompt, /Use holographic layout discipline/);
  assert.ok(!input.subagentStartContext?.ids.includes(f.pluginId), 'offered ids are not carried to subagents');
  await variants.onSelected({ runId: 'daemon-test-run', id: 'catalog' });
  assert.ok(!f.runs.guidanceIds({ runId: 'daemon-test-run' }).includes(f.pluginId), 'a deferred id is absent from guidanceIds');
  f.runs.forget({ runId: 'daemon-test-run' });
});

for (const delivery of ['full', 'catalog'] as const) test(`per-chat consent is published when the ${delivery} offer is committed`, async t => {
  const f = await fixture(t);
  const principalId = f.context.principal.id;
  await f.principalRepo.save({ id: principalId, workspaceId: f.workspaceId, kind: 'user', displayName: 'Reviewer', status: 'active', createdAt: f.clock.nowIso() });
  await set({ deps: { repo: f.settingsRepo, clock: f.clock, ids: f.idGen,
    principals: createSettingsPrincipalLookup({ repo: f.principalRepo }), authorize: async () => ({ allowed: true, reason: 'test' }) },
    input: { namespace: 'core.interface', key: 'chatAgentPlugins', scope: 'user', workspaceId: f.workspaceId, principalId, callerPrincipalId: principalId, authWorkspaceId: f.workspaceId, value: 'ask' } });
  let cards = 0;
  const context: AutomaticPluginRun = { ...f.context, emitSurface: async emission => {
    if (emission.channel !== 'mcp-ui') return;
    cards++;
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
    assert.ok(exchangeId);
    assert.equal(f.surfaceExchanges.deliver({ exchangeId, principalId, params: { __choiceAction: 'use', selections: [f.pluginId] } }, { toolId: ASK_CHOICE_TOOL_ID }).ok, true);
  } };
  const offer = async ({ runId }: { runId: string }) => {
    const scope = { runId, attempt: 0, principalId };
    t.after(() => f.runs.forget({ runId }));
    const draft = await f.runs.offer({ runId, scope, context, offerId: runId, isAttemptLive: async () => true });
    assert.deepEqual(draft.fullSections.map(section => section.pluginId), [f.pluginId]);
    assert.deepEqual(f.runs.guidanceIds({ runId }), []);
    assert.deepEqual(f.published, []);
    return { scope, offerId: draft.offerId };
  };

  const abandoned = await offer({ runId: 'abandoned' });
  f.runs.forget({ runId: abandoned.scope.runId });
  assert.equal(f.published.length, 0, 'abandoning the offer leaves the next turn with no saved consent');

  const current = await offer({ runId: 'committed' });
  assert.equal(cards, 2, 'a new turn asks again after an abandoned choice');
  const deliveredIds = delivery === 'full' ? [f.pluginId] : [];
  assert.deepEqual(await f.runs.commit({ ...current, deliveredIds }), { guidanceIds: deliveredIds });
  assert.equal(f.published.length, 1);
  assert.deepEqual(f.published[0]?.state.decision?.selected, [f.pluginId]);
  assert.deepEqual(f.published[0]?.state.decision?.delivered ?? [], deliveredIds);
});

test('access approval denies a missing person or an active agent but accepts the active human in this workspace', async () => {
  const records = new InMemoryPrincipalRepo({});
  const principalRepo = Object.assign(records, createSettingsPrincipalLookup({ repo: records }));
  const workspaceId = 'approval-workspace';
  const assertApprover = createAccessApprover({ principalRepo, workspaceId });
  const person = { id: 'reviewer', displayName: 'Reviewer', status: 'active', createdAt: '2026-11-22T00:00:00.000Z' } as const;
  const request = { toolId: 'agent_plugin_connect', principalId: person.id };
  const denied = { name: 'ToolInputError', message: 'agent_plugin_connect: an active, signed-in person must approve this access change. Nothing was changed.' };
  await assert.rejects(assertApprover(request), denied);
  await records.save({ ...person, workspaceId, kind: 'agent' });
  await assert.rejects(assertApprover(request), denied);
  await records.save({ ...person, workspaceId, kind: 'user' });
  assert.equal(await assertApprover(request), undefined);
});

test('automatic delivery never ranks how-tovu-works: the host already put it in the system prompt', async t => {
  const { runs, context, published } = await fixture(t, { pluginId: 'how-tovu-works' });
  const note = await runs.start({ runId: 'playbook', context });
  assert.doesNotMatch(note, /AGENT_PLUGIN pluginId="how-tovu-works"/);
  assert.doesNotMatch(note, /Use holographic layout discipline/);
  assert.equal(published.some(value => value.plugins?.some(plugin => plugin.id === 'how-tovu-works')), false);
  runs.forget({ runId: 'playbook' });
});
