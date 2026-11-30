import assert from 'node:assert/strict';
import test from 'node:test';
import { instanceCloseIsolated } from '../../../development/e2e/desktop/_instance-ownership-evidence.ts';

function instanceEvidence(_required: Record<string, never>, _optional = {}) {
  const before = [0, 1].map(index => ({ desktopPid: 10 + index, serverPid: 20 + index, daemonPid: 50 + index,
    sample: { origin: `http://127.0.0.1:${4200 + index}`, runId: `run-${index}`, childPid: 100 + index, state: 'running' } }));
  const beforeProcesses = before.flatMap(row => [{ pid: row.desktopPid, ppid: 1 }, { pid: row.serverPid, ppid: row.desktopPid },
    { pid: row.daemonPid, ppid: row.desktopPid }, { pid: row.sample.childPid, ppid: row.daemonPid }]);
  return { before, beforeProcesses, survivor: before[0]!,
    afterProcesses: beforeProcesses.filter(row => [10, 20, 50, 100].includes(row.pid)) };
}

test('closing another instance must preserve the original survivor execution and ownership', () => {
  const input = instanceEvidence({});
  assert.equal(instanceCloseIsolated(input), true);
  for (const survivor of [
    { ...input.survivor, desktopPid: 12 }, { ...input.survivor, serverPid: 22 }, { ...input.survivor, daemonPid: 52 },
    { ...input.survivor, sample: { ...input.survivor.sample, runId: 'replacement' } },
    { ...input.survivor, sample: { ...input.survivor.sample, childPid: 200 } },
    { ...input.survivor, sample: { ...input.survivor.sample, state: 'failed' } },
    { ...input.survivor, sample: { ...input.survivor.sample, origin: 'http://127.0.0.1:4300' } },
  ]) assert.equal(instanceCloseIsolated({ ...input, survivor }), false);
});

test('instance closure rejects shared identities, foreign ancestry and incomplete live evidence', () => {
  const input = instanceEvidence({});
  const [first, second] = input.before;
  assert.ok(first && second);
  for (const changed of [
    { ...second, desktopPid: first.desktopPid }, { ...second, daemonPid: first.daemonPid },
    { ...second, serverPid: first.serverPid }, { ...second, sample: first.sample },
    { ...second, sample: { ...second.sample, runId: first.sample.runId } },
    { ...second, sample: { ...second.sample, origin: first.sample.origin } },
  ]) assert.equal(instanceCloseIsolated({ ...input, before: [first, changed] }), false);
  assert.equal(instanceCloseIsolated({ ...input, before: [first] }), false);
  for (const pid of [20, 50, 100]) {
    assert.equal(instanceCloseIsolated({ ...input, afterProcesses: input.afterProcesses.filter(row => row.pid !== pid) }), false);
    assert.equal(instanceCloseIsolated({ ...input, afterProcesses: input.afterProcesses.map(row => row.pid === pid ? { ...row, ppid: 1 } : row) }), false);
  }
  assert.equal(instanceCloseIsolated({ ...input, beforeProcesses: [] }), false);
});

test('instance closure rejects every retained descendant of the closed desktop, including reparented children', () => {
  const input = instanceEvidence({});
  const beforeProcesses = [...input.beforeProcesses, { pid: 301, ppid: 101 }];
  for (const pid of [11, 21, 51, 101, 301]) {
    assert.equal(instanceCloseIsolated({ ...input, beforeProcesses,
      afterProcesses: [...input.afterProcesses, { pid, ppid: 1 }] }), false, `closed instance PID ${pid} must exit`);
  }
});

test('instance closure rejects a healthy replacement survivor tree even when its runs still look live', () => {
  const input = instanceEvidence({});
  for (const { key, previous, replacement } of [
    { key: 'desktopPid', previous: 10, replacement: 12 },
    { key: 'serverPid', previous: 20, replacement: 22 },
    { key: 'daemonPid', previous: 50, replacement: 52 },
  ] as const) {
    const survivor = { ...input.survivor, [key]: replacement };
    const afterProcesses = input.afterProcesses.map(row => ({
      pid: row.pid === previous ? replacement : row.pid, ppid: row.ppid === previous ? replacement : row.ppid }));
    assert.equal(instanceCloseIsolated({ ...input, survivor, afterProcesses }), false, `a replacement ${key} disrupts the survivor`);
  }
  const survivor = { ...input.survivor, sample: { ...input.survivor.sample, childPid: 200 } };
  const afterProcesses = input.afterProcesses.map(row => row.pid === 100 ? { ...row, pid: 200 } : row);
  assert.equal(instanceCloseIsolated({ ...input, survivor, afterProcesses }), false, 'a replacement CLI is not the original live run');
});
