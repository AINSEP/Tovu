import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { applyTestStackEnv, TEST_STACK_MASKED_ENV_KEYS, testStackEnv } from '../dev-test-stack.mjs';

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
  const env: Record<string, string | undefined> = { ...OWNER_ENV };
  applyTestStackEnv({ env });
  for (const key of ['TOVU_SITE', 'TOVU_SITE_DIR', 'TOVU_CONTENT_DB', 'TOVU_PUBLIC_URL', 'TOVU_SITE_KEY']) {
    assert.equal(key in env, false, `${key} must be deleted, not set to an empty string`);
  }
  assert.equal(env.PORT, '3007');
  assert.equal(env.GEMINI_API_KEY, 'provider-key');
});

test('dev applies the profile before reading ports or .env and gives the stack its own scratch root', () => {
  const source = fs.readFileSync(new URL('../dev.mjs', import.meta.url), 'utf8');
  const applied = source.indexOf('if (TEST_STACK) applyTestStackEnv({ env: process.env });');
  assert.ok(applied > 0, 'dev.mjs must apply the test-stack profile');
  assert.ok(applied < source.indexOf('const API_PORT ='), 'ports are read after the profile is applied');
  assert.ok(applied < source.indexOf('loadRepoRootEnvFile(REPO_ROOT)'), 'the owner .env must not be read before the profile');
  assert.ok(source.includes('scratchRoot: TEST_STACK_SCRATCH_ROOT'), 'the stack site lives under .generated/test-stack');
});
