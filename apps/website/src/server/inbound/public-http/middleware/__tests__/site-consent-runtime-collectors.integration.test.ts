/** Receipt-backed collector admission and detached delivery through the actual host bindings. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureVisitorEvent } from '@jini-ai/analytics/site/visitor-analytics';
import { clickChoice, storedChoice, until } from './helpers/consent-runtime.fixture.js';
import { collectorConsentFixture, frozenRequest, deferredDelivery } from './helpers/consent-collector.fixture.js';

test('the mounted collector admits a confirmed analytics choice and refuses pending and withdrawn browser choices', async t => {
  const f = await collectorConsentFixture({ t }, { holdReceipt: true });
  assert.equal((await f.collect({})).status, 403);
  assert.deepEqual(f.deliveries, []);
  f.browser.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
  await until({ condition: () => f.browser.posts.length === 1, message: 'Accept must be stored before its response is released' });
  assert.equal(f.browser.posts[0]!.status, 201);
  assert.equal(storedChoice(f.browser).q, 1);
  assert.equal((await f.collect({})).status, 403, 'a pending cookie cannot invoke the collector');
  assert.deepEqual(f.deliveries, []);
  f.browser.releaseReceipt();
  await until({ condition: () => storedChoice(f.browser).r !== undefined, message: 'Accept must become confirmed' });
  const allowed = await f.collect({});
  assert.equal(allowed.status, 202);
  assert.equal(allowed.headers['cache-control'], 'private, no-store');
  assert.deepEqual(f.deliveries, [{ path: '/collect', body: '{"event":"page-view"}', analyticsLevel: 'full' }]);
  f.browser.dom.window.jiniConsent!.open();
  await clickChoice({ browser: f.browser, action: 'reject' });
  assert.equal((await f.collect({})).status, 403);
  assert.equal(f.deliveries.length, 1, 'withdrawal prevents subsequent collector invocations');
  assert.deepEqual(f.browser.errors, []);
});

for (const signal of ['gpc', 'dnt'] as const) {
  test(`the mounted full-analytics collector refuses ${signal} even with an earlier confirmed grant`, async t => {
    const f = await collectorConsentFixture({ t });
    await clickChoice({ browser: f.browser, action: 'accept' });
    assert.equal((await f.collect({})).status, 202, 'positive control must reach the handler');
    assert.equal((await f.collect({ headers: signal === 'gpc' ? { 'sec-gpc': '1' } : { dnt: '1' } })).status, 403);
    assert.equal(f.deliveries.length, 1);
    assert.deepEqual(f.browser.errors, []);
  });
}

test('the mounted collector refuses cross-origin posts and category-denied Save without calling the plugin', async t => {
  const f = await collectorConsentFixture({ t });
  await clickChoice({ browser: f.browser, action: 'accept' });
  assert.equal((await f.collect({ headers: { origin: 'https://other.example' } })).status, 403);
  assert.equal((await f.collect({ headers: { origin: '' } })).status, 403);
  assert.deepEqual(f.deliveries, []);
  assert.equal((await f.collect({})).status, 202);
  f.browser.dom.window.jiniConsent!.open();
  await clickChoice({ browser: f.browser, action: 'save', choices: { functional: true, analytics: false, marketing: true } });
  assert.equal((await f.collect({})).status, 403);
  assert.equal(f.deliveries.length, 1, 'functional/marketing permission cannot authorize analytics');
  assert.deepEqual(f.browser.errors, []);
});

for (const action of ['reject', 'save'] as const) {
  test(`a detached delivery waiting at the host gate is dropped after confirmed ${action} withdraws analytics`, async t => {
    const f = await collectorConsentFixture({ t });
    await clickChoice({ browser: f.browser, action: 'accept' });
    const request = frozenRequest({ cookie: f.browser.dom.window.document.cookie });
    const proof = await f.deps.visitorAnalyticsProof!({ request });
    assert.ok(proof);
    assert.equal(await f.deps.visitorAnalyticsDeliveryAllowed!({ proof }), true);
    await captureVisitorEvent({ deps: f.deps, request, name: 'before-withdrawal' });
    assert.deepEqual(f.captures, ['before-withdrawal'], 'the configured visitor tracker is a positive control');
    const queued = deferredDelivery({ deps: f.deps, t });
    const pending = captureVisitorEvent({ deps: queued.deps, request, name: 'waiting-at-delivery' });
    try {
      await until({ condition: () => queued.proofs.length === 1, message: 'capture must reach the host delivery gate' });
      assert.deepEqual(queued.proofs, [proof]);
      assert.deepEqual(f.captures, ['before-withdrawal'], 'the held delivery cannot reach the tracker yet');
      f.browser.dom.window.jiniConsent!.open();
      await clickChoice({ browser: f.browser, action, choices: action === 'save'
        ? { functional: true, analytics: false, marketing: true } : undefined });
      assert.equal(f.browser.posts[1]!.body.previousId, proof.receiptId);
      assert.equal(await f.deps.visitorAnalyticsDeliveryAllowed!({ proof }), false);
    } finally { queued.release(); await pending; }
    // The request keeps its original cookie: this must use receipt retirement, not the new browser cookie.
    await captureVisitorEvent({ deps: f.deps, request, name: 'future-stale-request' });
    assert.deepEqual(f.captures, ['before-withdrawal']);
    assert.deepEqual(f.browser.errors, []);
  });
}

test('a fresh grant permits new detached delivery without reviving a withdrawn receipt', async t => {
  const f = await collectorConsentFixture({ t });
  await clickChoice({ browser: f.browser, action: 'accept' });
  const oldRequest = frozenRequest({ cookie: f.browser.dom.window.document.cookie });
  const oldProof = await f.deps.visitorAnalyticsProof!({ request: oldRequest });
  assert.ok(oldProof);
  f.browser.dom.window.jiniConsent!.open();
  await clickChoice({ browser: f.browser, action: 'reject' });
  f.browser.dom.window.jiniConsent!.open();
  await clickChoice({ browser: f.browser, action: 'accept' });
  const request = frozenRequest({ cookie: f.browser.dom.window.document.cookie });
  const proof = await f.deps.visitorAnalyticsProof!({ request });
  assert.ok(proof);
  assert.notEqual(proof.receiptId, oldProof.receiptId);
  assert.equal(await f.deps.visitorAnalyticsDeliveryAllowed!({ proof: oldProof }), false);
  assert.equal(await f.deps.visitorAnalyticsDeliveryAllowed!({ proof }), true);
  await captureVisitorEvent({ deps: f.deps, request: oldRequest, name: 'old-generation' });
  await captureVisitorEvent({ deps: f.deps, request, name: 'new-generation' });
  assert.deepEqual(f.captures, ['new-generation']);
  assert.deepEqual(f.browser.errors, []);
});
