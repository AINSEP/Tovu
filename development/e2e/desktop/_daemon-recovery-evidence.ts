import { collectProcessTreePids } from '@jini-ai/core/contracts/runtime';
import type { SiteExecutionSample } from './_shared-daemon-evidence.js';

/** Commands and local directories deliberately cannot enter the attached evidence. */
export type DaemonRecoveryPhase = {
  desktopPid: number;
  serverPids: readonly number[];
  daemonPid: number;
  samples: readonly SiteExecutionSample[];
  processes: readonly { pid: number; ppid: number }[];
};
type RecoveryEvidence = { before: DaemonRecoveryPhase; after: DaemonRecoveryPhase };

function phaseShapeMatches({ desktopPid, serverPids, daemonPid, samples }: DaemonRecoveryPhase, _optional = {}): boolean {
  if (samples.length !== 2 || serverPids.length !== 2) return false;
  const roles = [desktopPid, daemonPid, ...serverPids, ...samples.map(row => row.childPid)];
  if (!roles.every(pid => Number.isInteger(pid) && pid > 0) || new Set(roles).size !== 6) return false;
  return new Set(samples.map(row => row.origin)).size === 2 && new Set(samples.map(row => row.runId)).size === 2;
}

/** Two real executions, each below one desktop-owned shared daemon. O(s + p). */
function phaseIsLive(input: DaemonRecoveryPhase, _optional = {}): boolean {
  if (!phaseShapeMatches(input)) return false;
  const { desktopPid, serverPids, daemonPid, samples, processes } = input;
  const live = new Map(processes.map(row => [row.pid, row]));
  if (![desktopPid, ...samples.map(row => row.childPid)].every(pid => live.has(pid))) return false;
  if (![daemonPid, ...serverPids].every(pid => live.get(pid)?.ppid === desktopPid)) return false;
  const descendants = new Set(collectProcessTreePids({
    processes: processes.map(row => ({ ...row, command: '' })), rootPids: [daemonPid] }));
  return samples.every(row => row.origin.length > 0 && row.runId.length > 0 && row.state === 'running' && descendants.has(row.childPid));
}

/** Crash recovery replaces both interrupted executions, never their site servers. O(s + p).
 * Ordering follows fixture names so swapping two directory-bound runs cannot satisfy the proof.
 */
export function daemonCrashRecovered({ before, after }: RecoveryEvidence, _optional = {}): boolean {
  if (!phaseIsLive(before) || !phaseIsLive(after)) return false;
  if (before.desktopPid !== after.desktopPid || before.daemonPid === after.daemonPid) return false;
  const servers = new Set(before.serverPids);
  if (!after.serverPids.every(pid => servers.has(pid))) return false;
  const retiredPids = new Set([before.daemonPid, ...before.samples.map(row => row.childPid)]);
  if (after.processes.some(row => retiredPids.has(row.pid))) return false;
  const retiredRuns = new Set(before.samples.map(row => row.runId));
  return after.samples.every((row, index) => row.origin === before.samples[index]!.origin && !retiredRuns.has(row.runId));
}
