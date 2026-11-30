/** Exercise installed browser assets through Tovu, rather than replacing its client with a comment.
 * Resource/transport effects stay in-process; real-browser networking and layout remain cloud checks. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request } from 'express';
import type { Flags } from '@jini-ai/cookie-consent';
import { readSiteVisitorConsent, siteReceiptAllowsAnalytics } from '../site-cookie-consent.js';
import {
  AUTOMATIC, FORM_URL, OPTIONAL, ORIGIN, RELEASE_ORDER, clickChoice, consentRuntimeFixture, executions,
  openConsentBrowser, storedChoice, until,
} from './helpers/consent-runtime.fixture.js';

const ALL: Flags = { functional: true, analytics: true, marketing: true };
const NONE: Flags = { functional: false, analytics: false, marketing: false };

for (const scenario of [
  { label: 'Accept', action: 'accept', allowed: ALL },
  { label: 'Reject', action: 'reject', allowed: NONE },
  { label: 'Save functional only', action: 'save', picked: { ...NONE, functional: true }, allowed: { ...NONE, functional: true } },
  { label: 'Save analytics only', action: 'save', picked: { ...NONE, analytics: true }, allowed: { ...NONE, analytics: true } },
  { label: 'Do Not Sell', action: 'do-not-sell', picked: ALL, allowed: { ...NONE, functional: true } },
  { label: 'Accept under GPC', action: 'accept', signal: 'gpc', allowed: { ...NONE, functional: true } },
  { label: 'Accept under DNT', action: 'accept', signal: 'dnt', allowed: { ...NONE, functional: true } },
] as const) {
  test(`served consent runtime: ${scenario.label} releases only permitted theme/plugin/comment scripts and provider frames`, async t => {
    const f = await consentRuntimeFixture({ t });
    const signal = 'signal' in scenario ? scenario.signal : undefined;
    const b = await openConsentBrowser({ fixture: f, t }, { signal });
    assert.deepEqual(executions(b), AUTOMATIC, 'necessary and automatic scripts work before a choice');
    assert.equal(b.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
    assert.equal(b.resources.requests.includes(FORM_URL), false, 'the form provider receives no pre-choice request');
    assert.equal(b.dom.window.document.querySelector('iframe[src]'), null);
    assert.match(b.dom.window.document.querySelector('[data-form-embed-fallback]')!.textContent!, /Open the contact form/);
    assert.deepEqual(b.posts, [], 'viewing a page is not a receipt choice');
    assert.deepEqual(b.requests, [{ path: '/_consent/context', method: 'GET' }]);
    await clickChoice({ browser: b, action: scenario.action, choices: 'picked' in scenario ? scenario.picked : undefined });
    const expected = RELEASE_ORDER.filter((_src, index) => scenario.allowed[(['functional', 'marketing', 'analytics'] as const)[index]!]);
    await until({ condition: () => executions(b).length === AUTOMATIC.length + expected.length,
      message: `${scenario.label} must finish the allowed declared scripts` });
    assert.deepEqual(executions(b), [...AUTOMATIC, ...expected], 'scripts preserve declared order and execute once');
    assert.deepEqual(b.resources.requests.filter(url => OPTIONAL.some(src => url === ORIGIN + src)), expected.map(src => ORIGIN + src));
    assert.equal(b.dom.window.document.querySelector('iframe')?.getAttribute('src'), scenario.allowed.functional ? FORM_URL : null);
    assert.equal(b.resources.requests.filter(url => url === FORM_URL).length, scenario.allowed.functional ? 1 : 0);
    const stored = storedChoice(b);
    assert.equal(stored.p, f.policy);
    const receipt = await f.receipt({ id: stored.r! });
    assert.equal(receipt.action, scenario.action);
    assert.equal(receipt.policyVersion, f.policy);
    assert.equal(receipt.gpc, Boolean(signal));
    assert.deepEqual(receipt.choices, { necessary: true, ...scenario.allowed });
    assert.deepEqual({ ...b.dom.window.jiniConsent!.get().allowed }, receipt.choices);
    assert.deepEqual(b.posts.map(post => post.status), [201], 'the actual banner posts to the real host receipt route');
    assert.deepEqual(b.requests, [{ path: '/_consent/context', method: 'GET' }, { path: '/_consent', method: 'POST' }]);
    assert.deepEqual(b.errors, [], 'served assets must execute without DOM/resource errors');
  });
}

test('served Accept withholds optional scripts and provider requests until its durable receipt response arrives', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t }, { holdReceipt: true });
  b.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
  await until({ condition: () => b.posts.length === 1, message: 'Accept must reach the host receipt store' });
  assert.equal(b.posts[0]!.status, 201, 'the host has saved evidence, but its response is still in flight');
  assert.equal(storedChoice(b).q, 1);
  assert.equal(storedChoice(b).r, undefined);
  assert.deepEqual(executions(b), AUTOMATIC);
  assert.equal(b.resources.requests.includes(FORM_URL), false);
  assert.equal(b.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
  assert.equal(b.dom.window.document.getElementById('jini-consent')!.hidden, false);
  b.releaseReceipt();
  await until({ condition: () => executions(b).length === AUTOMATIC.length + OPTIONAL.length,
    message: 'the confirmed grant must release all declared scripts' });
  assert.ok(storedChoice(b).r);
  assert.equal(storedChoice(b).q, undefined);
  assert.deepEqual(executions(b), [...AUTOMATIC, ...RELEASE_ORDER]);
  assert.equal(b.resources.requests.filter(url => url === FORM_URL).length, 1);
  assert.deepEqual(b.errors, []);
});

test('served preferences link reopens, rejection retires the accepted receipt, and another page retains denial', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => executions(b).length === AUTOMATIC.length + OPTIONAL.length, message: 'Accept must execute its declared scripts' });
  const accepted = storedChoice(b);
  const proof = { receiptId: accepted.r!, policyVersion: f.policy };
  assert.equal(await siteReceiptAllowsAnalytics({ deps: f.deps, proof }), true);
  b.dom.window.document.querySelector<HTMLAnchorElement>('a.jini-consent-settings[data-consent-open]')!.click();
  assert.equal(b.dom.window.document.getElementById('jini-consent')!.hidden, false);
  assert.equal(b.dom.window.document.querySelector<HTMLInputElement>('input[name="analytics"]')!.checked, true);
  await clickChoice({ browser: b, action: 'reject' });
  assert.equal(b.posts[1]!.body.previousId, accepted.r, 'the changed choice must retire its predecessor');
  assert.equal(await siteReceiptAllowsAnalytics({ deps: f.deps, proof }), false);
  assert.equal(b.dom.window.document.querySelector('iframe[src]'), null, 'withdrawal unloads the running provider frame before reload');
  // jsdom reports the requested full reload instead of navigating; the next DOM models that new document.
  assert.equal(b.errors.length, 1);
  assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  assert.equal(next.dom.window.jiniConsent!.get().action, 'reject');
  assert.deepEqual(executions(next), AUTOMATIC);
  assert.equal(next.dom.window.document.getElementById('jini-consent')!.hidden, true);
  assert.equal(next.resources.requests.includes(FORM_URL), false);
  assert.deepEqual(next.posts, [], 'reloading a confirmed refusal needs no new receipt');
  assert.deepEqual(next.errors, []);
});

test('served preferences Save can grant one category after Reject without releasing the others or duplicating scripts', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: b, action: 'reject' });
  b.dom.window.document.querySelector<HTMLAnchorElement>('a.jini-consent-settings[data-consent-open]')!.click();
  await clickChoice({ browser: b, action: 'save', choices: { ...NONE, analytics: true } });
  await until({ condition: () => executions(b).length === AUTOMATIC.length + 1, message: 'Save must release analytics only' });
  assert.deepEqual(executions(b), [...AUTOMATIC, OPTIONAL[1]]);
  assert.equal(b.resources.requests.includes(FORM_URL), false);
  b.dom.window.document.querySelector<HTMLAnchorElement>('a.jini-consent-settings[data-consent-open]')!.click();
  await clickChoice({ browser: b, action: 'save', choices: { ...NONE, analytics: true } });
  assert.deepEqual(executions(b), [...AUTOMATIC, OPTIONAL[1]], 'saving the same grant must not execute a script twice');
  const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  await until({ condition: () => executions(next).length === AUTOMATIC.length + 1, message: 'a new page must honor the stored category grant' });
  assert.deepEqual(executions(next), [...AUTOMATIC, OPTIONAL[1]]);
  assert.deepEqual(next.posts, []);
  // Changing a settled choice requests a reload; jsdom records it instead of navigating.
  // The next document above proves the persisted grant survives that reload.
  assert.equal(b.errors.length, 1);
  assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  assert.deepEqual(next.errors, []);
});

test('browser choices and detached receipts share the inclusive 180-day limit and expire one millisecond later', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: b, action: 'accept' });
  const proof = { receiptId: storedChoice(b).r!, policyVersion: f.policy };
  f.advance({ ms: 180 * 86_400_000 });
  const atBoundary = await openConsentBrowser({ fixture: f, t }, { jar: b.jar });
  assert.equal(atBoundary.dom.window.jiniConsent!.get().status, 'set');
  assert.equal(await siteReceiptAllowsAnalytics({ deps: f.deps, proof }), true);
  f.advance({ ms: 1 });
  const expired = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  assert.equal(expired.dom.window.jiniConsent!.get().status, 'pending');
  assert.equal(expired.dom.window.document.getElementById('jini-consent')!.hidden, false);
  assert.deepEqual(executions(expired), AUTOMATIC);
  assert.equal(expired.resources.requests.includes(FORM_URL), false);
  assert.equal(await siteReceiptAllowsAnalytics({ deps: f.deps, proof }), false);
  const req = { get: (name: string) => name === 'cookie' ? expired.dom.window.document.cookie : undefined } as unknown as Request;
  assert.equal((await readSiteVisitorConsent({ deps: f.deps, req })).status, 'pending');
  assert.deepEqual(expired.errors, []);
});

test('a new publication re-prompts the served runtime and invalidates detached receipts even with the same owner version', async t => {
  const f = await consentRuntimeFixture({ t });
  const b = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: b, action: 'accept' });
  const proof = { receiptId: storedChoice(b).r!, policyVersion: f.policy };
  const head = await f.store.read({});
  const draft = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: head.draft?.id ?? null });
  await f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: head.published!.id });
  await f.deps.cookieConsent!.refresh!();
  const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  assert.equal(next.dom.window.jiniConsent!.get().policy, `${f.config.policyVersion}:${draft.revision.id}`);
  assert.notEqual(next.dom.window.jiniConsent!.get().policy, proof.policyVersion);
  assert.equal(next.dom.window.jiniConsent!.get().status, 'pending');
  assert.equal(next.dom.window.document.getElementById('jini-consent')!.hidden, false);
  assert.deepEqual(executions(next), AUTOMATIC);
  assert.equal(next.resources.requests.includes(FORM_URL), false);
  assert.equal(await siteReceiptAllowsAnalytics({ deps: f.deps, proof }), false);
  await clickChoice({ browser: next, action: 'accept' });
  assert.equal(storedChoice(next).p, `${f.config.policyVersion}:${draft.revision.id}`);
  assert.deepEqual(next.posts.map(post => post.status), [201]);
  assert.deepEqual(next.errors, []);
});
