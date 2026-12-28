import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createNodeDirectoryWorkspace } from '@jini-ai/platform/fs';
import { scratchSiteRoot } from '../dev-sites-home.mjs';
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

test('the seed CLI acts only on the confirmed scratch stack, signing in only without a credential', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ashgrove-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'development', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  for (const name of ['seed-stress-ashgrove.mjs', 'local-owner-auth.mjs', 'dev-scratch-stack.mjs', 'dev-sites-home.mjs']) {
    fs.copyFileSync(new URL(`../${name}`, import.meta.url), path.join(scripts, name));
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../../../node_modules'), path.join(root, 'node_modules'), 'junction');
  // The child resolves the scratch site under its own temp folder.
  const temp = path.join(root, 'tmp');
  const scratch = path.join(temp, path.basename(scratchSiteRoot({ repoRoot: root })));
  const dir = path.join(scratch, 'sites', 'tovu-scratch');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(path.join(dir, '.site-meta.json'), '{}');
  const workspace = createNodeDirectoryWorkspace({
    homeDir: root, defaultFolder: 'Tovu', envName: 'TOVU_SITES_HOME', settingsFile: path.join(root, 'settings.json'),
    registryName: 'sites.json', runningName: '.tovu-running.json', userConfig: { appName: 'Tovu', rootsEnvName: 'TOVU_SITE_ROOTS' },
  }, { env: {}, appDataDir: path.join(scratch, 'profile') });
  // Keep the live site lease and CLI real, replacing only the HTTP transport.
  fs.writeFileSync(path.join(root, 'transport.mjs'), `
    import { renameSync } from 'node:fs';
    globalThis.fetch = async (url, { method = 'GET', headers = {}, redirect } = {}) => {
      const route = new URL(url).pathname.split('/').pop();
      console.log('request', method, route, headers.cookie ?? headers.authorization ?? '-');
      if (redirect !== 'error') throw new Error('redirects must be disabled');
      // The seed refuses to write unless the owner's assistant permissions read as off.
      if (route === 'assistant-full-cli') return Response.json({ canEdit: true, enabled: false, capabilities: { userMcp: false }, byAgent: {} });
      if (route !== 'local-boot-session') return new Response('{}');
      if (new URL(url).origin !== 'http://127.0.0.1:3802') throw new Error('must use the bound address');
      if (process.env.LOSE_LEASE) renameSync(process.env.LOSE_LEASE, 'retired');
      return new Response('{}', { headers: { 'set-cookie': 'owner=session; HttpOnly' } });
    };
  `);
  function run({ env = {}, base = 'http://localhost:3802', status = 0, code = '',
    refusal = /cannot verify this checkout's scratch stack/ } = {}) {
    const result = spawnSync(process.execPath, ['--import', './transport.mjs', path.join(scripts, 'seed-stress-ashgrove.mjs'),
      ...(base ? ['--base', base] : []), '--stage', 'c4'],
    { cwd: root, env: { HOME: root, TMPDIR: temp, TEMP: temp, TMP: temp, ...env }, timeout: 10_000, encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr);
    if (status === 2) assert.match(result.stderr, refusal);
    if (status === 1) assert.match(result.stderr, /No matching live scratch stack/);
    if (code) assert.ok(result.stderr.includes(`[${code}]`), result.stderr);
    return result.stdout.split(/\r?\n/).filter(line => line.startsWith('request '));
  }

  const metadata = path.join(dir, '.site-meta.json');
  fs.rmSync(metadata);
  assert.deepEqual(run({ status: 2, code: 'SCRATCH_STACK_UNINITIALIZED' }), [], 'missing initialization must mean no requests');
  fs.writeFileSync(metadata, '{}');
  assert.deepEqual(run({ status: 2, code: 'SCRATCH_STACK_NOT_RUNNING' }), [], 'no lease must mean no requests');
  const claim = workspace.claim({ path: dir, app: 'Web', scheme: 'http', port: 3802 });
  assert.ok(claim.acquired);
  assert.deepEqual(run({ base: 'http://localhost:3000', status: 2, code: 'SCRATCH_STACK_ORIGIN_MISMATCH' }), [], 'wrong port');
  assert.deepEqual(run({ base: 'https://localhost:3802', status: 2, code: 'SCRATCH_STACK_ORIGIN_MISMATCH' }), [], 'wrong scheme');
  for (const env of [{ TOVU_SEED_COOKIE: 'manual=session' }, { TOVU_SEED_API_KEY: 'key' }]) {
    assert.deepEqual(run({ env, base: '', status: 2, refusal: /pass --base with the intended loopback origin/ }),
      [], 'supplied credentials require an explicit origin before any request');
  }
  for (const env of [{ TOVU_SEED_COOKIE: 'manual=session' }, { TOVU_SEED_API_KEY: 'key' }]) {
    assert.deepEqual(run({ env, base: 'http://localhost:3000', status: 2, code: 'SCRATCH_STACK_ORIGIN_MISMATCH' }),
      [], 'a named server that is not the scratch stack gets no credential');
  }
  assert.deepEqual(run({ env: { TOVU_SEED_COOKIE: 'manual=session' } }),
    ['request GET assistant-full-cli manual=session', 'request GET media manual=session', 'request POST media manual=session']);
  assert.deepEqual(run({ env: { TOVU_SEED_API_KEY: 'key' } }),
    ['request GET assistant-full-cli Bearer key', 'request GET media Bearer key', 'request POST media Bearer key']);
  const signedIn = ['request POST local-boot-session -', 'request GET assistant-full-cli owner=session',
    'request GET media owner=session', 'request POST media owner=session'];
  assert.deepEqual(run(), signedIn);
  assert.deepEqual(run({ base: '' }), signedIn, 'without --base use the lease, including its custom port');
  assert.deepEqual(run({ env: { LOSE_LEASE: path.join(scratch, 'profile') }, status: 1, code: 'SCRATCH_STACK_NOT_RUNNING' }), ['request POST local-boot-session -'],
    'losing the lease must stop every later request even after successful sign-in');
});
