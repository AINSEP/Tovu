import { collectProcessTreePids } from '@jini-ai/core/contracts/runtime';
import type { SiteExecutionSample } from './_shared-daemon-evidence.js';

type ProcessIdentity = { pid: number; ppid: number };
export type InstanceExecution = { desktopPid: number; serverPid: number; daemonPid: number; sample: SiteExecutionSample };
type InstanceCloseEvidence = {
  before: readonly InstanceExecution[];
  beforeProcesses: readonly ProcessIdentity[];
  survivor: InstanceExecution;
  afterProcesses: readonly ProcessIdentity[];
};

function descendants({ processes, pid }: { processes: readonly ProcessIdentity[]; pid: number }, _optional = {}): number[] {
  return collectProcessTreePids({ processes: processes.map(row => ({ ...row, command: '' })), rootPids: [pid] });
}

function roles({ desktopPid, serverPid, daemonPid, sample }: InstanceExecution, _optional = {}): number[] {
  return [desktopPid, serverPid, daemonPid, sample.childPid];
}

/** One real directory-bound CLI below its instance's direct daemon and site server. O(p). */
function ownedRunIsLive({ execution, processes }: { execution: InstanceExecution; processes: readonly ProcessIdentity[] }, _optional = {}): boolean {
  const { desktopPid, serverPid, daemonPid, sample } = execution;
  const live = new Map(processes.map(row => [row.pid, row]));
  const pids = roles(execution);
  if (!pids.every(pid => Number.isInteger(pid) && pid > 0 && live.has(pid)) || new Set(pids).size !== 4) return false;
  if (live.get(serverPid)?.ppid !== desktopPid || live.get(daemonPid)?.ppid !== desktopPid) return false;
  return sample.state === 'running' && sample.origin.length > 0 && sample.runId.length > 0 &&
    descendants({ processes, pid: daemonPid }).includes(sample.childPid);
}

function sameExecution({ left, right }: { left: InstanceExecution; right: InstanceExecution }, _optional = {}): boolean {
  return left.desktopPid === right.desktopPid && left.serverPid === right.serverPid && left.daemonPid === right.daemonPid &&
    left.sample.origin === right.sample.origin && left.sample.runId === right.sample.runId && left.sample.childPid === right.sample.childPid;
}

/** Closing the second instance preserves the first's original execution and retires its own tree.
 * PID/parent snapshots are supplied by the journey; no commands, credentials or OS effects. O(p).
 */
export function instanceCloseIsolated({ before, beforeProcesses, survivor, afterProcesses }: InstanceCloseEvidence, _optional = {}): boolean {
  if (before.length !== 2 || !before.every(execution => ownedRunIsLive({ execution, processes: beforeProcesses }))) return false;
  if (new Set(before.flatMap(row => roles(row))).size !== 8) return false;
  if (new Set(before.map(row => row.sample.origin)).size !== 2 || new Set(before.map(row => row.sample.runId)).size !== 2) return false;
  if (!sameExecution({ left: before[0]!, right: survivor }) || !ownedRunIsLive({ execution: survivor, processes: afterProcesses })) return false;
  const closedPids = new Set(descendants({ processes: beforeProcesses, pid: before[1]!.desktopPid }));
  return !afterProcesses.some(row => closedPids.has(row.pid));
}
