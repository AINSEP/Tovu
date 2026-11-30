import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';
import { McpAuthFailedError } from '@jini-ai/mcp/federation';
import type { ExternalMcpProbeSessionFactory } from '@jini-ai/mcp/federation/hosted';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '#src/features/webhooks/keyring.env';
import { createFakeClock } from '#src/__tests__/support/fake-clock';
import { InMemoryExternalMcpServerRepo } from '../external-mcp-store.memory.js';
import { saveExternalMcpServer } from '../external-mcp-store.js';
import { externalMcpAgentToolCatalog, externalMcpOperationsToolCatalog } from '../external-mcp-host-copy.js';
import { contributeExternalMcpTools } from '../tool-registrations.js';
import { probeExternalMcpServer } from '../../../server/runtime/composition/external-mcp-probe.js';

const now = '2026-11-29T00:00:00.000Z';

/** Exercise Tovu's contributor and saved-server probe together; only the remote session is a fake. */
async function fixture({ connect, live = true, url = 'https://hosted.example/mcp' }: {
  connect?: ExternalMcpProbeSessionFactory; live?: boolean; url?: string;
}, _optional = {}) {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const deps = { workspaceId: 'live-test-site', clock: createFakeClock({ startIso: now }), externalMcpServerRepo: repo,
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }), siteAssistantSecretKeyring: keyring,
    authorize: async () => ({ allowed: true as const, reason: 'matched' as const }) };
  await saveExternalMcpServer({ repo, sealer: deps.siteAssistantSecretSealer, keyring, clock: deps.clock }, { workspaceId: deps.workspaceId, serverId: 'hosted',
    transport: 'streamable_http', authMode: 'none', enabled: true, url, command: '', args: '',
    allowedToolNames: 'read', writeAllowedToolNames: '', principalId: 'owner' });
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' }) };
  const contributor = contributeExternalMcpTools(live ? {
    probe: ({ deps: received, serverId }) => probeExternalMcpServer({ deps: { ...received, connect }, serverId }),
  } : {});
  const registration = contributor.build(deps, surfaces).find(entry => entry.descriptor.id === 'external_mcp_test_connection');
  assert.ok(registration);
  const controller = new AbortController();
  const call = () => registration.handler({ executionId: 'probe', principal: { id: 'owner' }, run: { id: 'chat' },
    signal: controller.signal, input: { id: 'hosted' } });
  return { repo, deps, call, controller };
}

// These copy assertions intentionally expose the shared Jini contract that still needs updating.
test('B199: Test connection copy promises a live saved-server probe', () => {
  const tool = externalMcpAgentToolCatalog.find(entry => entry.name === 'external_mcp_test_connection');
  assert.ok(tool);
  assert.doesNotMatch(tool.description, /does NOT.*make a network call|configuration-only|configuration resolves cleanly/i);
  assert.match(tool.description, /live/i);
  assert.match(tool.description, /list(?:s|ing)? (?:advertised )?tools/i);
  assert.match(tool.description, /clos(?:e|es|ing)/i);
});

test('B199: probe copy never advertises Test connection as a configuration-only alternative', () => {
  const tool = externalMcpOperationsToolCatalog.find(entry => entry.name === 'external_mcp_probe_connection');
  assert.ok(tool);
  assert.doesNotMatch(tool.description, /external_mcp_test_connection for a configuration-only check|without a remote connection/i);
});

test('B199: a resolvable saved server cannot pass Test connection without a live probe', async () => {
  const f = await fixture({ live: false });
  const before = await f.repo.findByServerId({ workspaceId: f.deps.workspaceId, serverId: 'hosted' });
  const result = await f.call() as { ok: boolean; reason?: string };
  assert.equal(result.ok, false, 'configuration readiness cannot stand in for a live connection');
  assert.equal(typeof result.reason, 'string');
  assert.match(result.reason!, /live|connect/i);
  assert.match(result.reason!, /session|settings|operator/i);
  assert.deepEqual(await f.repo.findByServerId({ workspaceId: f.deps.workspaceId, serverId: 'hosted' }), before);
});

test('B199: Test connection connects once, lists remote tools and closes without invoking a tool', async () => {
  const calls: string[] = [];
  const f = await fixture({ connect: async ({ spec, requestTimeoutMs }) => {
    assert.equal(spec.url, 'https://hosted.example/mcp');
    assert.ok(requestTimeoutMs > 0);
    calls.push('connect');
    return { listTools: async () => { calls.push('list'); return [{ name: 'read', description: 'Read a page',
      inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }]; },
    callTool: async () => assert.fail('a connection test must not invoke remote tools'),
    close: async () => { calls.push('close'); } };
  } });
  const result = await f.call() as { ok: boolean; body: { tools: { remoteName: string }[]; probedAt: string } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.body.tools.map(tool => tool.remoteName), ['read']);
  assert.equal(result.body.probedAt, now);
  assert.deepEqual(calls, ['connect', 'list', 'close']);
});

for (const [kind, code, message] of [
  ['auth', 'MCP_AUTH_REJECTED', 'The server rejected this token.'],
  ['timeout', 'MCP_TIMEOUT', 'The connection timed out.'],
  ['unreachable', 'MCP_SERVER_UNREACHABLE', 'Could not reach the server.'],
] as const) test(`B199: Test connection reports ${kind} in plain words without upstream secrets`, async () => {
  let attempts = 0;
  const f = await fixture({ connect: async () => {
    attempts++;
    if (kind === 'auth') throw new McpAuthFailedError({ message: 'Bearer private-test-token' });
    const failure = new Error('https://hosted.example/private-test-token');
    if (kind === 'timeout') failure.name = 'TimeoutError';
    throw failure;
  } });
  const result = await f.call();
  assert.deepEqual(result, { ok: false, status: kind === 'auth' ? 401 : kind === 'timeout' ? 504 : 502,
    body: { code, error: message } });
  assert.equal(attempts, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-test-token|Bearer/);
});

test('B199: Test connection sends an HTTP handshake to the saved endpoint', async t => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(503).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const { port } = server.address() as { port: number };
  const f = await fixture({ url: `http://127.0.0.1:${port}/mcp` });
  assert.deepEqual(await f.call(), { ok: false, status: 502,
    body: { error: 'Could not reach the server.', code: 'MCP_SERVER_UNREACHABLE' } });
  assert.deepEqual(requests, ['POST /mcp']);
});
