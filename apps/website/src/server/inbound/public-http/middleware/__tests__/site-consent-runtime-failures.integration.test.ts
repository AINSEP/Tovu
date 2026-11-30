/** Failure and race witnesses execute the installed bundles against Tovu's real receipt routes. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOMATIC, FORM_URL, OPTIONAL, ORIGIN, RELEASE_ORDER, clickChoice, consentRuntimeFixture,
  executions, openConsentBrowser, storedChoice, until,
} from './helpers/consent-runtime.fixture.js';

for (const failure of ['http', 'network', 'malformed'] as const) {
  test(`a ${failure} receipt failure withholds optional resources and retries the pending choice on the next page`, async t => {
    const f = await consentRuntimeFixture({ t });
    const b = await openConsentBrowser({ fixture: f, t }, { transport: ({ method }) => {
      if (method !== 'POST') return undefined;
      if (failure === 'network') throw new Error('fixture receipt transport unavailable');
      return failure === 'http' ? { status: 503, body: '{"error":"Your choice could not be saved. Try again."}' }
        : { status: 201, body: '{"id":"invalid"}' };
    } });
    b.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
    await until({ condition: () => b.responses.some(response => response.method === 'POST'), message: 'the failed receipt attempt must settle' });
    assert.equal(b.responses.find(response => response.method === 'POST')!.status, failure === 'network' ? null : failure === 'http' ? 503 : 201);
    assert.equal(storedChoice(b).q, 1);
    assert.equal(storedChoice(b).r, undefined);
    assert.deepEqual(executions(b), AUTOMATIC);
    assert.equal(b.resources.requests.includes(FORM_URL), false);
    assert.equal(b.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
    assert.equal(b.dom.window.document.getElementById('jini-consent')!.hidden, false);
    const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
    await until({ condition: () => storedChoice(next).r !== undefined && executions(next).length === AUTOMATIC.length + OPTIONAL.length,
      message: 'the next boot must retry the real receipt and release only after confirmation' });
    assert.equal(storedChoice(next).q, undefined);
    assert.deepEqual(executions(next), [...AUTOMATIC, ...RELEASE_ORDER]);
    assert.deepEqual(next.posts.map(post => post.status), [201]);
    const receipt = await f.receipt({ id: storedChoice(next).r! });
    assert.equal(receipt.action, 'accept');
    assert.deepEqual(receipt.choices, { necessary: true, functional: true, analytics: true, marketing: true });
    assert.deepEqual(b.errors, []);
    assert.deepEqual(next.errors, []);
  });
}

for (const failure of ['http', 'network', 'malformed'] as const) {
  test(`a ${failure} context failure leaves optional resources inert and a later healthy page can ask again`, async t => {
    const f = await consentRuntimeFixture({ t });
    const b = await openConsentBrowser({ fixture: f, t }, { boot: 'withheld', transport: ({ path }) => {
      assert.equal(path, '/_consent/context');
      if (failure === 'network') throw new Error('fixture context transport unavailable');
      return failure === 'http' ? { status: 503, body: '{"error":"Cookie preferences could not be loaded."}' }
        : { status: 200, body: '{"enabled":true,"policy":7,"regionMode":"auto"}' };
    } });
    await until({ condition: () => b.responses.length === 1, message: 'the unavailable context request must settle' });
    assert.equal(b.responses[0]!.status, failure === 'network' ? null : failure === 'http' ? 503 : 200);
    assert.equal(b.dom.window.jiniConsent, undefined);
    assert.deepEqual(executions(b), AUTOMATIC);
    assert.equal(b.resources.requests.includes(FORM_URL), false);
    assert.equal(b.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
    assert.deepEqual(b.requests, [{ path: '/_consent/context', method: 'GET' }]);
    assert.deepEqual(b.posts, []);
    assert.equal(b.dom.window.document.cookie, '', 'no choice may be fabricated without current context');
    const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
    assert.equal(next.dom.window.jiniConsent!.get().status, 'pending');
    await clickChoice({ browser: next, action: 'reject' });
    assert.deepEqual(executions(next), AUTOMATIC);
    assert.deepEqual(next.posts.map(post => post.status), [201]);
    assert.deepEqual(b.errors, []);
    assert.deepEqual(next.errors, []);
  });
}

test('a slow Accept response cannot overwrite a newer Reject in the same served document', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t }, { holdReceipt: true });
  b.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
  await until({ condition: () => b.posts.length === 1, message: 'Accept must reach the durable store before the next choice' });
  b.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="reject"]')!.click();
  await until({ condition: () => b.posts.length === 2, message: 'Reject must reach the durable store while Accept is still in flight' });
  assert.equal(storedChoice(b).a, 'reject');
  assert.equal(storedChoice(b).q, 1);
  assert.deepEqual(executions(b), AUTOMATIC);
  b.releaseReceipt();
  await until({ condition: () => storedChoice(b).r !== undefined && b.dom.window.document.getElementById('jini-consent')!.hidden,
    message: 'only the latest choice may become confirmed' });
  assert.equal(storedChoice(b).a, 'reject');
  assert.equal(b.dom.window.jiniConsent!.get().action, 'reject');
  assert.equal((await f.receipt({ id: storedChoice(b).r! })).action, 'reject');
  assert.deepEqual(executions(b), AUTOMATIC);
  assert.equal(b.resources.requests.includes(FORM_URL), false);
  assert.equal(b.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
  assert.deepEqual(b.errors, []);
});

test('a late Accept response adopts the newer confirmed Reject from another tab sharing the cookie jar', async t => {
  const f = await consentRuntimeFixture({ t });
  const first = await openConsentBrowser({ fixture: f, t }, { holdReceipt: true });
  const second = await openConsentBrowser({ fixture: f, t }, { jar: first.jar, page: '/other-page' });
  first.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
  await until({ condition: () => first.posts.length === 1, message: 'the first tab must have an in-flight Accept' });
  await clickChoice({ browser: second, action: 'reject' });
  const rejection = storedChoice(second);
  first.releaseReceipt();
  await until({ condition: () => first.dom.window.jiniConsent!.get().action === 'reject',
    message: 'the first tab must adopt the shared newer choice before confirming its stale grant' });
  assert.deepEqual(storedChoice(first), rejection);
  assert.equal((await f.receipt({ id: rejection.r! })).action, 'reject');
  for (const browser of [first, second]) {
    assert.deepEqual(executions(browser), AUTOMATIC);
    assert.equal(browser.resources.requests.includes(FORM_URL), false);
    assert.equal(browser.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
    assert.deepEqual(browser.errors, []);
  }
});

test('pageshow adopts another tab withdrawal and requests reload before a new page can release optional resources', async t => {
  const f = await consentRuntimeFixture({ t });
  const first = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: first, action: 'accept' });
  await until({ condition: () => executions(first).length === AUTOMATIC.length + OPTIONAL.length,
    message: 'the first tab must have live optional resources before withdrawal' });
  const second = await openConsentBrowser({ fixture: f, t }, { jar: first.jar, page: '/other-page' });
  await until({ condition: () => executions(second).length === AUTOMATIC.length + OPTIONAL.length,
    message: 'the second tab must inherit the confirmed grant' });
  second.dom.window.document.querySelector<HTMLAnchorElement>('a.jini-consent-settings[data-consent-open]')!.click();
  await clickChoice({ browser: second, action: 'reject' });
  const requestsBefore = [...first.resources.requests];
  first.dom.window.dispatchEvent(new first.dom.window.Event('pageshow'));
  await until({ condition: () => first.dom.window.jiniConsent!.get().action === 'reject' && first.errors.length > 0,
    message: 'pageshow must adopt the newer refusal and request a full reload' });
  assert.deepEqual(storedChoice(first), storedChoice(second));
  assert.deepEqual(first.resources.requests, requestsBefore, 'adopting a refusal must not start another optional resource');
  assert.equal(first.dom.window.document.querySelector('iframe[src]'), null);
  assert.equal(first.errors.length, 1);
  assert.match(first.errors[0]!.message, /Not implemented: navigation/);
  await until({ condition: () => second.errors.length > 0, message: 'the withdrawing tab must request its own reload' });
  assert.equal(second.errors.length, 1);
  assert.match(second.errors[0]!.message, /Not implemented: navigation/);
  const next = await openConsentBrowser({ fixture: f, t }, { jar: first.jar });
  assert.deepEqual(executions(next), AUTOMATIC);
  assert.equal(next.resources.requests.includes(FORM_URL), false);
  assert.equal(next.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
  assert.deepEqual(next.posts, []);
  assert.deepEqual(next.errors, []);
});
