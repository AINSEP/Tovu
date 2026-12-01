import assert from 'node:assert/strict';
import test from 'node:test';
import { ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError } from '@jini-ai/mcp/federation/hosted';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '#src/features/webhooks/keyring.env';
import { InMemoryExternalMcpServerRepo } from '../../../external-mcp/external-mcp-store.memory.js';
import { credentialTestPort, mcpTestPort } from '../fixtures/connection-service-ports.js';

test('MCP fixture classifies canonical errors by identity and preserves the supplied repository', () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const clock = { nowMs: () => 0, nowIso: () => '1970-01-01T00:00:00.000Z' };
  const port = mcpTestPort({ repo, keyring, sealer: new AesGcmSecretSealer({ keyring }), clock }, {});
  assert.equal(port.repo, repo);
  assert.equal(port.classifyError!({ error: new ExternalMcpValidationError('invalid tools', 'allowedToolNames') }), 'validation');
  assert.equal(port.classifyError!({ error: new ExternalMcpSecretStoreUnconfiguredError('no key') }, {}), 'unconfigured');
  for (const error of [new Error('other'), { name: 'ExternalMcpValidationError' }, null, 'failure']) {
    assert.equal(port.classifyError!({ error }, {}), 'other');
  }
});

test('credential fixture refuses probing without an HTTP port before attempting network access', () => {
  const port = credentialTestPort({}, {});
  assert.throws(() => port.probe!({ probeUrl: 'https://vendor.test/token', token: 'fixture-token' }), {
    name: 'Error', message: 'No vendor HTTP fixture supplied',
  });
});

test('credential fixture probes the declared vendor with the supplied token through the injected port', async () => {
  const calls: unknown[] = [];
  const port = credentialTestPort({ httpClient: { send: async (request, options) => {
    calls.push({ request, options });
    assert.equal(request.method, 'GET');
    assert.equal(request.url, 'https://vendor.test/token');
    assert.equal(request.headers.Authorization, 'Bearer fixture-token');
    assert.equal(request.body, undefined);
    assert.equal(options?.redirect, 'error');
    return { status: 403, headers: {}, bodyText: '{}' };
  } } });
  assert.equal(await port.probe!({ probeUrl: 'https://vendor.test/token', token: 'fixture-token' }, {}), 'refused');
  assert.deepEqual(calls, [{ request: { method: 'GET', url: 'https://vendor.test/token', headers: { Authorization: 'Bearer fixture-token' }, timeoutMs: 10_000, totalDeadlineMs: 10_000 }, options: { redirect: 'error' } }]);
});
