import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryKeyring } from '@jini-ai/platform/secrets/testing';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryExternalMcpServerRepo } from '#src/features/external-mcp/external-mcp-store.memory';
import { externalMcpAccessSnapshot } from '@jini-ai/mcp/federation/hosted';
import { composeAgentPluginConnectServices, composeAgentPluginMcp, composePluginCredentials } from '../agent-plugin-service-ports.js';
import { onExternalMcpRosterChanged, resetExternalMcpRosterChangeListenersForTests } from '#src/assistant/external-mcp-roster-change';

test('credential lookup uses the bound loader and distinguishes API labels and save kinds', async () => {
  const card = { providerId: 'notes', pluginId: 'notes', label: 'Notes API', baseUrl: 'https://notes.example/v1',
    category: 'ops', title: 'Connect Notes', saveKind: 'api' as const, keyHint: 'Read key' };
  const calls: unknown[] = [];
  const credentials = composePluginCredentials({
    loadCards: async input => { calls.push(input); return [card]; },
    httpClient: { send: async () => assert.fail('card lookup must not use HTTP') },
  });
  assert.deepEqual(await credentials.loadSafe({ workspaceId: 'ws-cards' }), [card]);
  assert.equal(await credentials.find({ workspaceId: 'ws-cards', saveKind: 'api', target: 'Notes API' }), card);
  assert.equal(await credentials.find({ workspaceId: 'ws-cards', saveKind: 'api', target: 'missing' }), undefined);
  assert.equal(await credentials.find({ workspaceId: 'ws-cards', saveKind: 'source-control', target: 'Notes API' }), undefined);
  assert.deepEqual(calls, ['ws-cards', 'ws-cards', 'ws-cards', 'ws-cards']);
});

for (const [status, expected] of [[204, 'ok'], [401, 'refused']] as const) {
  test(`credential probe passes the URL and bearer token to guarded HTTP (${expected})`, async () => {
    const calls: unknown[] = [];
    const credentials = composePluginCredentials({ httpClient: { send: async (request, options) => {
      calls.push({ method: request.method, url: request.url, headers: request.headers, options });
      return { status, headers: {}, bodyText: '' };
    } } });
    assert.equal(await credentials.probe({ probeUrl: 'https://notes.example/v1/me', token: 'fixture-token-123456' }), expected);
    assert.deepEqual(calls, [{ method: 'GET', url: 'https://notes.example/v1/me',
      headers: { Authorization: 'Bearer fixture-token-123456' }, options: { redirect: 'error' } }]);
  });
}

test('connect services preserve OAuth request fields and the sign-in result', async () => {
  const input = { serverId: 'notes', redirectUri: 'https://site.example/callback', delivery: 'hosted' as const };
  const started = { kind: 'redirect_required' as const, authorizationUrl: 'https://notes.example/authorize?state=opaque', expiresAt: '2026-11-20T10:05:00.000Z' };
  const services = composeAgentPluginConnectServices({
    httpClient: { send: async () => assert.fail('OAuth transport belongs to the bound service') },
    externalMcpOAuth: { beginConnect: async request => { assert.deepEqual(request, input); return started; } },
  });
  assert.equal(await services.externalMcpOAuth!.beginConnect(input), started);
  assert.equal(services.apiConnections, undefined);
  const absent = composeAgentPluginConnectServices({ httpClient: { send: async () => assert.fail('no HTTP expected') } });
  assert.equal(absent.externalMcpOAuth, undefined);
  assert.equal(absent.apiConnections, undefined);
});

test('composed MCP saves and applies access to the same bound repository with principal attribution', async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring({ hkdfSalt: 'service-ports' });
  const now = '2026-11-20T10:00:00.000Z';
  const mcp = composeAgentPluginMcp({ repo, keyring, sealer: new AesGcmSecretSealer({ keyring }), clock: { nowMs: () => Date.parse(now) } });
  const key = { workspaceId: 'ws-mcp', serverId: 'notes' };
  await mcp.saveServer({ ...key, label: 'Notes', transport: 'stdio', command: 'notes-mcp', args: '--read-only',
    enabled: false, allowedToolNames: '', writeAllowedToolNames: '', principalId: 'installer' });
  const original = await repo.findByServerId(key);
  assert.ok(original, 'the saved server is independently readable');
  assert.deepEqual([original.label, original.command, original.args, original.enabled], ['Notes', 'notes-mcp', '["--read-only"]', false]);
  await mcp.applyAccess({ ...key, expected: externalMcpAccessSnapshot({ record: original }), principalId: 'approver',
    access: { enabled: true, allowedToolNames: ['read_note', 'write_note'], writeAllowedToolNames: ['write_note'] } });
  assert.deepEqual(await repo.findByServerId(key), { ...original, enabled: true,
    allowedToolNames: '["read_note","write_note"]', writeAllowedToolNames: '["write_note"]',
    writeGrantsUpdatedByPrincipalId: 'approver', writeGrantsUpdatedAt: now, updatedAt: now, version: original.version + 1 });
});

test('composed MCP roster notification delivers to the process roster bus', async t => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(resetExternalMcpRosterChangeListenersForTests);
  const events: string[] = [];
  onExternalMcpRosterChanged({ key: 'service-ports', listener: async () => { events.push('reload'); } });
  const keyring = new InMemoryKeyring({ hkdfSalt: 'roster-service-port' });
  const mcp = composeAgentPluginMcp({ repo: new InMemoryExternalMcpServerRepo(), keyring,
    sealer: new AesGcmSecretSealer({ keyring }), clock: { nowMs: () => 0 } });
  await mcp.notifyRosterChanged({});
  assert.deepEqual(events, ['reload']);
});
