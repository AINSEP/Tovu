export type SiteExecutionSample = { origin: string; runId: string; state: string; childPid: number };

/** Execution evidence must cover five sites and five currently live CLI children in one sample.
 * Acceptance alone also covers preparation and runs that fail before any CLI starts.
 * O(s + p) time/space for s run samples and p owned processes; no OS effects here.
 */
export function fiveSitesExecuting({ samples, processes }: {
  samples: readonly { origin: string; runId: string; state: string; childPid: number }[];
  processes: readonly { pid: number }[];
}, _options: Record<string, never> = {}): boolean {
  if (samples.length !== 5) return false;
  if (new Set(samples.map(run => run.origin)).size !== 5) return false;
  if (new Set(samples.map(run => run.childPid)).size !== 5) return false;
  const live = new Set(processes.map(process => process.pid));
  return samples.every(run => run.state === 'running' && run.runId.length > 0 && live.has(run.childPid));
}

type RestartEvidence = {
  before: readonly SiteExecutionSample[];
  stopped: readonly SiteExecutionSample[];
  restarted: readonly SiteExecutionSample[];
  stoppedProcesses: readonly { pid: number }[];
  restartedProcesses: readonly { pid: number }[];
  daemonPids: readonly number[];
};

/** Check actual execution, rather than an accepted run's synthetic running state. O(s + p). */
function liveSamples({ samples, processes }: { samples: readonly SiteExecutionSample[]; processes: readonly { pid: number }[] }, _optional = {}): boolean {
  const live = new Set(processes.map(process => process.pid));
  if (new Set(samples.map(run => run.origin)).size !== samples.length) return false;
  if (new Set(samples.map(run => run.childPid)).size !== samples.length) return false;
  return samples.every(run => run.state === 'running' && run.runId.length > 0 && run.origin.length > 0 && run.childPid > 0 && live.has(run.childPid));
}

function sameRun({ left, right }: { left: SiteExecutionSample; right: SiteExecutionSample }, _optional = {}): boolean {
  return left.origin === right.origin && left.runId === right.runId && left.childPid === right.childPid;
}

/** Array slots follow fixture names; a restarted server may legitimately bind a different port. */
function restartBindingsMatch({ before, stopped, restarted }: RestartEvidence, _optional = {}): boolean {
  const [old, survivor] = before;
  const [replacement, remaining] = restarted;
  if (!old || !survivor || !replacement || !remaining || !stopped[0]) return false;
  return sameRun({ left: survivor, right: stopped[0] }) && sameRun({ left: survivor, right: remaining }) &&
    replacement.runId !== old.runId && replacement.childPid !== old.childPid;
}

/** Require independent stop/restart, with no orphaned old CLI and no shared-daemon replacement.
 * O(s + p) time/space; snapshots are supplied by the real desktop journey, never collected here.
 */
export function siteRestartIsolated(input: RestartEvidence, _optional = {}): boolean {
  if (!restartShapeMatches(input) || !restartBindingsMatch(input)) return false;
  const oldPid = input.before[0]!.childPid;
  const oldChildren = [...input.stoppedProcesses, ...input.restartedProcesses].some(process => process.pid === oldPid);
  return !oldChildren && liveSamples({ samples: input.before, processes: input.before.map(run => ({ pid: run.childPid })) }) &&
    liveSamples({ samples: input.stopped, processes: input.stoppedProcesses }) &&
    liveSamples({ samples: input.restarted, processes: input.restartedProcesses });
}

function restartShapeMatches({ before, stopped, restarted, daemonPids }: RestartEvidence, _optional = {}): boolean {
  if (before.length !== 2 || stopped.length !== 1 || restarted.length !== 2) return false;
  return daemonPids.length === 3 && new Set(daemonPids).size === 1 && daemonPids[0]! > 0;
}
