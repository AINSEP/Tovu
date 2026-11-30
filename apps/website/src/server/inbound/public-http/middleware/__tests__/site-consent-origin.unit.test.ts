import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request } from 'express';
import { resolveSiteConsentOrigin } from '../site-consent.js';

const CONFIGURED = 'http://localhost:3000';

function configureOrigin({ t, origin }: { t: test.TestContext; origin: string }, _optional = {}): void {
  const previous = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = previous;
  });
}

function requestWithHost({ host }: { host: string }, _optional = {}): Request {
  return { headers: { 'x-forwarded-host': 'localhost:4000' }, protocol: 'http',
    get: (name: string) => name === 'host' ? host : undefined } as unknown as Request;
}

for (const host of [
  'localhost:4000/path', 'localhost:4000/', 'localhost:4000?query', 'localhost:4000#fragment',
  'user@localhost:4000', 'user:password@localhost:4000', 'localhost:4000\\path',
  'localhost:4000\t', '\nlocalhost:4000', 'local\thost:4000',
]) {
  test(`consent origin retains configured origin for malformed Host ${JSON.stringify(host)}`, t => {
    configureOrigin({ t, origin: CONFIGURED });
    assert.equal(resolveSiteConsentOrigin({ request: requestWithHost({ host }) }), CONFIGURED);
  });
}

for (const [host, expected] of [
  ['localhost:4000', 'http://localhost:4000'],
  ['127.0.0.1:4000', 'http://127.0.0.1:4000'],
  ['[::1]:4000', 'http://[::1]:4000'],
  ['attacker.example', CONFIGURED],
  ['local host:4000', CONFIGURED],
] as const) {
  test(`consent origin preserves local authority policy for ${host}`, t => {
    configureOrigin({ t, origin: CONFIGURED });
    assert.equal(resolveSiteConsentOrigin({ request: requestWithHost({ host }) }), expected);
  });
}

test('consent origin never replaces a configured public origin with a local Host', t => {
  configureOrigin({ t, origin: 'https://site.example' });
  assert.equal(resolveSiteConsentOrigin({ request: requestWithHost({ host: 'localhost:4000' }) }), 'https://site.example');
});

test('consent origin still reports invalid configuration before consulting Host', t => {
  configureOrigin({ t, origin: 'not a URL' });
  assert.throws(() => resolveSiteConsentOrigin({ request: requestWithHost({ host: 'localhost:4000/path' }) }), TypeError);
});
