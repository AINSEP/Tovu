/** Preparation this long or longer is worth a line; a healthy start stays quiet in the log. */
const SLOW_PREPARATION_MS = 2_000;

/** Where a slow start went. A run can wait many seconds between being accepted and its first tool
 * call, and without a time per preparation step that wait cannot be attributed to anything.
 *
 * Returns the run's mutable start state, which times each `startupStage`. Entering "CLI execution"
 * (the last stage) logs one line with every stage's time when preparation was slow. What follows is
 * the CLI and the model, which the run's event timestamps already cover.
 *
 * @complexity O(s) for the run's handful of stages; at most one log line.
 */
export function createTimedRunState<State extends { startupStage: string }>(
  required: { runId: string; initial: State; console: Pick<Console, "log"> },
  optional: { now?: () => number } = {},
): State {
  const { runId, initial, console } = required;
  const now = optional.now ?? (() => performance.now());
  const startedAt = now();
  let stageStartedAt = startedAt;
  let stage = initial.startupStage;
  const timings: string[] = [];
  return Object.defineProperty({ ...initial }, "startupStage", {
    enumerable: true,
    get: () => stage,
    set: (next: string) => {
      if (next === stage) return;
      const at = now();
      timings.push(`${stage} ${Math.round(at - stageStartedAt)}ms`);
      stage = next;
      stageStartedAt = at;
      if (next !== "CLI execution" || at - startedAt < SLOW_PREPARATION_MS) return;
      console.log(`[agent-daemon] run ${runId} slow start, ${Math.round(at - startedAt)}ms before the CLI ran: ${timings.join(", ")}`);
    },
  }) as State;
}
