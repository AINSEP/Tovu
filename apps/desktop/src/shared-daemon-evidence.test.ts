import assert from 'node:assert/strict';
import test from 'node:test';
import { fiveSitesExecuting } from '../../../development/e2e/desktop/_shared-daemon-evidence.ts';

const samples = Array.from({ length: 5 }, (_, index) => ({ origin: `http://127.0.0.1:${4200 + index}`, runId: `run-${index}`, childPid: 100 + index, state: 'running' }));
const processes = samples.map(run => ({ pid: run.childPid }));

test('five accepted replies that immediately fail cannot count as five chatting sites', () => {
  assert.equal(fiveSitesExecuting({ samples: samples.map(run => ({ ...run, state: 'failed' })), processes }), false);
  assert.equal(fiveSitesExecuting({ samples: samples.map(run => ({ ...run, childPid: 100 })), processes }), false);
  assert.equal(fiveSitesExecuting({ samples, processes: processes.slice(1) }), false);
  assert.equal(fiveSitesExecuting({ samples: samples.slice(1), processes }), false);
  assert.equal(fiveSitesExecuting({ samples: samples.map(run => ({ ...run, origin: samples[0]!.origin })), processes }), false);
  assert.equal(fiveSitesExecuting({ samples, processes }), true);
});

function fixture(_required: Record<string, never>, _optional = {}) {
  const samples = Array.from({ length: 5 }, (_, index) => ({
    origin: `http://127.0.0.1:${3100 + index}`, runId: `run-${index}`,
    state: 'running', childPid: 7100 + index,
  }));
  return { samples, processes: [{ pid: 99 }, ...samples.map(({ childPid }) => ({ pid: childPid }))] };
}

test('five distinct running sites with live CLI children satisfy execution evidence', () => {
  assert.equal(fiveSitesExecuting(fixture({})), true);
});

for (const count of [0, 4, 6]) {
  test(`execution evidence refuses ${count} sites even when every supplied CLI is live`, () => {
    const input = fixture({});
    input.samples = Array.from({ length: count }, (_, index) => ({
      origin: `http://127.0.0.1:${4100 + index}`, runId: `run-${index}`, state: 'running', childPid: 8100 + index,
    }));
    input.processes = input.samples.map(({ childPid }) => ({ pid: childPid }));
    assert.equal(fiveSitesExecuting(input), false);
  });
}

for (const index of [0, 2, 4]) {
  for (const fault of ['duplicate origin', 'duplicate child', 'empty run', 'not running', 'dead child'] as const) {
    test(`execution evidence rejects ${fault} at site ${index}`, () => {
      const input = fixture({});
      const sample = input.samples[index]!;
      const other = input.samples[(index + 1) % 5]!;
      switch (fault) {
        case 'duplicate origin': sample.origin = other.origin; break;
        case 'duplicate child': sample.childPid = other.childPid; break;
        case 'empty run': sample.runId = ''; break;
        case 'not running': sample.state = 'preparing'; break;
        case 'dead child': input.processes = input.processes.filter(row => row.pid !== sample.childPid); break;
      }
      assert.equal(fiveSitesExecuting(input), false);
    });
  }
}
