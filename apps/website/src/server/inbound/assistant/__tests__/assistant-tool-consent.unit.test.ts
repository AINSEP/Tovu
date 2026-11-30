import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAssistantToolConsentSpec, requestAssistantToolAlternative } from '../assistant-tool-consent.js';

const scope = { personId: 'owner', siteId: 'site-one' };
const snapshot = { permissions: { enabled: true, capabilities: { userMcp: false } }, revisionSeq: 3, allowed: true };

test('personal MCP consent discloses the project list, inherited run key and external settings write', () => {
  const card = buildAssistantToolConsentSpec({ def: { id: 'antigravity', name: 'Antigravity', externalMcpInjection: 'env-passthrough' }, keys: ['userMcp'], snapshot, scope, stale: false });
  assert.equal(card.toolId, 'settings_set_value');
  assert.deepEqual(card.access, { resources: [{ id: 'antigravity:userMcp', label: 'Personal MCP servers', scope,
    revision: '3', previous: false, proposed: true }] });
  assert.equal(card.confirmLabel, 'Allow for Antigravity');
  assert.match(card.warning!, /this project/);
  assert.match(card.warning!, /doesn't approve or log/);
  assert.match(card.warning!, /run key/);
  assert.match(card.warning!, /outside Tovu/);
  assert.match(card.warning!, /backed up first/);
  assert.match(card.warning!, /other chats on this site/);
  assert.equal(card.details[0]?.label, 'Tools provided here');
  assert.deepEqual(card.alternatives, undefined);
});

test('stale cards say so and only the supplied qualified alternatives are offered', () => {
  const card = buildAssistantToolConsentSpec({ def: { id: 'claude', name: 'Claude' }, keys: ['shell'], snapshot, scope, stale: true },
    { alternatives: [{ agentId: 'pi', name: 'pi' }] });
  assert.match(card.description!, /This changed since I asked/);
  assert.deepEqual(card.alternatives, [{ id: 'agent-0', label: 'Use pi', choice: 'pi' }]);
  assert.doesNotMatch(card.warning!, /run key|outside Tovu/);
});

test('the real exchange rejects another principal, ignores altered grant fields and cannot be replayed', async t => {
  const { createSurfaceExchangeStore } = await import('@jini-ai/daemon/surface-exchanges');
  const { createTimeoutScheduler } = await import('@jini-ai/daemon/scheduler');
  const { requestAssistantToolConsent } = await import('../assistant-tool-consent.js');
  const controller = new AbortController(); t.after(() => controller.abort());
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => Date.now() },
    idGenerator: { newId: () => 'consent-one' }, defaultChannel: 'mcp-ui' });
  const writes: unknown[] = [];
  let humanChecks = 0;
  const pending = requestAssistantToolConsent({ def: { id: 'antigravity', name: 'Antigravity', externalMcpInjection: 'env-passthrough' },
    keys: ['userMcp'], workspaceId: 'site-one', ctx: { executionId: 'consent-exec', run: { id: 'run-one' }, principal: { id: 'owner' }, input: {}, signal: controller.signal },
    surfaces: { surfaceExchanges: store, assertAccessApprover: async () => { humanChecks++; } }, readFresh: async () => snapshot, isLive: () => !controller.signal.aborted,
    allowSelected: async input => { writes.push(input); return true; },
  }, { emitSurface: async () => {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(store.deliver({ exchangeId: 'consent-one', principalId: 'different-owner', params: { decision: 'confirm' } },
    { toolId: 'settings_set_value' }), { ok: false, reason: 'binding-mismatch' });
  assert.equal(writes.length, 0);
  assert.deepEqual(store.deliver({ exchangeId: 'consent-one', principalId: 'owner',
    params: { decision: 'confirm', agentId: 'other-agent', site: 'other-site', keys: ['shell'], expectedRevisionSeq: 999 } },
  { toolId: 'settings_set_value' }), { ok: true });
  assert.deepEqual(await pending, { status: 'allowed' });
  assert.equal(humanChecks, 2, 'active person checked before disclosure and after the click');
  assert.deepEqual(writes, [{ agentId: 'antigravity', keys: ['userMcp'], expectedRevisionSeq: 3 }]);
  assert.deepEqual(store.deliver({ exchangeId: 'consent-one', principalId: 'owner', params: { decision: 'confirm' } },
    { toolId: 'settings_set_value' }), { ok: false, reason: 'unknown-or-closed' });
});

test('ending the originating run closes its pending card and never writes', async t => {
  const { createSurfaceExchangeStore } = await import('@jini-ai/daemon/surface-exchanges');
  const { createTimeoutScheduler } = await import('@jini-ai/daemon/scheduler');
  const { requestAssistantToolConsent } = await import('../assistant-tool-consent.js');
  const controller = new AbortController(); t.after(() => controller.abort());
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => Date.now() },
    idGenerator: { newId: () => 'consent-terminal' }, defaultChannel: 'mcp-ui' });
  const pending = requestAssistantToolConsent({ def: { id: 'antigravity', name: 'Antigravity' }, keys: ['userMcp'], workspaceId: 'site-one',
    ctx: { executionId: 'consent-exec', run: { id: 'run-one' }, principal: { id: 'owner' }, input: {}, signal: controller.signal },
    surfaces: { surfaceExchanges: store, assertAccessApprover: async () => {} }, readFresh: async () => snapshot, isLive: () => !controller.signal.aborted,
    allowSelected: async () => { throw new Error('must not write'); },
  }, { emitSurface: async () => {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(store.size(), 1);
  controller.abort();
  assert.deepEqual(await pending, { status: 'cancelled' });
  assert.equal(store.size(), 0);
});

function alternativeInput() {
  return { name: 'Antigravity', message: 'Antigravity needs setup before this answer can start.',
    ctx: { executionId: 'setup-exec', run: { id: 'run-one' }, principal: { id: 'owner' }, input: {}, signal: new AbortController().signal },
    surfaces: {} as Parameters<typeof requestAssistantToolAlternative>[0]['surfaces'],
    alternatives: [{ agentId: 'claude', name: 'Claude' }, { agentId: 'pi', name: 'pi' }], isLive: () => true };
}

test('SETUP offers only qualified Use Agent buttons and no Allow action', async () => {
  const input = alternativeInput();
  const selected = await requestAssistantToolAlternative(input, { askHuman: async ({ spec }) => {
    assert.equal(spec.confirmLabel, 'Use Claude');
    assert.deepEqual(spec.alternatives, [{ id: 'agent-0', label: 'Use pi', choice: 'pi' }]);
    assert.doesNotMatch(JSON.stringify(spec), /Allow/);
    assert.equal(spec.description, input.message);
    return { confirmed: true };
  } });
  assert.equal(selected, 'claude');
  assert.equal(await requestAssistantToolAlternative(input, { askHuman: async () => ({ confirmed: true, choice: 'pi' }) }), 'pi');
});

test('SETUP cancellation and unknown choices never select an agent', async () => {
  assert.equal(await requestAssistantToolAlternative(alternativeInput(), { askHuman: async () => ({ confirmed: false, reason: 'declined' }) }), null);
  assert.equal(await requestAssistantToolAlternative(alternativeInput(), { askHuman: async () => ({ confirmed: true, choice: 'unoffered-agent' }) }), null);
});

test('SETUP does not open a card without alternatives or after the run ends', async () => {
  const askHuman = async (): Promise<never> => { throw new Error('must not open a card'); };
  assert.equal(await requestAssistantToolAlternative({ ...alternativeInput(), alternatives: [] }, { askHuman }), null);
  assert.equal(await requestAssistantToolAlternative({ ...alternativeInput(), isLive: () => false }, { askHuman }), null);
});

test('SETUP rechecks run liveness after the human click', async () => {
  let live = true;
  assert.equal(await requestAssistantToolAlternative({ ...alternativeInput(), isLive: () => live }, { askHuman: async () => {
    live = false; return { confirmed: true };
  } }), null);
});

test('unknown capability keys keep their raw label and Full CLI access shows the current enabled switch', () => {
  const card = buildAssistantToolConsentSpec({ def: { id: 'claude', name: 'Claude' }, keys: ['enabled', 'futureTool'],
    snapshot: { permissions: { enabled: true, capabilities: {} }, revisionSeq: 7, allowed: true }, scope, stale: false });
  assert.deepEqual(card.access, { resources: [
    { id: 'claude:enabled', label: 'Full CLI access', scope, revision: '7', previous: true, proposed: true },
    { id: 'claude:futureTool', label: 'futureTool', scope, revision: '7', previous: false, proposed: true },
  ] });
});

for (const externalMcpInjection of ['opencode-env-content', 'mimo-env-content'] as const) {
  test(`${externalMcpInjection} consent discloses the inherited run key without claiming a personal-settings write`, () => {
    const card = buildAssistantToolConsentSpec({ def: { id: 'selected-cli', name: 'Selected CLI', externalMcpInjection },
      keys: ['userMcp'], snapshot: { permissions: { enabled: true, capabilities: { userMcp: true } }, revisionSeq: 9, allowed: true }, scope, stale: false });
    assert.equal(card.title, "Selected CLI can't hide its own tools.");
    assert.equal(card.description, 'Only the owner can allow this additional access.');
    assert.equal(card.warning, "It also loads MCP servers set up in Selected CLI or this project. Tovu doesn't approve or log those. Those servers can see this chat's run key while it runs. This choice also applies to Selected CLI's other chats on this site.");
    assert.deepEqual(card.access, { resources: [{ id: 'selected-cli:userMcp', label: 'Personal MCP servers', scope,
      revision: '9', previous: true, proposed: true }] });
  });
}

test('a consent card answered with an offered agent returns that agent instead of allowing', async () => {
  const { requestAssistantToolConsent } = await import('../assistant-tool-consent.js');
  const offered: unknown[] = [];
  const result = await requestAssistantToolConsent({ def: { id: 'antigravity', name: 'Antigravity' }, keys: ['shell'], workspaceId: 'site-one',
    ctx: { executionId: 'consent-exec', run: { id: 'run-one' }, principal: { id: 'owner' }, input: {}, signal: new AbortController().signal },
    surfaces: {} as Parameters<typeof requestAssistantToolConsent>[0]['surfaces'], readFresh: async () => snapshot, isLive: () => true,
    allowSelected: async () => { throw new Error('must not write'); },
  }, { alternatives: [{ agentId: 'pi', name: 'pi' }], askHuman: async ({ spec }) => { offered.push(spec.alternatives); return { confirmed: true, choice: 'pi' }; } });
  assert.deepEqual(offered, [[{ id: 'agent-0', label: 'Use pi', choice: 'pi' }]]);
  assert.deepEqual(result, { status: 'alternative', agentId: 'pi' });
});

test('SETUP without an injected asker opens the real principal-bound card and returns the clicked agent', async t => {
  const { createSurfaceExchangeStore } = await import('@jini-ai/daemon/surface-exchanges');
  const { createTimeoutScheduler } = await import('@jini-ai/daemon/scheduler');
  const controller = new AbortController(); t.after(() => controller.abort());
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => Date.now() },
    idGenerator: { newId: () => 'setup-one' }, defaultChannel: 'mcp-ui' });
  const pending = requestAssistantToolAlternative({ ...alternativeInput(),
    ctx: { executionId: 'setup-exec', run: { id: 'run-one' }, principal: { id: 'owner' }, input: {}, signal: controller.signal },
    surfaces: { surfaceExchanges: store, assertAccessApprover: async () => {} } as Parameters<typeof requestAssistantToolAlternative>[0]['surfaces'],
  }, { emitSurface: async () => {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(store.size(), 1);
  assert.deepEqual(store.deliver({ exchangeId: 'setup-one', principalId: 'owner', params: { decision: 'confirm', choice: 'pi' } },
    { toolId: 'settings_set_value' }), { ok: true });
  assert.equal(await pending, 'pi');
});
