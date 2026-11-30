/** Follow disk declarations and durable plugin activation through the served browser bundles. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOMATIC, ORIGIN, clickChoice, executions, openConsentBrowser, storedChoice, until,
} from './helpers/consent-runtime.fixture.js';
import { manifestConsentFixture, PLUGIN_SCRIPT, THEME_SCRIPT } from './helpers/consent-manifests.fixture.js';

test('an authored discovered theme with an inactive plugin releases only its own functional declaration', async t => {
  const f = await manifestConsentFixture({ t });
  assert.equal(await f.pluginEnabled({}), false);
  assert.deepEqual(await f.deps.cookieConsent!.scriptDeclarations!(), { scripts: [], problems: [] });
  const b = await openConsentBrowser({ fixture: f, t }, { page: '/authored' });
  assert.deepEqual(executions(b), AUTOMATIC);
  assert.equal(b.resources.requests.includes(ORIGIN + THEME_SCRIPT), false);
  assert.equal(b.resources.requests.includes(ORIGIN + PLUGIN_SCRIPT), false);
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => executions(b).length === AUTOMATIC.length + 1,
    message: 'Accept must release the discovered theme script' });
  assert.deepEqual(executions(b), [...AUTOMATIC, THEME_SCRIPT]);
  assert.equal(b.resources.requests.includes(ORIGIN + PLUGIN_SCRIPT), false, 'a visitor grant cannot activate an owner-disabled plugin');
  assert.deepEqual((await f.receipt({ id: storedChoice(b).r! })).choices,
    { necessary: true, functional: true, analytics: true, marketing: true });
  assert.deepEqual(b.errors, []);
});

for (const scenario of [
  { action: 'reject', choices: undefined, expected: [] },
  { action: 'save', choices: { functional: false, analytics: true, marketing: false }, expected: [PLUGIN_SCRIPT] },
  { action: 'accept', choices: undefined, expected: [THEME_SCRIPT, PLUGIN_SCRIPT] },
] as const) {
  test(`an active installed plugin and discovered theme honor ${scenario.action} category choices`, async t => {
    const f = await manifestConsentFixture({ t });
    await f.setPluginEnabled({ enabled: true });
    await f.refreshDeclarations({});
    assert.equal(await f.pluginEnabled({}), true);
    assert.deepEqual(await f.deps.cookieConsent!.scriptDeclarations!(),
      { scripts: [{ src: PLUGIN_SCRIPT, consent: ['analytics'] }], problems: [] });
    const b = await openConsentBrowser({ fixture: f, t }, { page: '/authored' });
    assert.deepEqual(executions(b), AUTOMATIC);
    assert.equal(b.resources.requests.includes(ORIGIN + THEME_SCRIPT), false);
    assert.equal(b.resources.requests.includes(ORIGIN + PLUGIN_SCRIPT), false);
    await clickChoice({ browser: b, action: scenario.action, choices: scenario.choices });
    await until({ condition: () => executions(b).length === AUTOMATIC.length + scenario.expected.length,
      message: 'the installed declarations must settle after the confirmed choice' });
    assert.deepEqual(executions(b), [...AUTOMATIC, ...scenario.expected]);
    for (const src of [THEME_SCRIPT, PLUGIN_SCRIPT]) {
      assert.equal(b.resources.requests.filter(url => url === ORIGIN + src).length,
        scenario.expected.some(expected => expected === src) ? 1 : 0);
    }
    const receipt = await f.receipt({ id: storedChoice(b).r! });
    assert.equal(receipt.action, scenario.action);
    assert.deepEqual({ ...b.dom.window.jiniConsent!.get().allowed }, receipt.choices);
    assert.deepEqual(b.errors, []);
  });
}

test('disabling an installed plugin removes its declaration from the authored loader after refresh', async t => {
  const f = await manifestConsentFixture({ t });
  await f.setPluginEnabled({ enabled: true });
  await f.refreshDeclarations({});
  const b = await openConsentBrowser({ fixture: f, t }, { page: '/authored' });
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => executions(b).includes(PLUGIN_SCRIPT), message: 'the enabled plugin must execute as a positive control' });
  await f.setPluginEnabled({ enabled: false });
  await f.refreshDeclarations({});
  assert.equal(await f.pluginEnabled({}), false);
  assert.deepEqual(await f.deps.cookieConsent!.scriptDeclarations!(), { scripts: [], problems: [] });
  const next = await openConsentBrowser({ fixture: f, t }, { page: '/authored', jar: b.jar });
  await until({ condition: () => executions(next).includes(THEME_SCRIPT), message: 'the visitor grant must still release the active theme' });
  assert.deepEqual(executions(next), [...AUTOMATIC, THEME_SCRIPT]);
  assert.equal(next.resources.requests.includes(ORIGIN + PLUGIN_SCRIPT), false);
  assert.equal(next.dom.window.jiniConsent!.get().action, 'accept');
  assert.deepEqual(next.posts, [], 'an owner plugin toggle does not forge a new visitor choice');
  assert.deepEqual(b.errors, []);
  assert.deepEqual(next.errors, []);
});

test('withdrawal of discovered theme and installed plugin scripts requests reload and keeps the next authored page inert', async t => {
  const f = await manifestConsentFixture({ t });
  await f.setPluginEnabled({ enabled: true });
  await f.refreshDeclarations({});
  const b = await openConsentBrowser({ fixture: f, t }, { page: '/authored' });
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => executions(b).length === AUTOMATIC.length + 2, message: 'both discovered optional scripts must execute' });
  const accepted = storedChoice(b);
  b.dom.window.document.querySelector<HTMLAnchorElement>('a.jini-consent-settings[data-consent-open]')!.click();
  await clickChoice({ browser: b, action: 'reject' });
  assert.equal(b.posts[1]!.body.previousId, accepted.r);
  await until({ condition: () => b.errors.length > 0, message: 'raw scripts require a full reload on withdrawal' });
  assert.equal(b.errors.length, 1);
  assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  const next = await openConsentBrowser({ fixture: f, t }, { page: '/authored', jar: b.jar });
  assert.deepEqual(executions(next), AUTOMATIC);
  assert.equal(next.resources.requests.includes(ORIGIN + THEME_SCRIPT), false);
  assert.equal(next.resources.requests.includes(ORIGIN + PLUGIN_SCRIPT), false);
  assert.equal(next.dom.window.jiniConsent!.get().action, 'reject');
  assert.deepEqual(next.posts, []);
  assert.deepEqual(next.errors, []);
});
