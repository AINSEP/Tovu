import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { dispatchHttpRequest, dispatchJsonRequest } from './helpers/in-process-http.js';
import { createCapturingResponse, extractRouteHandler, loginAsBarePrincipal, loginAsOwner } from './helpers/http-test-server.js';

for (const cookie of [undefined, '', 'session=owner; HttpOnly; Path=/']) {
  test(`owner login returns the session segment for cookie ${String(cookie)}`, async t => {
    const requests: unknown[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      requests.push([url, init]);
      return new Response('{}', { status: 200, headers: cookie === undefined ? {} : { 'set-cookie': cookie } });
    });
    assert.equal(await loginAsOwner('http://site.test'), cookie ? 'session=owner' : '');
    assert.deepEqual(requests, [['http://site.test/api/admin/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"username":"admin","password":"tovu-dev"}',
    }]]);
  });
}

test('owner login refuses an unsuccessful authentication response', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 401 }));
  await assert.rejects(loginAsOwner('http://site.test'), { name: 'AssertionError', code: 'ERR_ASSERTION', actual: 401, expected: 200 });
});

for (const explicit of [false, true]) {
  test(`bare principal persists ordered identity records and logs in with ${explicit ? 'explicit' : 'default'} credentials`, async t => {
    t.mock.method(Math, 'random', () => 0.5);
    const saved: unknown[] = [];
    const username = explicit ? 'reader' : 'bare-principal-i';
    const password = explicit ? 'chosen-password' : 'bare-pw';
    const deps = {
      identityReady: Promise.resolve(), workspaceId: 'w', clock: { nowIso: () => '2026-12-01T00:00:00Z' },
      principalRepo: { save: async (record: unknown) => { saved.push(['principal', record]); } },
      userRepo: { save: async (record: unknown) => { saved.push(['user', record]); } },
      passwordHasher: { hash: async (args: { password: string }) => { assert.deepEqual(args, { password }); return 'hashed'; } },
    };
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, 'http://site.test/api/admin/v1/auth/login');
      assert.deepEqual(init, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
      assert.deepEqual(saved, [
        ['principal', { id: `bare-${username}`, workspaceId: 'w', kind: 'user', displayName: 'No Grants', status: 'active', createdAt: '2026-12-01T00:00:00Z' }],
        ['user', { principalId: `bare-${username}`, workspaceId: 'w', username, passwordHash: 'hashed' }],
      ]);
      return new Response('{}', { headers: explicit ? { 'set-cookie': 'session=reader; Path=/' } : {} });
    });
    const cookie = explicit ? await loginAsBarePrincipal(deps, 'http://site.test', { username, password }) : await loginAsBarePrincipal(deps, 'http://site.test');
    assert.equal(cookie, explicit ? 'session=reader' : '');
    assert.equal(saved.length, 2);
  });
}

test('route extraction selects path and method and fails clearly when either is absent', async () => {
  const app = express();
  app.use((_req, _res, next) => next());
  app.get('/other', (_req, res) => res.json({ wrong: true }));
  app.post('/target', (_req, res) => res.json({ wrongMethod: true }));
  app.get('/target', (_req, res) => res.status(202).json({ selected: 'get' }));
  const { res, capture } = createCapturingResponse();
  await extractRouteHandler(app, 'get', '/target')({}, res);
  assert.deepEqual(capture, { statusCode: 202, jsonBody: { selected: 'get' } });
  assert.throws(() => extractRouteHandler(app, 'delete', '/target'), { message: 'extractRouteHandler: no DELETE route registered for path "/target"' });
  assert.throws(() => extractRouteHandler(app, 'get', '/missing'), { message: 'extractRouteHandler: no GET route registered for path "/missing"' });
});

test('native in-process dispatcher preserves status, headers, raw bytes and JSON input', async () => {
  const app = express();
  app.post('/echo', (req, res) => { res.status(201).set('x-probe', req.get('x-input')!).send(`<p>${req.body.text}</p>`); });
  const raw = await dispatchHttpRequest({ app, method: 'POST', url: '/echo', body: { text: 'A & B' }, headers: { 'x-input': 'exact' } });
  assert.equal(raw.status, 201);
  assert.equal(raw.headers['x-probe'], 'exact');
  assert.equal(raw.body, '<p>A & B</p>');
  app.get('/json', (_req, res) => res.status(202).json({ count: 3 }));
  assert.deepEqual(await dispatchJsonRequest(app, 'GET', '/json'), { status: 202, body: { count: 3 } });
});

test('in-process dispatcher rejects a request that never finishes at its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = express();
  app.get('/hung', () => {});
  const pending = dispatchHttpRequest({ app, method: 'GET', url: '/hung' });
  const rejected = assert.rejects(pending, { message: 'Express request did not finish' });
  t.mock.timers.tick(1000);
  await rejected;
});
