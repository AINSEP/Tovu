import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, createRouteDeps } from '../app.js';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { portFake } from '#src/server/__tests__/helpers/port-fake';
import { resetAssistantDaemonConnectionForTests } from '../../lifecycle/assistant-daemon-connection.js';
import { buildAc11FixtureInstallDir } from '#src/features/plugin-runtime/__tests__/fixtures/ac11-fixture';
import { PluginHookFailedError, setPluginEnabled } from '@jini-ai/plugins/host';

/** Exercise createApp's activity closure through the real parent-authorized retirement route. */
async function warmApplication({ t }: { t: TestContext }, _options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'composition-retirement-'));
  const previous = { token: process.env.TOVU_DEV_RETIRE_TOKEN, warm: process.env.TOVU_DEV_WARM_SITES };
  process.env.TOVU_DEV_RETIRE_TOKEN = 'composition-retire-token';
  process.env.TOVU_DEV_WARM_SITES = '1';
  resetAssistantDaemonConnectionForTests();
  t.after(async () => {
    if (previous.token === undefined) delete process.env.TOVU_DEV_RETIRE_TOKEN;
    else process.env.TOVU_DEV_RETIRE_TOKEN = previous.token;
    if (previous.warm === undefined) delete process.env.TOVU_DEV_WARM_SITES;
    else process.env.TOVU_DEV_WARM_SITES = previous.warm;
    resetAssistantDaemonConnectionForTests();
    await rm(directory, { recursive: true, force: true });
  });
  const deps = createRouteDeps();
  deps.siteBinding = { ...deps.siteBinding, dir: directory };
  const work: Promise<void>[] = [];
  const app = createApp(deps, { onBootWork: ({ work: pending }) => { work.push(pending); } });
  await Promise.all(work);
  const retire = ({ method }: { method: 'POST' | 'DELETE' }, _optional = {}) => dispatchHttpRequest({ app, method,
    url: '/internal/dev-site-retire', headers: { 'x-tovu-retire': 'composition-retire-token' } });
  return { app, deps, retire };
}

