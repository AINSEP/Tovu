import '../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:http';
import { createApp, createRouteDeps } from '../../composition/app.js';
import { applyDevCors } from '../../../inbound/shared/dev-cors.js';
import { startTestServer } from '../../../__tests__/helpers/http-test-server.js';
import express from 'express';
import { requireToolExecutionCallerExpress } from '../../composition/modules/tool-execution-caller-express.js';
import { createDaemonCoreClient } from '../../../inbound/assistant/agent-daemon-core-client.js';
import { createAgentDaemonCoreDeps } from '../../composition/agent-daemon-core-deps.js';
import { startSiteDaemonListener } from '../site-daemon-listener.js';

for (const publicOrigin of ['http://192.168.1.20:4200', 'https://[2001:db8::20]:4200']) {
  test(`chat can reach authenticated retained state when the site listens on ${publicOrigin}`, async () => {
    const app = express();
    const token = 'site-private-test';
    const gate = requireToolExecutionCallerExpress({ env: { PRIVATE_SITE_TOKEN: token } }, { tokenEnvVar: 'PRIVATE_SITE_TOKEN' });
    app.post('/internal/agent-daemon-core', gate, express.json(), (_req, res) => res.json({ value: {
      workspaceId: 'site-a', ownerPrincipalId: 'owner', siteBinding: { dir: '/sites/a', name: 'a' },
      siteStoragePaths: { contentDbPath: '/sites/a/content.db', mediaUploadsDir: '/sites/a/uploads', chatAttachmentsDir: '/sites/a/attachments' },
      traceEnabled: false, traceCapture: 'off',
    } }));
    app.get('/admin/private', (_req, res) => res.send('private admin'));
    const listener = await startSiteDaemonListener({ publicOrigin, handler: app }, {});
    try {
      assert.equal(new URL(listener.origin).hostname, '127.0.0.1');
      assert.equal(new URL(listener.origin).protocol, 'http:');
      assert.notEqual(listener.origin, publicOrigin);
      const client = createDaemonCoreClient({ baseUrl: listener.origin, token }, {});
      assert.equal((await client.bootstrap()).workspaceId, 'site-a');
      const retained = await createAgentDaemonCoreDeps({ token, env: { TOVU_DB: 'memory',
        TOVU_SITE_LISTENER_ORIGIN: publicOrigin, TOVU_SITE_CALLBACK_ORIGIN: listener.origin,
      } });
      await retained.close();
      const refusedHeaders: Record<string, string>[] = [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer ${token}`, origin: publicOrigin }];
      for (const headers of refusedHeaders) {
        const denied = await fetch(`${listener.origin}/internal/agent-daemon-core`, { method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' }, body: '{malformed',
        });
        assert.ok([401, 403].includes(denied.status), 'authentication precedes parsing and browser origins stay refused');
        await denied.body?.cancel();
      }
      const other = await fetch(`${listener.origin}/admin/private`);
      assert.equal(other.status, 404); await other.body?.cancel();
    } finally { await listener.close(); await listener.close(); }
  });
}

test('a loopback-bound site reuses its existing callback listener', async () => {
  for (const publicOrigin of ['http://127.0.0.1:4200', 'https://localhost:4200', 'http://[::1]:4200']) {
    const listener = await startSiteDaemonListener({ publicOrigin, address: '127.0.0.1', handler: () => assert.fail('no second socket is needed') });
    assert.equal(listener.origin, publicOrigin);
    await listener.close();
  }
});

test('a wildcard bind advertised as localhost needs a dedicated callback listener', async t => {
  const publicOrigin = 'http://localhost:4200';
  const listener = await startSiteDaemonListener({ publicOrigin, address: '::', handler: (_req, res) => res.end() });
  t.after(listener.close);
  assert.notEqual(listener.origin, publicOrigin);
});

test('dedicated callbacks pin raw authority, native metadata and JSON before dispatch', async t => {
  let calls = 0;
  const listener = await startSiteDaemonListener({ publicOrigin: 'http://192.168.1.20:4200', address: '0.0.0.0',
    handler: (_req, res) => { calls++; res.writeHead(204).end(); } });
  t.after(listener.close);
  const url = listener.origin + '/internal/tool-catalog';
  const host = new URL(url).host;
  const send = (headers: string[], method = 'GET') => new Promise<number | undefined>((resolve, reject) => {
    request(url, { method, headers }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
  assert.deepEqual(await Promise.all([
    send(['Host', 'localhost:42']),
    send(['Host', host, 'Host', host]),
    send(['Host', host, 'Sec-Fetch-Site', 'cross-site']),
    send(['Host', host, 'Content-Type', 'text/plain'], 'POST'),
    send(['Host', host]),
  ]), [403, 403, 403, 415, 204]);
  assert.equal(calls, 1);
});

test('reused callbacks refuse browser preflight before dev CORS', async t => {
  const origin = 'http://localhost:5173';
  let base = '';
  const app = createApp(createRouteDeps(), {
    siteListener: () => ({ origin: base, address: '127.0.0.1' }),
    applyDevCors: target => applyDevCors(target, { isDev: true, allowedOrigins: [origin] }),
  });
  base = await startTestServer(app, t);
  const res = await fetch(base + '/INTERNAL/Tool-Catalog/', { method: 'OPTIONS', headers: {
    origin, 'access-control-request-private-network': 'true',
  } });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('access-control-allow-private-network'), null);
});
