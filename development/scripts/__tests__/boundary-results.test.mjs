import assert from 'node:assert/strict';
import test from 'node:test';
import { mutationKilled, requiredScenarioFailures, validateBoundarySuppressions } from '../boundary-results.mjs';

test('required scenarios need a unique executed pass by exact file and name', () => {
  const scenarios = [{ file: 'app/first.test.ts', tests: ['first', 'second', 'third', 'fourth'] }];
  const results = [
    { file: 'app/first.test.ts', name: 'first', passed: true },
    { file: 'app/first.test.ts', name: 'second', passed: true, skipped: true },
    { file: 'app/first.test.ts', name: 'third', passed: false },
    { file: 'app/different.test.ts', name: 'fourth', passed: true },
  ];
  assert.deepEqual(requiredScenarioFailures({ scenarios, results }), [
    'app/first.test.ts: second', 'app/first.test.ts: third', 'app/first.test.ts: fourth',
  ]);
  assert.deepEqual(requiredScenarioFailures({ scenarios: [{ file: 'app/first.test.ts', tests: ['first'] }], results: [...results, results[0]] }), [
    'app/first.test.ts: first',
  ]);
});

test('audited suppressions need a reason and a future expiry', () => {
  const today = '2026-12-04';
  assert.throws(() => validateBoundarySuppressions({ today, suppressions: [{ file: 'app.ts', rule: 'proof', expires: '2027-01-01', reason: '' }] }), /reason and expiry/);
  assert.throws(() => validateBoundarySuppressions({ today, suppressions: [{ file: 'app.ts', rule: 'proof', expires: '2026-12-04', reason: 'Legacy' }] }), /reason and expiry/);
  assert.doesNotThrow(() => validateBoundarySuppressions({ today, suppressions: [{ file: 'app.ts', rule: 'proof', expires: '2027-01-01', reason: 'Legacy' }] }));
});

test('a mutation must fail at the targeted assertion, not a skip, timeout or hook failure', () => {
  const scenario = { file: 'case.test.ts', name: 'proof' };
  const failure = { ...scenario, assertion: true, failureType: 'testCodeFailure', passed: false, skipped: false };
  assert.equal(mutationKilled({ scenario, status: 1, results: [failure] }), true);
  for (const result of [{ ...failure, assertion: false }, { ...failure, skipped: true }, { ...failure, failureType: 'hookFailed' }, { ...failure, name: 'other' }]) {
    assert.equal(mutationKilled({ scenario, status: 1, results: [result] }), false);
  }
  assert.equal(mutationKilled({ scenario, status: 0, results: [failure] }), false);
});
