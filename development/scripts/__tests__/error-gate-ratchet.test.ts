import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateErrorGate } from '../check-error-gate.mjs';

function finding(file: string, value: number, rule = 'catch-reads-error') {
  return { file, rule, value, lines: Array.from({ length: value }, (_, index) => index + 7) };
}

test('strict debt rejects larger head allowances, and findings above a shrunk head floor', () => {
  const baseDebt = [finding('fixed.ts', 2), finding('inflated.ts', 1)];
  const headDebt = [finding('fixed.ts', 1), finding('inflated.ts', 2)];
  const current = [finding('fixed.ts', 2), finding('inflated.ts', 2), finding('new.ts', 1)];
  const report = evaluateErrorGate({ baseDebt, headDebt, current, baseFindings: baseDebt, bootstrapFindings: [] });
  assert.deepEqual(report.debtGrowth.worsened.map(row => row.violation.file), ['inflated.ts']);
  assert.deepEqual(report.againstBase.added, [finding('new.ts', 1)]);
  assert.deepEqual(report.againstHead.worsened.map(row => row.violation), [finding('fixed.ts', 2)]);
});

test('bootstrap excess is bounded by both the pinned evidence and remaining base findings', () => {
  const bootstrapFindings = [finding('legacy.ts', 3)];
  const baseFindings = [finding('legacy.ts', 2), finding('unreviewed.ts', 1)];
  const current = [finding('legacy.ts', 3), finding('unreviewed.ts', 1)];
  const report = evaluateErrorGate({ baseDebt: [], headDebt: [], current, baseFindings, bootstrapFindings });
  assert.deepEqual(report.againstBase.added, [finding('unreviewed.ts', 1)]);
  assert.deepEqual(report.againstBase.worsened.map(row => row.prior.value), [2]);
  assert.deepEqual(report.bootstrapExcess.added, bootstrapFindings);
});

test('debt allowances are unique positive counts', () => {
  const row = finding('legacy.ts', 1);
  for (const headDebt of [[row, row], [finding('legacy.ts', 0)]]) {
    assert.throws(() => evaluateErrorGate({ baseDebt: [], headDebt, current: [], baseFindings: [], bootstrapFindings: [] }), /Invalid.*debt/);
  }
});