for (const activity of ['busy', 'unknown'] as const) {
  test(`a ${activity} site-sharing backend prevents retirement before newsletter reads`, async t => {
    const f = await warmApplication({ t });
    const calls: unknown[] = [];
    f.deps.siteShareBackend = portFake<NonNullable<typeof f.deps.siteShareBackend>>(activity === 'busy'
      ? { hasWork: input => { calls.push(input); return true; } } : {});
    f.deps.newsletterCampaignRepo.hasSending = async () => assert.fail('sharing work must short-circuit newsletter probing');
    const response = await f.retire({ method: 'POST' });
    assert.equal(response.status, 409);
    assert.deepEqual(calls, activity === 'busy' ? [{}] : []);
    assert.equal((await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/healthz' })).status, 200);
  });
}

test('retirement rechecks newsletter activity after sharing reports idle and fences only after it finishes', async t => {
  const f = await warmApplication({ t });
  const shareCalls: unknown[] = [], newsletterCalls: unknown[] = [];
  f.deps.siteShareBackend = portFake<NonNullable<typeof f.deps.siteShareBackend>>({ hasWork: input => { shareCalls.push(input); return false; } });
  let sending = true;
  f.deps.newsletterCampaignRepo.hasSending = async (input, options) => { newsletterCalls.push([input, options]); return sending; };
  assert.equal((await f.retire({ method: 'POST' })).status, 409);
  sending = false;
  assert.equal((await f.retire({ method: 'POST' })).status, 204);
  const fenced = await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/healthz' });
  assert.equal(fenced.status, 503);
  assert.deepEqual(JSON.parse(fenced.body), { error: 'This idle site is stopping. Try again in a moment.' });
  assert.deepEqual(shareCalls, [{}, {}]);
  assert.deepEqual(newsletterCalls, [[{ workspaceId: f.deps.workspaceId }, {}], [{ workspaceId: f.deps.workspaceId }, {}]]);
  assert.equal((await f.retire({ method: 'DELETE' })).status, 204);
  assert.equal((await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/healthz' })).status, 200);
});

test('a newsletter repository without an activity probe keeps the site warm', async t => {
  const f = await warmApplication({ t });
  delete f.deps.siteShareBackend;
  // hasSending is a prototype method on the repo class, so `delete` on the instance is a no-op; shadow it.
  f.deps.newsletterCampaignRepo.hasSending = undefined;
  assert.equal((await f.retire({ method: 'POST' })).status, 409);
  assert.equal((await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/healthz' })).status, 200);
});

test('the in-memory composition discovers site packages from its explicit install directory', async t => {
  const { installDir } = await buildAc11FixtureInstallDir();
  t.after(() => rm(path.dirname(installDir), { recursive: true, force: true }));
  const deps = createRouteDeps({ installDir });
  const discovered = await deps.discoverPlugins();
  assert.deepEqual(discovered.filter(plugin => plugin.source === 'site').map(plugin => plugin.id).sort(),
    ['invalid-site-plugin', 'valid-site-plugin']);
  assert.deepEqual((await createRouteDeps().discoverPlugins()).filter(plugin => plugin.source === 'site'), []);
});

test('the in-memory composition quarantines a failing plugin at its configured failure threshold', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'composition-failure-threshold-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installDir = path.join(root, 'plugins');
  const versionDir = path.join(installDir, 'failing-rules', '1.0.0');
  await mkdir(path.join(versionDir, 'server'), { recursive: true });
  const content = "export default { definition: { setup(sdk) { sdk.addFilter('content.entry.beforeSave', async () => { throw new Error('fixture save blocked'); }); } } };";
  await writeFile(path.join(versionDir, 'server/index.mjs'), content);
  await writeFile(path.join(versionDir, 'tovu.plugin.json'), JSON.stringify({
    id: 'failing-rules', name: 'Failing Rules', version: '1.0.0', sdkRange: '^0.1.0 || ^0.2.0', engine: 1, tier: 'tier-3',
    capabilities: ['hooks.attach'], hooks: ['content.entry.beforeSave'], fields: [],
    integrity: { 'server/index.mjs': `sha256-${createHash('sha256').update(content).digest('hex')}` },
  }));
  const deps = createRouteDeps({ installDir, pluginFailureThreshold: 2 });
  await deps.pluginRuntimeReady;
  const now = Date.parse('2026-11-20T10:00:00.000Z');
  t.mock.method(deps.clock, 'nowMs', () => now);
  t.mock.method(console, 'warn', () => {});
  await setPluginEnabled({ deps: { clock: deps.clock, repo: deps.pluginActivationRepo, discovery: await deps.discoverPlugins(),
    onEnabled: deps.onPluginEnabled, onDisabled: deps.onPluginDisabled },
    input: { workspaceId: deps.workspaceId, pluginId: 'failing-rules', enabled: true } });
  const entry = { id: 'post', workspaceId: deps.workspaceId, title: 'Post', slug: 'post', status: 'draft' as const, bodyJson: {}, ext: {} };
  const key = { workspaceId: deps.workspaceId, pluginId: 'failing-rules' };
  await assert.rejects(deps.pluginBeforeSaveHook(entry), { name: 'PluginHookFailedError', message: "plugin 'failing-rules' content.entry.beforeSave filter failed: fixture save blocked" });
  assert.equal((await deps.pluginActivationRepo.getActivation(key))?.enabled, true);
  await assert.rejects(deps.pluginBeforeSaveHook(entry), PluginHookFailedError);
  const quarantined = await deps.pluginActivationRepo.getActivation(key);
  assert.equal(quarantined?.enabled, false);
  assert.equal(quarantined?.quarantineFailureCount, 2);
  assert.equal(quarantined?.quarantinedAt, '2026-11-20T10:00:00.000Z');
  assert.equal(quarantined?.quarantineReason, "plugin 'failing-rules' content.entry.beforeSave filter failed: fixture save blocked");
  assert.deepEqual(await deps.pluginBeforeSaveHook(entry), {});
});
