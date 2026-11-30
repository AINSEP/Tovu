import assert from 'node:assert/strict';
import test from 'node:test';
import { daemonCrashRecovered } from '../../../development/e2e/desktop/_daemon-recovery-evidence.ts';

function recoveryEvidence(_required: Record<string, never>, _optional = {}) {
  const samples = [0, 1].map(index => ({ origin: `http://127.0.0.1:${4200 + index}`,
    runId: `before-${index}`, childPid: 100 + index, state: 'running' }));
  const roots = [{ pid: 10, ppid: 1 }, { pid: 20, ppid: 10 }, { pid: 21, ppid: 10 }];
  return {
    before: { desktopPid: 10, serverPids: [20, 21], daemonPid: 50, samples,
      processes: [...roots, { pid: 50, ppid: 10 }, { pid: 100, ppid: 50 }, { pid: 101, ppid: 50 }] },
    after: { desktopPid: 10, serverPids: [20, 21], daemonPid: 60,
      samples: samples.map((sample, index) => ({ ...sample, runId: `after-${index}`, childPid: 200 + index })),
      // A launcher between daemon and CLI is legitimate; require transitive ownership.
      processes: [...roots, { pid: 60, ppid: 10 }, { pid: 70, ppid: 60 }, { pid: 200, ppid: 70 }, { pid: 201, ppid: 60 }] },
  };
}

test('daemon recovery requires fresh live runs for both unchanged site servers', () => {
  const input = recoveryEvidence({});
  assert.equal(daemonCrashRecovered(input), true);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...input.after, serverPids: [21, 20] } }), true);
  const { after } = input;
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, samples: after.samples.slice(1) } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, samples: after.samples.map(row => ({ ...row, state: 'failed' })) } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, processes: after.processes.filter(row => row.pid !== 201) } }), false);
  assert.equal(daemonCrashRecovered({ ...input, before: { ...input.before, processes: [] } }), false);
});

test('daemon recovery rejects replayed runs, swapped site bindings and duplicate execution', () => {
  const input = recoveryEvidence({});
  const [first, second] = input.after.samples;
  assert.ok(first && second);
  for (const replacement of [
    { ...first, runId: input.before.samples[0]!.runId },
    { ...first, runId: input.before.samples[1]!.runId },
    { ...first, childPid: input.before.samples[0]!.childPid },
    { ...first, runId: second.runId }, { ...first, childPid: second.childPid },
    { ...first, origin: second.origin }, { ...first, runId: '' },
  ]) {
    assert.equal(daemonCrashRecovered({ ...input, after: { ...input.after, samples: [replacement, second] } }), false);
  }
  assert.equal(daemonCrashRecovered({ ...input, after: { ...input.after, samples: [second, first] } }), false);
});

test('daemon recovery rejects retired processes left alive anywhere in the process table', () => {
  const input = recoveryEvidence({});
  for (const pid of [50, 100, 101]) {
    assert.equal(daemonCrashRecovered({ ...input, after: { ...input.after,
      processes: [...input.after.processes, { pid, ppid: 1 }] } }), false, `retired PID ${pid} must exit`);
  }
  assert.equal(daemonCrashRecovered({ ...input, after: { ...input.after, daemonPid: 50 } }), false);
});

test('daemon recovery rejects foreign ancestry and a restarted desktop or site server', () => {
  const input = recoveryEvidence({});
  const { after } = input;
  for (const pid of [20, 21, 60, 201]) {
    assert.equal(daemonCrashRecovered({ ...input, after: { ...after,
      processes: after.processes.map(row => row.pid === pid ? { ...row, ppid: 1 } : row) } }), false);
  }
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, desktopPid: 11 } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, serverPids: [20, 22] } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, serverPids: [20, 20] } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, serverPids: [20] } }), false);
  assert.equal(daemonCrashRecovered({ ...input, after: { ...after, daemonPid: 0 } }), false);
});

test('daemon recovery rejects valid replacement server trees and live reused CLI identities', () => {
  const input = recoveryEvidence({});
  const { after } = input;
  const desktop = { ...after, desktopPid: 11, processes: after.processes.map(row => ({
    pid: row.pid === 10 ? 11 : row.pid, ppid: row.ppid === 10 ? 11 : row.ppid })) };
  assert.equal(daemonCrashRecovered({ ...input, after: desktop }), false, 'another healthy desktop cannot count as recovery');
  const server = { ...after, serverPids: [20, 22], processes: after.processes.map(row => row.pid === 21 ? { ...row, pid: 22 } : row) };
  assert.equal(daemonCrashRecovered({ ...input, after: server }), false, 'a newly started healthy site server cannot hide a site restart');
  const reused = { ...after, samples: [{ ...after.samples[0]!, childPid: 100 }, after.samples[1]!],
    processes: after.processes.map(row => row.pid === 200 ? { ...row, pid: 100 } : row) };
  assert.equal(daemonCrashRecovered({ ...input, after: reused }), false, 'a live CLI from the crashed generation must not count as fresh execution');
});
