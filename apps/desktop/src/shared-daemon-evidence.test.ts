import assert from 'node:assert/strict';
import test from 'node:test';
import { fiveSitesExecuting, siteRestartIsolated } from '../../../development/e2e/desktop/_shared-daemon-evidence.ts';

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

function restartEvidence(_required: Record<string, never>, _optional = {}) {
  const before = samples.slice(0, 2);
  const survivor = before[1]!;
  const replacement = { ...before[0]!, origin: 'http://127.0.0.1:4300', runId: 'replacement', childPid: 200 };
  return { before, stopped: [survivor], restarted: [replacement, survivor],
    stoppedProcesses: [{ pid: survivor.childPid }], restartedProcesses: [{ pid: 200 }, { pid: survivor.childPid }],
    daemonPids: [50, 50, 50] };
}

test('restart evidence requires the survivor run to stay live through stop and restart', () => {
  const input = restartEvidence({});
  assert.equal(siteRestartIsolated(input), true);
  assert.equal(siteRestartIsolated({ ...input, restarted: [{ ...input.restarted[0]!, origin: input.before[0]!.origin }, input.restarted[1]!] }), true,
    'a restarted site may reuse its old port');
  assert.equal(siteRestartIsolated({ ...input, stopped: [{ ...input.stopped[0]!, state: 'failed' }] }), false);
  assert.equal(siteRestartIsolated({ ...input, stoppedProcesses: [] }), false);
  assert.equal(siteRestartIsolated({ ...input, restartedProcesses: [{ pid: 200 }] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [input.restarted[0]!, { ...input.stopped[0]!, runId: 'other-run' }] }), false);
});

test('restart evidence rejects a leaked old child, a reused run and a replaced shared daemon', () => {
  const input = restartEvidence({});
  assert.equal(siteRestartIsolated({ ...input, stoppedProcesses: processes }), false);
  assert.equal(siteRestartIsolated({ ...input, restartedProcesses: [...input.restartedProcesses, { pid: 100 }] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [input.before[0]!, input.before[1]!] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [{ ...input.restarted[0]!, runId: input.before[0]!.runId }, input.restarted[1]!] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [{ ...input.restarted[0]!, childPid: input.before[0]!.childPid }, input.restarted[1]!] }), false);
  assert.equal(siteRestartIsolated({ ...input, daemonPids: [50, 51, 51] }), false);
  assert.equal(siteRestartIsolated({ ...input, daemonPids: [50, 50] }), false);
});

test('restart evidence requires two distinct real runs and a complete replacement sample', () => {
  const input = restartEvidence({});
  assert.equal(siteRestartIsolated({ ...input, before: [input.before[0]!, input.before[0]!] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [] }), false);
  assert.equal(siteRestartIsolated({ ...input, stopped: [] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [{ ...input.restarted[0]!, state: 'failed' }, input.restarted[1]!] }), false);
  assert.equal(siteRestartIsolated({ ...input, restarted: [{ ...input.restarted[0]!, runId: '' }, input.restarted[1]!] }), false);
});
