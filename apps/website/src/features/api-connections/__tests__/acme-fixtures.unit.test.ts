import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createIssuedTokenMemories, defineAgentPluginToolContribution, type AgentPluginToolCapabilities } from '@jini-ai/agent-plugins/lifecycle/tools';
import { createAdminSurfaceActionDispatcher, createAdminSurfaceHandlerHost, defineAdminSurfaceHandlerContribution } from '@jini-ai/agent-plugins/admin-surfaces';
import type { FormDestinationKit } from '@jini-ai/cms/forms';
import { loadPluginContributionsFromSource } from '../../agent-plugins/lifecycle.js';
import { loadFormDestinationRegistryFromSource } from '../../form-destinations/registry.js';
import { createAdminSurfacePublicConfig } from '../../agent-plugins/admin-surfaces/public-config.js';
import { createSurfaceConnections } from '../surface-connections.js';
import { ACME_WORKSPACE, acmeFixtureCopy, startAcmeHarness } from './support/acme-harness.js';

const plugin = { pluginId: 'acme-office', packageRoot: fileURLToPath(new URL('./fixtures/acme-office/', import.meta.url)) };

test('a fresh Acme surface can save an empty token cache as ordinary plugin state', async t => {
  const harness = await startAcmeHarness();
  t.after(() => harness.close());
  // Module state must start empty even if another test already ran whoami on the original fixture.
  const packageRoot = acmeFixtureCopy(t, () => {});
  const host = harness.makeHost({ packageRoot });
  const loaded = await loadPluginContributionsFromSource({ plugin: { ...plugin, packageRoot },
    definition: defineAdminSurfaceHandlerContribution({ filename: 'jini-admin-surfaces.json' }),
  });
  assert.deepEqual(loaded.refusals, []);
  const surface = loaded.items.find(item => item.descriptor.id === 'account');
  assert.ok(surface);
  const context = { workspaceId: ACME_WORKSPACE, pluginId: 'acme-office', surfaceId: 'account', principalId: 'admin-1' };
  const state = host.pluginState.forPlugin(context);
  await state.set({ key: 'cached', value: { stale: true } });
  const handlers = createAdminSurfaceHandlerHost({ hostKind: 'hosted', issuedTokens: createIssuedTokenMemories({}), capabilities: scope => ({
    connections: createSurfaceConnections({ host, ...scope }), state: host.pluginState.forPlugin(scope),
    publicConfig: createAdminSurfacePublicConfig({ env: {} }), http: harness.pluginHttp,
    limiter: { async check() { throw new Error('saving state must not spend a request budget'); } },
  }) });
  assert.deepEqual(handlers.sync({ loaded: loaded.items, refusals: loaded.refusals }), { refusals: [] });
  const dispatcher = createAdminSurfaceActionDispatcher({ descriptor: surface.descriptor, handlers: handlers.handlersFor({ pluginId: 'acme-office', surfaceId: 'account' }) });
  assert.deepEqual(await dispatcher.dispatch({ action: 'save-last-token', payload: {}, context }), { ok: true, result: { saved: true } });
  assert.deepEqual(await host.pluginState.readerFor(context).get({ key: 'cached' }), { token: null });
});

