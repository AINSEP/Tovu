import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('unpublished hardwiring exports cannot fail the required CI summary', () => {
  // The audit runs in nightly.yml; its gate summary must never read this step's outcome.
  const workflow = readFileSync(new URL('../../../.github/workflows/nightly.yml', import.meta.url), 'utf8');
  assert.match(workflow, /name: Gate summary/);
  assert.equal(workflow.includes('steps.gate-hardwiring.outcome'), false);
  // Keep the informational run visible while release adoption is pending.
  assert.match(workflow, /id: gate-hardwiring\s+continue-on-error: true/);
  assert.match(workflow, /node development\/scripts\/check-hardwiring\.mjs/);
});
