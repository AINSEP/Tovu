import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { localOwnerAuthHeaders } from '../local-owner-auth.mjs';

test('local owner auth asks the same-origin boot-session route and keeps the cookie', async () => {
  const calls: { url: string; init: unknown }[] = [];
  const fetchImpl = async (url: string, init: unknown) => {
    calls.push({ url, init });
    return new Response('{"user":{}}', { status: 200, headers: { 'set-cookie': 'tovu_local_abc=token; Path=/; HttpOnly; Secure; SameSite=Strict' } });
  };
  assert.deepEqual(await localOwnerAuthHeaders({ base: 'http://localhost:3002/' }, { fetchImpl }), {
    cookie: 'tovu_local_abc=token', origin: 'http://localhost:3002',
  });
  assert.equal(calls[0].url, 'http://localhost:3002/api/admin/v1/auth/local-boot-session');
  assert.deepEqual(calls[0].init, { method: 'POST', headers: {
    origin: 'http://localhost:3002', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
  } });
});

test('a stack that refuses local sign-in returns null so the CLI keeps its own refusal', async () => {
  assert.equal(await localOwnerAuthHeaders({ base: 'http://localhost:3002' }, {
    fetchImpl: async () => new Response('nope', { status: 401 }),
  }), null);
  assert.equal(await localOwnerAuthHeaders({ base: 'http://localhost:3002' }, {
    fetchImpl: async () => new Response('', { status: 200 }),
  }), null, 'a 200 without a session cookie is not a sign-in');
});

test('the seed CLI only asks for a local owner session when no seed credential is set', () => {
  const source = fs.readFileSync(new URL('../seed-stress-ashgrove.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('localOwnerAuthHeaders({ base }, { fetchImpl })'));
  assert.ok(source.indexOf('localOwnerAuthHeaders({ base }') > source.indexOf('process.env.TOVU_SEED_COOKIE'));
});
