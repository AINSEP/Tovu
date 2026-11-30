import assert from 'node:assert/strict';
import test from 'node:test';
import { PROVIDER_CONTRACTS } from '../provider-contracts.js';

function analyticsContract(_required: Record<string, never>, _optional = {}) {
  const contract = PROVIDER_CONTRACTS.find(entry => entry.contract === 'product_analytics');
  assert.ok(contract, 'the host must validate product analytics before publishing a provider');
  return contract;
}

test('analytics admission requires capture and identify independently', () => {
  const contract = analyticsContract({});
  const valid = { capture() {}, identify() {} };
  assert.equal(contract.validate({ provider: valid }), undefined);
  for (const name of ['capture', 'identify']) {
    for (const value of [undefined, null, 'function', true, 0, {}, []]) {
      assert.equal(contract.validate({ provider: { ...valid, [name]: value } }), 'not a ProductAnalyticsPort', name);
    }
  }
});

for (const name of ['captureAiGeneration', 'browserAnalytics']) {
  test(`analytics admission refuses a malformed ${name} without masking it behind missing required methods`, () => {
    const contract = analyticsContract({});
    const valid = { capture() {}, identify() {} };
    for (const value of [null, false, 0, Number.NaN, Infinity, '', 'function', {}, []]) {
      assert.equal(contract.validate({ provider: { ...valid, [name]: value } }), 'not a ProductAnalyticsPort', String(value));
    }
    assert.equal(contract.validate({ provider: { ...valid, [name]: undefined } }), undefined);
    assert.equal(contract.validate({ provider: { ...valid, [name]: () => undefined } }), undefined);
  });
}

test('analytics admission accepts both content policies and refuses non-boolean declarations', () => {
  const contract = analyticsContract({});
  const valid = { capture() {}, identify() {}, captureAiGeneration() {}, browserAnalytics() {} };
  for (const includeAiContent of [undefined, false, true]) {
    assert.equal(contract.validate({ provider: { ...valid, includeAiContent } }), undefined);
  }
  for (const includeAiContent of [null, 0, 1, '', 'true', 'false', {}, []]) {
    assert.equal(contract.validate({ provider: { ...valid, includeAiContent } }), 'not a ProductAnalyticsPort', String(includeAiContent));
  }
});
