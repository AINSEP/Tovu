import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectHardwiring } from '../check-hardwiring.mjs';

// Runs in the root test command: the published @jini-ai/devops now has the inspector exports. New
// findings are the nightly audit's job; this only stops the list naming debt that is already gone.

test('the hardwiring report contains no stale debt rows after ownership fixes land', async () => {
  const { api, violations } = await collectHardwiring();
  const baseline = JSON.parse(readFileSync(new URL('../hardwiring-debt.json', import.meta.url), 'utf8'));
  const { removed } = api.diffHardwiringDebt({ baseline: baseline.violations, current: violations });
  assert.deepEqual(removed, []);
});
