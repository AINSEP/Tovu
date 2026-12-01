import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from './credential-save.js';

test('API creation supplies its kind without replacing metadata or hiding secret-shaped keys', () => {
  assert.deepEqual(credentialSaveFixtureInput({ input: undefined, kind: 'api' }), { kind: 'api' });
  const input = Object.freeze({ kind: 'wrong', label: 'billing', token: 'must-be-refused' });
  assert.deepEqual(credentialSaveFixtureInput({ input, kind: 'api' }), {
    kind: 'api', label: 'billing', token: 'must-be-refused',
  });
  assert.deepEqual(input, { kind: 'wrong', label: 'billing', token: 'must-be-refused' });
});

test('credential fixture preserves malformed metadata for downstream validation', () => {
  for (const input of [undefined, null, false, true, 0, 42, '', 'metadata', [], ['provider']]) {
    assert.equal(credentialSaveFixtureInput({ input, kind: 'media-provider' }), input);
    assert.equal(credentialSaveFixtureInput({ input, kind: 'api', rotation: true }), input);
  }
});

test('publish host separates the target from prefill and omits an empty prefill', () => {
  assert.deepEqual(credentialSaveFixtureInput({ input: { target: 's3' }, kind: 'publish-host' }), {
    kind: 'publish-host', target: 's3',
  });
  const input = Object.freeze({ target: 's3', bucket: 'site-assets', token: 'must-be-refused' });
  assert.deepEqual(credentialSaveFixtureInput({ input, kind: 'publish-host' }), {
    kind: 'publish-host', target: 's3', prefill: { bucket: 'site-assets', token: 'must-be-refused' },
  });
  assert.deepEqual(credentialSaveFixtureInput({ input: {}, kind: 'publish-host' }), {
    kind: 'publish-host', target: undefined,
  });
  assert.deepEqual(input, { target: 's3', bucket: 'site-assets', token: 'must-be-refused' });
});

test('API rotation translates label to target without inventing a missing label', () => {
  assert.deepEqual(credentialSaveFixtureInput({ input: { label: 'billing', reason: 'renew' }, kind: 'api', rotation: true }), {
    kind: 'api', target: 'billing', reason: 'renew',
  });
  assert.deepEqual(credentialSaveFixtureInput({ input: { reason: 'renew' }, kind: 'api', rotation: true }), {
    kind: 'api', reason: 'renew',
  });
  assert.deepEqual(credentialSaveFixtureInput({ input: { label: undefined }, kind: 'api', rotation: true }), {
    kind: 'api', target: undefined,
  });
});

test('plugin tokens translate pluginId and provider kinds translate provider, retaining other fields', () => {
  assert.deepEqual(credentialSaveFixtureInput({ input: { pluginId: 'mail', reason: 'connect' }, kind: 'agent-plugin-token' }), {
    kind: 'agent-plugin-token', target: 'mail', reason: 'connect',
  });
  assert.deepEqual(credentialSaveFixtureInput({ input: {}, kind: 'agent-plugin-token' }), { kind: 'agent-plugin-token' });
  for (const kind of ['media-provider', 'source-control', 'plugin-provider']) {
    assert.deepEqual(credentialSaveFixtureInput({ input: { provider: 'vendor', token: 'must-be-refused' }, kind }), {
      kind, target: 'vendor', token: 'must-be-refused',
    });
    assert.deepEqual(credentialSaveFixtureInput({ input: {}, kind }), { kind });
  }
});

test('domain fixtures reject every unbound credential adapter through the real dispatcher', async () => {
  const [tool] = credentialSaveFixtureRegistrations({ adapters: {} });
  assert.ok(tool);
  for (const input of [
    { kind: 'api' }, { kind: 'api', target: 'billing' },
    { kind: 'media-provider', target: 'images' }, { kind: 'source-control', target: 'git' },
    { kind: 'publish-host', target: 's3' }, { kind: 'agent-plugin-token', target: 'mail' },
    { kind: 'plugin-provider', target: 'vendor' },
  ]) {
    await assert.rejects(tool.handler({ executionId: 'save', principal: { id: 'owner' }, run: { id: 'run' },
      signal: new AbortController().signal, input }), {
      name: 'Error', message: 'Unexpected credential kind in this domain fixture',
    });
  }
});

test('domain fixtures retain preceding registrations and dispatch with the injected adapter and options', async () => {
  const [preceding] = credentialSaveFixtureRegistrations({ adapters: {} });
  assert.ok(preceding);
  const calls: Array<{ ctx: ToolExecutionContext; options: ToolExecutionOptions | undefined }> = [];
  const result = { saved: true, credentialId: 'billing-key' };
  const registrations = credentialSaveFixtureRegistrations({ registrations: [preceding], adapters: {
    apiCreate: async (ctx, options) => { calls.push({ ctx, options }); return result; },
  } });
  assert.equal(registrations.length, 2);
  assert.equal(registrations[0], preceding);
  const tool = registrations[1];
  assert.ok(tool);
  const ctx: ToolExecutionContext = { executionId: 'save', principal: { id: 'owner' }, run: { id: 'run' },
    signal: new AbortController().signal, input: { kind: 'api', label: 'billing' } };
  const options: ToolExecutionOptions = {};
  assert.equal(await tool.handler(ctx, options), result);
  assert.deepEqual(calls, [{ ctx: { ...ctx, input: { label: 'billing' } }, options }]);
  assert.equal(calls[0]!.options, options);
});