test('Acme delivery maps labels and missing answers without dropping false, zero or empty labels', async () => {
  const registry = await loadFormDestinationRegistryFromSource(plugin);
  assert.deepEqual(registry.refusals, []);
  const deliver = registry.get('acme-office-rows')?.module.deliver;
  assert.ok(deliver);
  const sent: unknown[] = [];
  const kit: FormDestinationKit = { timeouts: {}, async fetch(url, init, options) {
    sent.push({ url, init, options });
    return new Response(null, { status: 201 });
  } };
  const result = await deliver({ kit, credential: { token: 'fixture-token', baseUrl: '' },
    form: { slug: 'signup', fields: [
      { name: 'email', label: 'Email', required: true }, { name: 'missing', required: false },
      { name: 'count', label: 'Count', required: false }, { name: 'enabled', label: 'Enabled', required: false },
      { name: 'blank', label: '', required: false }, { name: 'nullable', required: false },
    ] },
    submission: { id: 'sub-9', submittedAt: '2026-11-01T10:00:00.000Z',
      answers: { email: 'ada@example.test', count: 0, enabled: false, blank: 'kept', nullable: null, undeclared: 'excluded' } },
    binding: { bindingId: 'b9', adapterId: 'acme-office-rows', connectionRef: 'ref-9', enabled: true, config: { table: 'Leads / 2026' } },
    idempotencyKey: '["sub-9","b9"]',
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [{ url: 'https://api.acme.test/tables/Leads%20%2F%202026/rows',
    init: { method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json', 'idempotency-key': '["sub-9","b9"]' },
      body: '{"values":{"_submission_id":"sub-9","submitted_at":"2026-11-01T10:00:00.000Z","Email":"ada@example.test","missing":"","Count":0,"Enabled":false,"":"kept","nullable":""}}' },
    options: { timeoutMs: 15_000 },
  }]);
});

for (const [status, retryable] of [[400, false], [499, false], [500, true], [503, true]] as const) {
  test(`Acme delivery reports HTTP ${status} as a safe delivery-failed with retryable=${retryable}`, async () => {
    const registry = await loadFormDestinationRegistryFromSource(plugin);
    const deliver = registry.get('acme-office-rows')?.module.deliver;
    assert.ok(deliver);
    let calls = 0;
    const kit: FormDestinationKit = { timeouts: {}, async fetch(url, init, options) {
      calls += 1;
      assert.equal(url, 'https://api.acme.test/tables/T9/rows');
      assert.deepEqual(init, { method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json', 'idempotency-key': 'attempt-9' },
        body: '{"values":{"_submission_id":"s9","submitted_at":"2026-11-01T10:00:00.000Z"}}' });
      assert.deepEqual(options, { timeoutMs: 15_000 });
      return new Response('provider body containing private request data', { status });
    } };
    assert.deepEqual(await deliver({ kit, credential: { token: 'fixture-token', baseUrl: '' }, form: { slug: 'signup', fields: [] },
      submission: { id: 's9', answers: {}, submittedAt: '2026-11-01T10:00:00.000Z' },
      binding: { bindingId: 'b9', adapterId: 'acme-office-rows', connectionRef: 'ref-9', enabled: true, config: { table: 'T9' } },
      idempotencyKey: 'attempt-9',
    }), { ok: false, error: { code: 'delivery-failed', retryable, outcome: 'not-applied' } });
    assert.equal(calls, 1, 'the ledger owns retries; the adapter sends one request per attempt');
  });
}

for (const status of [201, 400, 503]) {
  test(`Acme append tool reports HTTP ${status} without exposing the provider response`, async () => {
    const loaded = await loadPluginContributionsFromSource({ plugin,
      definition: defineAgentPluginToolContribution({ filename: 'jini-agent-tools.json' }),
    });
    assert.deepEqual(loaded.refusals, []);
    const tool = loaded.items.find(item => item.descriptor.name === 'append_row')?.module;
    assert.ok(tool);
    const calls: unknown[] = [];
    const capabilities: AgentPluginToolCapabilities = {
      connections: { async getAccessToken(input) { calls.push(input); return 'fixture-token'; } },
      http: { async fetch(input, options) {
        calls.push({ input, options });
        return new Response('private provider response', { status });
      } },
      limiter: { async check() { throw new Error('the host owns rate limiting'); } },
      state: { async get() { throw new Error('append must not read settings'); } },
    };
    const input = { connectionRef: 'ref-9', table: 'Leads / 2026', values: ['Ada', 'ada@example.test'] };
    assert.deepEqual(tool.describeAffectedResources?.({ input }), ['table Leads / 2026']);
    if (status === 201) assert.deepEqual(await tool.invoke({ input, capabilities }), { appended: 1 });
    else await assert.rejects(async () => tool.invoke({ input, capabilities }), {
      name: 'Error', message: `Acme did not append the row (HTTP ${status}). Retry later.`,
    });
    assert.deepEqual(calls, [{ connectionRef: 'ref-9' }, {
      input: { url: 'https://api.acme.test/tables/Leads%20%2F%202026/rows' },
      options: { method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json' }, body: '{"values":["Ada","ada@example.test"]}' },
    }]);
  });
}
