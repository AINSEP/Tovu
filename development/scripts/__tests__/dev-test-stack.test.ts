import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareDevSitesHome } from '../dev-sites-home.mjs';
import { applyTestStackEnv, reportTestStackStartup, TEST_STACK_MASKED_ENV_KEYS, testStackEnv } from '../dev-test-stack.mjs';

/** What an owner's shell or `.env` can hand a launcher, in the report's own shape. */
const OWNER_ENV = {
  TOVU_SITE: 'evolve-mkd', TOVU_SITE_DIR: '/owner/Tovu/evolve-mkd', TOVU_SITES_HOME: '/owner/Tovu',
  TOVU_CONTENT_DB: '/owner/Tovu/evolve-mkd/content.db', TOVU_PUBLIC_URL: 'https://localhost:3000',
  TOVU_SITE_KEY: 'owner-site-key', GEMINI_API_KEY: 'provider-key', PORT: '3007',
};

test('the test stack moves to its own ports and masks every owner site value', () => {
  const env = testStackEnv({ env: OWNER_ENV });
  for (const key of TEST_STACK_MASKED_ENV_KEYS) assert.equal(env[key], undefined, `${key} must be masked`);
  assert.equal(env.TOVU_SITE, undefined);
  assert.equal(env.TOVU_PUBLIC_URL, undefined);
  assert.equal(env.PORT, '3007', 'an explicitly exported port still wins');
  assert.equal('GEMINI_API_KEY' in env, false, 'provider keys are not part of the profile; they stay inherited');
});

test('without explicit ports the stack gets its own 3002/5174/4320 triple and loopback owner sign-in', () => {
  const env = testStackEnv({ env: {} });
  assert.equal(env.PORT, '3002');
  assert.equal(env.TOVU_ADMIN_DEV_PORT, '5174');
  assert.equal(env.JINI_AGENT_DAEMON_PORT, '4320');
  assert.equal(env.TOVU_HOST, '127.0.0.1');
  assert.equal(env.TOVU_DEV_OWNER_SIGNIN, '1');
  assert.equal(env.TOVU_ENABLE_SITE_SWITCHER, '0', 'a site switch would rewrite the repo .env');
});

test('applying the profile deletes masked keys rather than blanking them', () => {
  const env: Record<string, string | undefined> = { ...OWNER_ENV, TOVU_HOST: '0.0.0.0' };
  applyTestStackEnv({ env });
  assert.equal(env.TOVU_HOST, '127.0.0.1');
  assert.equal(env.TOVU_DEV_OWNER_SIGNIN, '1');
  for (const key of ['TOVU_SITE', 'TOVU_SITE_DIR', 'TOVU_CONTENT_DB', 'TOVU_PUBLIC_URL', 'TOVU_SITE_KEY']) {
    assert.equal(key in env, false, `${key} must be deleted, not set to an empty string`);
  }
  assert.equal(env.PORT, '3007');
  assert.equal(env.GEMINI_API_KEY, 'provider-key');
});

test('dev applies the profile before reading ports or .env and gives the stack its own scratch root', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-stack-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'development', 'scripts');
  const site = path.join(root, '.generated', 'test-stack', 'sites', 'tovu-scratch');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, 'config.json'), '{}');
  fs.writeFileSync(path.join(site, '.site-meta.json'), '{}');
  fs.writeFileSync(path.join(root, '.env'), 'TOVU_SITE_DIR=/owner/from-dotenv\nPORT=3000\nDOTENV_CANARY=read\n');
  for (const name of ['dev.mjs', 'dev-test-stack.mjs']) {
    fs.copyFileSync(new URL(`../${name}`, import.meta.url), path.join(scripts, name));
  }
  // Run the real entry point and site resolver. Stop at port preflight, before any watcher
  // can start, and resolve the other launcher imports from the original checkout.
  fs.writeFileSync(path.join(scripts, 'port-listeners.mjs'), `
    export function listenersOn() {
      const { TOVU_HOST, TOVU_DEV_OWNER_SIGNIN, DOTENV_CANARY } = process.env;
      return [{ pid: 123, command: [TOVU_HOST, TOVU_DEV_OWNER_SIGNIN, DOTENV_CANARY ?? 'clean'].join('/') }];
    }`);
  fs.writeFileSync(path.join(root, 'resolve.mjs'), `
    import { registerHooks } from 'node:module';
    const launcher = ${JSON.stringify(new URL('../dev.mjs', import.meta.url).href)};
    registerHooks({ resolve(name, context, next) {
      if (name === '@tovu/contracts/secret-redaction') return next(new URL('../../packages/contracts/src/secret-redaction.ts', launcher).href);
      if (name === './dev-test-stack.mjs' || name === './port-listeners.mjs') return next(name);
      if (context.parentURL?.startsWith(new URL('./', import.meta.url).href)) return next(name, { parentURL: launcher });
      return next(name);
    } });
  `);
  const result = spawnSync(process.execPath, ['--import', './resolve.mjs', 'development/scripts/dev.mjs', '--test-stack'], {
    cwd: root, encoding: 'utf8', timeout: 15_000,
    env: { ...OWNER_ENV, PORT: undefined, HOME: root, TOVU_HOST: '0.0.0.0' },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes(`site ${site}; database to migrate:`), result.stdout + result.stderr);
  for (const label of ['API server port 3002', 'admin Vite port 5174', 'agent daemon port 4320']) {
    assert.ok(result.stderr.includes(`${label} is held by PID 123 (127.0.0.1/1/clean)`), result.stderr);
  }

  const source = fs.readFileSync(new URL('../dev.mjs', import.meta.url), 'utf8');
  const applied = source.indexOf('if (TEST_STACK) applyTestStackEnv({ env: process.env });');
  assert.ok(applied > 0, 'dev.mjs must apply the test-stack profile');
  assert.ok(applied < source.indexOf('const API_PORT ='), 'ports are read after the profile is applied');
  assert.ok(applied < source.indexOf('loadRepoRootEnvFile(REPO_ROOT)'), 'the owner .env must not be read before the profile');
  assert.ok(source.includes('scratchRoot: TEST_STACK_SCRATCH_ROOT'), 'the stack site lives under .generated/test-stack');
});

test('a ready stack that fell back to memory reports degradation without advertising a seed command', async t => {
  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-stack-degraded-')));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const scratchRoot = path.join(repoRoot, 'scratch');
  fs.writeFileSync(scratchRoot, 'scratch root unavailable');
  const selectedSite = await prepareDevSitesHome({ repoRoot }, { env: {}, scratchRoot, log: () => {} });
  assert.equal(selectedSite.dbPath, ':memory:');
  const warnings: string[] = [];
  reportTestStackStartup({
    selectedSite, scheme: 'http', apiPort: 3002, vitePort: 5174,
  }, { log: () => assert.fail('an in-memory stack must not advertise seeding'), warn: message => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /\[TEST_STACK_DEGRADED\].*running in memory/);
});
