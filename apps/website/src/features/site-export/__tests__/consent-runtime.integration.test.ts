/** Execute the copied npm consent bundles; no live app is available to the exported browser. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { storedChoice, until } from '#src/server/inbound/public-http/middleware/__tests__/helpers/consent-runtime.fixture';
import { consentExportFixture, exportedBrowser, exportExecutions, chooseExport, EXPORT_SCRIPTS } from './helpers/consent-export.fixture.js';

for (const mode of ['default-off', 'explicit-off'] as const) {
  const article = mode === 'explicit-off' ? 'an' : 'a';
  test(`${article} ${mode} export runs declared scripts without shipping an active consent runtime or live collectors`, async t => {
    const f = await consentExportFixture({ t, mode });
    assert.deepEqual(f.report.routes.failed, []);
    assert.deepEqual(f.report.assets.failed, []);
    assert.equal(f.report.assets.succeeded.some(asset => /\/_consent\/(?:client-|extensions|load)/.test(asset.url)), false);
    const b = await exportedBrowser({ fixture: f, t });
    await until({ condition: () => exportExecutions(b).length === EXPORT_SCRIPTS.length, message: 'OFF must run every declaration without a visitor choice' });
    assert.deepEqual(exportExecutions(b), EXPORT_SCRIPTS);
    assert.equal(b.dom.window.jiniConsent, undefined);
    assert.equal(b.dom.window.document.getElementById('jini-consent'), null);
    assert.equal(b.dom.window.document.cookie, '');
    assert.deepEqual(b.fetches, []);
    assert.deepEqual(b.errors, []);
    assert.equal(f.report.assets.succeeded.some(asset => asset.url.includes('/p/')), false);
    assert.deepEqual(f.liveCollectorCalls, []);
  });
}

test('an enabled export copies JSON-declared assets and executes local consent choices under a deployment subpath', async t => {
  const f = await consentExportFixture({ t, mode: 'enabled' });
  assert.deepEqual(f.report.routes.failed, []);
  assert.deepEqual(f.report.assets.failed, []);
  assert.ok(f.report.routes.succeeded.some(route => route.path === '/privacy'), 'the published privacy page must be exported');
  for (const src of EXPORT_SCRIPTS) assert.equal(f.report.assets.succeeded.filter(asset => asset.url === src).length, 1);
  assert.ok(f.report.assets.succeeded.some(asset => /\/_consent\/client-.*\.min\.js$/.test(asset.url)));
  assert.ok(f.report.assets.succeeded.some(asset => asset.url === '/_consent/extensions.min.js'));
  const b = await exportedBrowser({ fixture: f, t });
  assert.deepEqual(exportExecutions(b), [EXPORT_SCRIPTS[0]]);
  const config = JSON.parse(b.dom.window.document.getElementById('jini-consent-config')!.textContent!);
  assert.deepEqual(config.evidence, { mode: 'local' });
  assert.equal(config.context, undefined);
  assert.match(f.liveLoader, /live-sdk/);
  assert.match(f.liveLoader, /live-bridge/);
  assert.equal(config.plugins, undefined, 'live adapters and bridges cannot enter the static copy');
  assert.equal(b.dom.window.document.querySelector<HTMLAnchorElement>('a[href$="/privacy"]')?.getAttribute('href'), '/docs/privacy');
  await chooseExport({ browser: b, action: 'save', analytics: true });
  await until({ condition: () => exportExecutions(b).length === 2, message: 'analytics-only Save must release its copied declaration' });
  assert.deepEqual(exportExecutions(b), [EXPORT_SCRIPTS[0], EXPORT_SCRIPTS[2]]);
  assert.equal(b.requests.includes('/docs' + EXPORT_SCRIPTS[1]), false);
  assert.ok(b.requests.includes('/docs' + EXPORT_SCRIPTS[2]));
  const stored = storedChoice(b);
  assert.equal(stored.r, undefined, 'local evidence must not pretend to be a server receipt');
  assert.equal(stored.q, undefined);
  const next = await exportedBrowser({ fixture: f, t }, { jar: b.jar, page: '/privacy' });
  await until({ condition: () => exportExecutions(next).length === 2, message: 'the exported privacy page must honor the persisted local choice' });
  assert.deepEqual(exportExecutions(next), [EXPORT_SCRIPTS[0], EXPORT_SCRIPTS[2]]);
  assert.equal(next.dom.window.jiniConsent!.get().action, 'save');
  assert.deepEqual(b.fetches, []);
  assert.deepEqual(next.fetches, []);
  assert.deepEqual(b.errors, []);
  assert.deepEqual(next.errors, []);
  assert.equal(f.report.assets.succeeded.some(asset => asset.url.includes('/p/')), false);
  assert.deepEqual(f.liveCollectorCalls, []);
});

test('an enabled exported loader releases scripts once after Accept and a later page preserves Reject', async t => {
  const f = await consentExportFixture({ t, mode: 'enabled' });
  const b = await exportedBrowser({ fixture: f, t });
  await chooseExport({ browser: b, action: 'accept' });
  await until({ condition: () => exportExecutions(b).length === EXPORT_SCRIPTS.length, message: 'local Accept must release the copied declarations' });
  assert.deepEqual(exportExecutions(b), EXPORT_SCRIPTS);
  b.dom.window.jiniConsent!.open();
  await chooseExport({ browser: b, action: 'accept' });
  assert.deepEqual(exportExecutions(b), EXPORT_SCRIPTS, 'reopening and accepting cannot run a declaration twice');
  b.dom.window.jiniConsent!.open();
  await chooseExport({ browser: b, action: 'reject' });
  await until({ condition: () => b.errors.length === 1, message: 'withdrawing raw scripts must request reload' });
  assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  const next = await exportedBrowser({ fixture: f, t }, { jar: b.jar });
  assert.deepEqual(exportExecutions(next), [EXPORT_SCRIPTS[0]]);
  assert.equal(next.dom.window.jiniConsent!.get().action, 'reject');
  assert.equal(next.requests.some(url => EXPORT_SCRIPTS.slice(1).some(src => url === '/docs' + src)), false);
  assert.deepEqual(b.fetches, []);
  assert.deepEqual(next.fetches, []);
  assert.deepEqual(next.errors, []);
  assert.deepEqual(f.liveCollectorCalls, []);
});
