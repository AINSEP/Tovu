/** @file Pins the host-owned `[consent]` console lines that `@jini-ai/cookie-consent/site/*` reports through
 * injected reporters: the package passes a plain message, the host adds the prefix and redaction. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError } from '@jini-ai/core';
import {
  consentPagePath, consentServiceHostPorts, consentToolHost,
  reportConsentFailure, reportConsentPluginFailure, TOVU_CONSENT_BANNER_MODE_REFUSAL,
} from '../../host-bindings.js';

const secret = () => new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET');

test('service failures warn with the [consent] prefix and a redacted cause', (t) => {
  const warnings: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
  reportConsentFailure({ message: 'The page could not be rendered; readiness remains unavailable.', error: secret() });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.length, 2);
  assert.equal(warnings[0]?.[0], '[consent] The page could not be rendered; readiness remains unavailable.');
  assert.match(String(warnings[0]?.[1]), /boom/);
  assert.doesNotMatch(String(warnings[0]?.[1]), /SECRETSECRETSECRETSECRET/);
});

test('plugin contribution failures log an error with the [consent] prefix and a redacted cause', (t) => {
  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  reportConsentPluginFailure({ message: 'browser bridges could not be loaded', error: secret() });
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.length, 2);
  assert.equal(errors[0]?.[0], '[consent] browser bridges could not be loaded');
  assert.match(String(errors[0]?.[1]), /boom/);
  assert.doesNotMatch(String(errors[0]?.[1]), /SECRETSECRETSECRETSECRET/);
});

for (const [path, expected] of [
  ['/', '/'],
  ['/privacy?lang=de#policy', '/privacy?lang=de'],
  ['/administer-survey', '/administer-survey'],
  ['/apiary', '/apiary'],
] as const) {
  test(`consent page binding preserves the public request target (${path})`, () => {
    assert.equal(consentPagePath({ path }), expected);
    assert.equal(consentServiceHostPorts.consentPagePath({ path }), expected);
  });
}

for (const path of [
  '/admin', '/admin/consent', '/api', '/api/admin', '/AdMiN', '/API',
  '/%61dmin', '/%61pi', '/../privacy', '/public/%2e%2e/privacy',
  'https://outside.example/privacy', '//outside.example/privacy',
  '/\\outside.example/privacy', '/privacy%0a', '/%ZZ',
]) {
  test(`consent service refuses a non-public request target (${path})`, () => {
    assert.throws(() => consentServiceHostPorts.consentPagePath({ path }), error => {
      assert.ok(error instanceof ToolInputError);
      assert.equal(error.message, 'Choose a local public page path without traversal, API paths, or an external URL.');
      return true;
    });
  });
}

test('service and tool bindings expose the actionable banner-mode refusal', () => {
  const expected = 'Choose the Tovu banner, your own banner, or none.';
  assert.equal(TOVU_CONSENT_BANNER_MODE_REFUSAL, expected);
  assert.equal(consentServiceHostPorts.bannerModeRefusal, expected);
  assert.equal(consentToolHost.bannerModeRefusal, expected);
});
