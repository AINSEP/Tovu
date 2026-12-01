import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedOriginsFor } from '../types.js';

test('allowed origins normalize the base URL and deduplicate hosts without mutating the saved allowlist', () => {
  const record = Object.freeze({
    baseUrl: 'https://API.example.test:443/v1/items?view=all#top',
    additionalHosts: Object.freeze(['https://logs.example.test', 'https://api.example.test', 'https://logs.example.test', 'https://files.example.test:8443']),
  });
  assert.deepEqual(allowedOriginsFor(record), [
    'https://api.example.test', 'https://logs.example.test', 'https://files.example.test:8443',
  ]);
  assert.deepEqual(record.additionalHosts, ['https://logs.example.test', 'https://api.example.test', 'https://logs.example.test', 'https://files.example.test:8443']);
  assert.equal(record.baseUrl, 'https://API.example.test:443/v1/items?view=all#top');
});

test('a credential with no additional hosts allows only its own origin including a non-default port', () => {
  assert.deepEqual(allowedOriginsFor({ baseUrl: 'https://api.example.test:9443/v1', additionalHosts: [] }),
    ['https://api.example.test:9443']);
});

test('an invalid saved base URL fails closed instead of returning only the additional hosts', () => {
  assert.throws(() => allowedOriginsFor({ baseUrl: 'not a URL', additionalHosts: ['https://logs.example.test'] }),
    error => error instanceof TypeError && error.message === 'Invalid URL');
});
