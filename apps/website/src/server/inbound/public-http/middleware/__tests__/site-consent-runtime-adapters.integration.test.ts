/** Live adapter contracts against the installed browser client; SDK effects are injected fakes. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { GrantInput } from '@jini-ai/cookie-consent';
import { adapterConsentBrowser } from './helpers/consent-adapter.fixture.js';
import { clickChoice, storedChoice, until } from './helpers/consent-runtime.fixture.js';

test('a served analytics adapter waits for durable confirmation and cleans only its storage on withdrawal', async t => {
  const b = await adapterConsentBrowser({ t }, { holdReceipt: true });
  const { document, localStorage, jiniConsent } = b.dom.window;
  const signals: AbortSignal[] = [];
  let grants = 0;
  let revoked = 0;
  document.cookie = 'site_theme=dark; Path=/';
  localStorage.setItem('site_theme', 'dark');
  jiniConsent!.plugins.registerPlugin({ id: 'sdk-fixture', kind: 'consent-adapter', category: 'analytics',
    storage: { cookies: ['sdk_'], local: ['sdk_'] },
    grant: ({ signal: current }: GrantInput<unknown>, _optional = {}) => {
      grants++;
      signals.push(current);
      document.cookie = 'sdk_id=visitor; Path=/';
      localStorage.setItem('sdk_id', 'visitor');
      return { revoke: () => { revoked++; return true; } };
    },
  });
  assert.equal(grants, 0);
  document.querySelector<HTMLButtonElement>('[data-consent-action="accept"]')!.click();
  await until({ condition: () => b.posts.length === 1, message: 'the receipt must be durable while its response remains withheld' });
  assert.equal(grants, 0, 'a pending grant cannot start the SDK');
  b.releaseReceipt();
  await until({ condition: () => grants === 1, message: 'a confirmed analytics grant must start the adapter' });
  assert.equal(signals[0]!.aborted, false);
  assert.match(document.cookie, /sdk_id=visitor/);
  assert.equal(localStorage.getItem('sdk_id'), 'visitor');
  jiniConsent!.open();
  await clickChoice({ browser: b, action: 'reject' });
  await until({ condition: () => revoked === 1 && localStorage.getItem('sdk_id') === null,
    message: 'withdrawal must abort, revoke and purge the adapter storage' });
  assert.equal(signals[0]!.aborted, true);
  assert.doesNotMatch(document.cookie, /sdk_id=/);
  assert.match(document.cookie, /site_theme=dark/);
  assert.equal(localStorage.getItem('site_theme'), 'dark');
  assert.deepEqual(b.errors, [], 'a fully revocable adapter needs no full-page reload');
});

test('a served adapter aborts before a failed denial receipt and can start a fresh generation after regrant', async t => {
  let failReceipt = false;
  const b = await adapterConsentBrowser({ t }, { transport: ({ method }) => failReceipt && method === 'POST'
    ? { status: 503, body: '{"error":"Your choice could not be saved. Try again."}' } : undefined });
  const api = b.dom.window.jiniConsent!;
  const signals: AbortSignal[] = [];
  let revoked = 0;
  const detach = api.plugins.registerPlugin({ id: 'sdk-fixture', kind: 'consent-adapter', category: 'analytics',
    grant: ({ signal }: GrantInput<unknown>, _optional = {}) => { signals.push(signal); return { revoke: () => { revoked++; return true; } }; },
  });
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => signals.length === 1, message: 'the SDK must be live before withdrawal' });
  failReceipt = true;
  api.open();
  b.dom.window.document.querySelector<HTMLButtonElement>('[data-consent-action="reject"]')!.click();
  assert.equal(signals[0]!.aborted, true, 'local withdrawal must abort before its receipt request settles');
  await until({ condition: () => revoked === 1 && b.responses.filter(response => response.method === 'POST').length === 2,
    message: 'cleanup and the failed denial attempt must both settle' });
  assert.equal(b.responses.at(-1)!.status, 503);
  assert.equal(storedChoice(b).q, 1);
  assert.equal(api.get().allowed.analytics, false);
  failReceipt = false;
  api.open();
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => signals.length === 2, message: 'a later confirmed choice must create a fresh adapter generation' });
  assert.equal(signals[0]!.aborted, true);
  assert.equal(signals[1]!.aborted, false);
  detach();
  assert.equal(signals[1]!.aborted, true);
  await until({ condition: () => revoked === 2, message: 'removing a granted adapter must revoke that generation' });
  assert.equal(api.get().allowed.analytics, true, 'removing a provider does not invent a visitor choice');
  assert.deepEqual(b.errors, []);
});

test('withdrawal during a served adapter grant aborts immediately and revokes its late result without delaying denial', async t => {
  const b = await adapterConsentBrowser({ t });
  const api = b.dom.window.jiniConsent!;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(release);
  const signals: AbortSignal[] = [];
  let revoked = 0;
  api.plugins.registerPlugin({ id: 'slow-sdk', kind: 'consent-adapter', category: 'analytics',
    grant: async ({ signal: current }: GrantInput<unknown>, _optional = {}) => {
      signals.push(current);
      await gate;
      return { revoke: () => { revoked++; return true; } };
    },
  });
  await clickChoice({ browser: b, action: 'accept' });
  await until({ condition: () => signals.length === 1, message: 'the SDK grant must be in flight' });
  api.open();
  await clickChoice({ browser: b, action: 'reject' });
  assert.equal(signals[0]!.aborted, true);
  assert.equal(revoked, 0, 'the SDK result is deliberately still in flight');
  assert.equal(storedChoice(b).a, 'reject');
  assert.ok(storedChoice(b).r, 'the denial receipt must complete without waiting for SDK cleanup');
  assert.equal(api.get().allowed.analytics, false);
  release();
  await until({ condition: () => revoked === 1, message: 'an SDK result arriving after withdrawal must still be revoked' });
  assert.equal(api.get().allowed.analytics, false);
  assert.deepEqual(b.errors, []);
});

for (const clean of [false, 'throws'] as const) {
  test(`a served adapter whose revoke ${clean === false ? 'returns false' : 'throws'} requests reload after denial is persisted`, async t => {
    const b = await adapterConsentBrowser({ t });
    const api = b.dom.window.jiniConsent!;
    const signals: AbortSignal[] = [];
    const choicesAtRevoke: string[] = [];
    api.plugins.registerPlugin({ id: 'dirty-sdk', kind: 'consent-adapter', category: 'analytics',
      grant: ({ signal: current }: GrantInput<unknown>, _optional = {}) => {
        signals.push(current);
        return { revoke: () => {
          choicesAtRevoke.push(storedChoice(b).a);
          if (clean === 'throws') throw new Error('fixture SDK cannot clean its session');
          return false;
        } };
      },
    });
    await clickChoice({ browser: b, action: 'accept' });
    await until({ condition: () => signals.length === 1, message: 'the SDK must be active before denial' });
    api.open();
    await clickChoice({ browser: b, action: 'reject' });
    await until({ condition: () => b.errors.length > 0, message: 'uncertain SDK cleanup must request a full reload' });
    assert.equal(signals[0]!.aborted, true);
    assert.deepEqual(choicesAtRevoke, ['reject']);
    assert.equal(api.get().allowed.analytics, false);
    assert.equal(b.errors.length, 1);
    assert.match(b.errors[0]!.message, /Not implemented: navigation/);
  });
}
