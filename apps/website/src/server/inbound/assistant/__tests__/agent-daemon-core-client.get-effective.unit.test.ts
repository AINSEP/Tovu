import assert from 'node:assert/strict';
import test from 'node:test';
import { DaemonCoreError } from '#src/assistant/daemon-core-protocol';
import { createDaemonCoreClient } from '../agent-daemon-core-client.js';

test('the private RPC client refuses a non-loopback listener, an unsupported protocol, or an absent credential', () => {
  for (const required of [
    { baseUrl: 'http://site.example:1234', token: 'fixture-private-rpc' },
    { baseUrl: 'ftp://127.0.0.1:1234', token: 'fixture-private-rpc' },
    { baseUrl: 'http://127.0.0.1:1234', token: '' },
  ]) {
    assert.throws(() => createDaemonCoreClient(required), (error: unknown) =>
      error instanceof DaemonCoreError && error.code === 'DAEMON_CORE_UNAVAILABLE'
      && error.message === "the daemon needs its site's authenticated loopback listener");
  }
});

// The daemon reads settings through the site's RPC: what crosses the wire must be the setting
// coordinate, never the caller's repo handle or the optional coercers bag.
test('daemon getEffective sends the setting coordinate over the RPC, without the repo', async () => {
  const sent: unknown[] = [];
  const client = createDaemonCoreClient({ baseUrl: 'http://127.0.0.1:1234', token: 'fixture-private-rpc' }, { fetch: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ value: { value: 'short', sourceLayer: 'user', defVersion: 1 } }), { status: 200 });
  } });
  const coordinate = { namespace: 'core.interface', key: 'replyLength', scopeContext: { workspaceId: 'ws-1', principalId: 'owner' } };
  const read = await client.getEffective({ deps: { repo: {} as never }, ...coordinate });
  assert.deepEqual(read, { value: 'short', sourceLayer: 'user', defVersion: 1 });
  assert.deepEqual(sent, [{ operation: 'getEffective', input: coordinate }]);
});

test('a refused site RPC names the status and the site reason', async () => {
  const client = createDaemonCoreClient({ baseUrl: 'http://127.0.0.1:1234', token: 'fixture-private-rpc' }, { fetch: async () =>
    Response.json({ code: 'FORBIDDEN', message: 'the capability expired' }, { status: 403 }) });
  await assert.rejects(client.readPlaybook(), (error: unknown) => error instanceof DaemonCoreError
    && error.message.includes('site retained-state RPC refused (403): FORBIDDEN: the capability expired'));
});
