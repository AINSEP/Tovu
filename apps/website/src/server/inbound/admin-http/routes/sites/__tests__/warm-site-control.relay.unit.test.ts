import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Express } from 'express';
import { DEV_WARM_SITE_CONTROL_MS } from '#src/platform/dev-host/warm-site-timeouts';

/**
 * @file What a warm child hands the loopback transport for each request it relays. A cold warm-site
 * activation can take over a minute, so only the activation POST gets the long control timeout; every
 * other call keeps the short default so a dead host fails fast. A body is relayed only where HTTP can
 * frame one: the loopback client sends a GET body unframed, which the host reads as a second request.
 */
const calls: Array<{ url: string; method: string; timeoutMs: number | undefined; body: string | undefined }> = [];
const net = await import('@jini-ai/platform/net');
mock.module('@jini-ai/platform/net', { namedExports: { ...net, requestLoopbackHttp: async (
  request: { url: string; method: string; body?: string }, options: { timeoutMs?: number },
) => {
  calls.push({ url: request.url, method: request.method, timeoutMs: options.timeoutMs, body: request.body });
  return { status: 200, body: Buffer.from('{"sites":[]}'), contentType: 'application/json' };
} } });
const { registerWarmSiteControl } = await import('../warm-site-control.js');

const prefix = '/api/admin/v1/workspaces/ws/system/sites';

/** Relay one request through the registered child handler and return what the host call was given. */
async function relay(method: string, suffix: string, body?: unknown): Promise<(typeof calls)[number]> {
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  const app = { use: (_path: string, mounted: typeof handler) => { handler = mounted; } } as unknown as Express;
  registerWarmSiteControl({ app, workspaceId: 'ws', binding: { name: 'child', dir: '/sites/child', dirOverridden: false, switcherCompatible: true } }, {
    env: { TOVU_DEV_WARM_SITES: '1', TOVU_DEV_WARM_CONTROL_URL: 'http://localhost:3000', TOVU_DEV_WARM_CONTROL_WORKSPACE: 'host', TOVU_DISABLE_DEV_TLS: '1' },
  });
  assert.ok(handler, 'the control route is registered');
  calls.length = 0;
  const res = { status() { return res; }, json() { return res; }, type() { return res; }, send() { return res; } };
  await handler({ originalUrl: `${prefix}${suffix}`, method, headers: {}, body }, res);
  assert.equal(calls.length, 1, 'one call reaches the host');
  assert.equal(calls[0]!.url, `http://localhost:3000/api/admin/v1/workspaces/host/system/sites${suffix}`);
  return calls[0]!;
}

const relayTimeout = async (method: string, suffix: string) => (await relay(method, suffix)).timeoutMs;

test('activating a site waits the long control timeout, with or without a trailing slash or query', async () => {
  assert.equal(await relayTimeout('POST', '/child/activate'), DEV_WARM_SITE_CONTROL_MS);
  assert.equal(await relayTimeout('POST', '/child/activate/'), DEV_WARM_SITE_CONTROL_MS);
  assert.equal(await relayTimeout('POST', '/child/activate?restart=1'), DEV_WARM_SITE_CONTROL_MS);
});

test('only an activation POST gets the long timeout: reads, other writes and look-alike paths fail fast', async () => {
  assert.equal(await relayTimeout('GET', '/child/activate'), 55_000);
  assert.equal(await relayTimeout('POST', '/child/trash'), 55_000);
  assert.equal(await relayTimeout('POST', '/child/activate-later'), 55_000);
  assert.equal(await relayTimeout('POST', ''), 55_000);
});

test('a GET never relays the empty object a body parser leaves on it, while a parsed write keeps its JSON body', async () => {
  // Found by booting the composed app: express.json() sets `req.body = {}` even on a GET, and relaying
  // that made every Sites listing in a warm tab fail with a 500.
  assert.equal((await relay('GET', '', {})).body, undefined);
  assert.equal((await relay('HEAD', '', {})).body, undefined);
  assert.equal((await relay('POST', '/child/trash', { confirmed: true })).body, '{"confirmed":true}');
  assert.equal((await relay('POST', '/child/trash', {})).body, '{}');
  assert.equal((await relay('POST', '/child/trash')).body, undefined, 'no parser, no body to relay');
});
