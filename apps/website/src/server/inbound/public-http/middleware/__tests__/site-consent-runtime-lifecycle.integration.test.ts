/** Lifecycle boundaries use served npm bundles, current publication and real receipt files. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import {
  AUTOMATIC, FORM_URL, OPTIONAL, ORIGIN, consentRuntimeFixture, executions,
  openConsentBrowser, storedChoice, until, clickChoice,
} from './helpers/consent-runtime.fixture.js';

const NONE = { functional: false, analytics: false, marketing: false };
type Browser = Awaited<ReturnType<typeof openConsentBrowser>>;

function assertInert({ browser }: { browser: Browser }, _optional = {}): void {
  assert.deepEqual(executions(browser), AUTOMATIC);
  assert.equal(browser.resources.requests.includes(FORM_URL), false);
  assert.equal(browser.resources.requests.some(url => OPTIONAL.some(src => url === ORIGIN + src)), false);
  assert.equal(browser.dom.window.document.querySelector('iframe[src]'), null);
}

for (const failure of ['http', 'network', 'malformed'] as const) {
  for (const action of ['reject', 'save'] as const) {
    test(`a ${failure} ${action} receipt failure preserves the choice and retries only its categories on the next page`, async t => {
      const f = await consentRuntimeFixture({ t });
      const b = await openConsentBrowser({ fixture: f, t }, { transport: ({ method }) => {
        if (method !== 'POST') return undefined;
        if (failure === 'network') throw new Error('fixture receipt transport unavailable');
        return failure === 'http' ? { status: 503, body: '{"error":"Your choice could not be saved. Try again."}' }
          : { status: 201, body: '{"id":"invalid"}' };
      } });
      const choices = { ...NONE, analytics: action === 'save' };
      const input = b.dom.window.document.querySelector<HTMLInputElement>('input[name="analytics"]')!;
      input.checked = choices.analytics;
      b.dom.window.document.querySelector<HTMLButtonElement>(`[data-consent-action="${action}"]`)!.click();
      await until({ condition: () => b.responses.some(response => response.method === 'POST'),
        message: 'the failed choice attempt must settle before inspecting pending evidence' });
      const pending = storedChoice(b);
      assert.equal(pending.a, action);
      assert.deepEqual(pending.c, choices);
      assert.equal(pending.q, 1);
      assert.equal(pending.r, undefined);
      assert.deepEqual({ ...b.dom.window.jiniConsent!.get().allowed }, { necessary: true, ...NONE });
      assertInert({ browser: b });
      const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page', holdReceipt: true });
      await until({ condition: () => next.posts.length === 1, message: 'a pending refusal or partial grant must retry without another click' });
      assert.equal(next.posts[0]!.body.action, action);
      assert.deepEqual(next.posts[0]!.body.choices, choices);
      assertInert({ browser: next });
      next.releaseReceipt();
      const expected = action === 'save' ? [...AUTOMATIC, OPTIONAL[1]!] : AUTOMATIC;
      await until({ condition: () => storedChoice(next).r !== undefined && executions(next).length === expected.length,
        message: 'only the confirmed partial grant may release its script' });
      assert.deepEqual(executions(next), expected);
      assert.deepEqual(next.resources.requests.filter(url => OPTIONAL.some(src => url === ORIGIN + src)),
        action === 'save' ? [ORIGIN + OPTIONAL[1]!] : []);
      assert.equal(storedChoice(next).q, undefined);
      assert.deepEqual((await f.receipt({ id: storedChoice(next).r! })).choices, { necessary: true, ...choices });
      assert.equal(next.resources.requests.includes(FORM_URL), false);
      assert.deepEqual(next.posts.map(post => post.status), [201]);
      assert.deepEqual(b.errors, []);
      assert.deepEqual(next.errors, []);
    });
  }
}

test('cached enabled HTML stays inert when the current published context has been disabled', async t => {
  const f = await consentRuntimeFixture({ t });
  const cached = await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/' });
  assert.equal(cached.status, 200);
  const head = await f.store.read({});
  const draft = await f.service.saveDraft({ principalId: 'owner', config: { ...f.config, enabled: false }, expectedDraftId: head.draft?.id ?? null });
  await f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: head.published!.id });
  await f.deps.cookieConsent!.refresh!();
  const context = await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/_consent/context' });
  assert.equal(context.status, 200);
  assert.equal(JSON.parse(context.body).enabled, false);
  const b = await openConsentBrowser({ fixture: f, t }, { html: cached.body, boot: 'withheld' });
  await until({ condition: () => b.responses.length === 1, message: 'the cached document must read the current disabled context' });
  assert.equal(b.dom.window.jiniConsent, undefined);
  assertInert({ browser: b });
  assert.deepEqual(b.posts, []);
  assert.equal(b.dom.window.document.cookie, '');
  assert.deepEqual(b.errors, []);
});

test('cached HTML with an older policy requests reload without installing or granting against the changed context', async t => {
  const f = await consentRuntimeFixture({ t });
  const accepted = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: accepted, action: 'accept' });
  const choice = storedChoice(accepted);
  const cached = await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/' });
  assert.equal(cached.status, 200);
  const head = await f.store.read({});
  const draft = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: head.draft?.id ?? null });
  await f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: head.published!.id });
  await f.deps.cookieConsent!.refresh!();
  const b = await openConsentBrowser({ fixture: f, t }, { html: cached.body, jar: accepted.jar, boot: 'withheld' });
  await until({ condition: () => b.errors.length > 0, message: 'a stale document must request revalidation instead of accepting outdated copy' });
  assert.equal(b.dom.window.jiniConsent, undefined);
  assertInert({ browser: b });
  assert.deepEqual(storedChoice(b), choice, 'stale markup cannot replace the saved choice');
  assert.deepEqual(b.posts, []);
  assert.equal(b.errors.length, 1);
  assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  assert.equal(next.dom.window.jiniConsent!.get().status, 'pending');
  assert.equal(next.dom.window.jiniConsent!.get().policy, `${f.config.policyVersion}:${draft.revision.id}`);
  assertInert({ browser: next });
  await clickChoice({ browser: next, action: 'reject' });
  assert.equal(storedChoice(next).p, `${f.config.policyVersion}:${draft.revision.id}`);
  assert.deepEqual(next.errors, []);
});

test('a missing context response leaves an existing grant inert until a healthy page can revalidate it', async t => {
  const f = await consentRuntimeFixture({ t });
  const accepted = await openConsentBrowser({ fixture: f, t });
  await clickChoice({ browser: accepted, action: 'accept' });
  const choice = storedChoice(accepted);
  const b = await openConsentBrowser({ fixture: f, t }, { jar: accepted.jar, boot: 'withheld',
    transport: ({ path }) => path === '/_consent/context' ? { status: 404, body: 'Not found' } : undefined });
  await until({ condition: () => b.responses.length === 1, message: 'the missing context must settle' });
  assert.equal(b.responses[0]!.status, 404);
  assert.equal(b.dom.window.jiniConsent, undefined);
  assertInert({ browser: b });
  assert.deepEqual(storedChoice(b), choice);
  assert.deepEqual(b.posts, []);
  const next = await openConsentBrowser({ fixture: f, t }, { jar: b.jar, page: '/other-page' });
  await until({ condition: () => executions(next).length === AUTOMATIC.length + OPTIONAL.length,
    message: 'the healthy context must restore only the previously confirmed grant' });
  assert.deepEqual(storedChoice(next), choice);
  assert.deepEqual(next.posts, []);
  assert.deepEqual(b.errors, []);
  assert.deepEqual(next.errors, []);
});
