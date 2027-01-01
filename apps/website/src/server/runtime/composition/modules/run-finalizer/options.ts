import { reportSafely, type RunTimerPort } from "@jini-ai/chat/core/durable-runs/run-finalizer";
import type { AssistantRunFinalizerOptions as EngineOptions, type RunFinalizerLedger } from "@jini-ai/chat/server/run-finalizer";
import { createNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createNodeSupervisorScheduler } from "@jini-ai/sidecar/supervisor/node";
import { agentCarriesOwnMemory } from "#src/assistant/agent-session-preset";
import { isDaemonRunId, translateRunFrame } from "#src/contracts/core/assistant-run-events";
import { verifyAttemptChildDead } from "#src/server/inbound/assistant/attempt-process-identity";
import { createHttpRunDaemonClient } from "../run-daemon-http-client.js";

export type HostOptions = Omit<EngineOptions, "daemon" | "isDaemonRunId" | "translateRunFrame" | "savedWorkNotice"
  | "log" | "mintRunId" | "checkpointTimers" | "writeAttempts" | "resumeFromCursor" | "runTiming" | "keepLaunchedForLiveSuccessor"> & {
  readonly daemon?: EngineOptions["daemon"];
  /**
   * The tracker records each watched run as one agent run (`RouteDeps.observability`). This is the API-side
   * point that learns every daemon run's terminal outcome, so it is where that signal belongs; the
   * daemon cannot report its own death. Also traces the default daemon client's loopback requests.
   * Default: the no-op port.
   */
  readonly observability?: ObservabilityPort;
  // Agent-run spans use the facade; the raw port above only decorates the default HTTP client.
};

/** The finalizer's reporter is the console. The three lines are printed exactly as before the
 * log port existed. Of those, only the cleanup warning is reduced to the error's safe description.
 * Each call returns what the console returned, so `reportSafely` also sees a reporter that fails late.
 * Write retries use the same warning formatter as cleanup. */
const log: NonNullable<EngineOptions["log"]> = {
  // A watch that threw proved nothing about the run itself; the error says why it stopped.
  error({ operation, runId, error }) {
    if (operation === "checkpoint") return console.error(`[assistant-run-finalizer] checkpoint of run ${runId} failed`, error);
    return console.error(`[assistant-run-finalizer] watching run ${runId} failed`, error);
  },
  warn({ operation, runId, error }) {
    const message = operation === "write-retry"
      ? `[assistant-run-finalizer] write for run ${runId} failed; trying again`
      : "[assistant-run-finalizer] attempt resource cleanup unavailable";
    return console.warn(message, describeErrorForLog({ err: error }));
  },
};

/** A write that ends or hands off a watch is tried three times: one storage fault must not leave
 * the row `running` with nothing watching it. The last failure propagates to the watch's log.
 * @complexity At most three writes and two timers. */
async function writeWithRetry(
  { timers, delayMs, runId, write }: { timers: RunTimerPort; delayMs: number; runId: string; write: () => Promise<boolean> },
  _optional = {},
): Promise<boolean> {
  for (let retries = 2; retries > 0; retries--) {
    try {
      return await write();
    } catch (error) {
      reportSafely({ report: () => console.warn(`[assistant-run-finalizer] write for run ${runId} failed; trying again`, describeErrorForLog({ err: error })) });
      await new Promise<void>(run => { timers.schedule({ delayMs, run }); });
    }
  }
  return write();
}

/** The factory's writeAttempts covers the follower but not durable recovery settlement.
 * Apply one retry budget at the ledger boundary. Frame checkpoints with a receipt callback
 * already have their own backoff and must never block the stream. */
function recoveryLedger({ ledger, timers, delayMs }: {
  ledger: RunFinalizerLedger; timers: RunTimerPort; delayMs: number;
}): RunFinalizerLedger {
  return {
    durable: ledger.durable,
    reconcileInterrupted: (input, options) => ledger.reconcileInterrupted(input, options),
    settle: input => writeWithRetry({ timers, delayMs, runId: input.runId, write: () => ledger.settle(input) }),
    checkpoint: (input, options) => options?.onPersisted
      ? ledger.checkpoint(input, options)
      : writeWithRetry({ timers, delayMs, runId: input.runId, write: () => ledger.checkpoint(input, options) }),
  };
}

export function finalizerOptions({ observability = createNoopObservabilityPort({}), ...options }: HostOptions): EngineOptions {
  const scheduler = options.scheduler ?? createNodeSupervisorScheduler({});
  return {
    // The engine reads onAttemptEnded through the shared options.
    // Asks the host's handler at every watch end, never cached: a host may install it after construction.
    // The tracker wraps the watch loop inside the run's scope, so the ledger writes the loop makes
    // are recorded under the run.
    ...options, log, isDaemonRunId, translateRunFrame,
    daemon: options.daemon ?? createHttpRunDaemonClient({ observability }),
    // Each checkpoint rewrites the projection. Multi-MB turns at 1 s churn ~100 MB/s
    // so the shared pure size policy owns the 1/3/10 s cadence.
    // Leave checkpointTimers to the engine. The scheduler below handles deadlines.
    /** The trailing checkpoint timer. A global timer the process may exit past: a quiet run must not
     * hold an idle site open. `setTimeout` and `clearTimeout` are read at every call, so a test that
     * replaces the globals still sees this timer; an injected `scheduler` never does. */
    scheduler,
    ledger: recoveryLedger({ ledger: options.ledger, timers: scheduler, delayMs: options.reconnectDelayMs ?? 2_000 }),
    verifyChildDead: options.verifyChildDead ?? verifyAttemptChildDead,
    supportsNativeResume: options.supportsNativeResume ?? (({ agentId }) => agentCarriesOwnMemory({ agentId }, {})),
    savedWorkNotice: "Stopped. Saved work is above.",
    /** A write that ends or hands off a watch is tried three times: one storage fault must not leave
     * the row `running` with nothing watching it. The last failure propagates to the watch's log.
     * A rejected write is tried again after `reconnectDelayMs`, waited through `timers`.
     * @complexity At most three writes and two timers. */
    writeAttempts: 1,
    /** Reads one connection to the end. A reconnect asks only for the frames after the last one applied,
     *  keeping what is already collected. */
    resumeFromCursor: true,
    runTiming: false,
    keepLaunchedForLiveSuccessor: true,
  };
}
