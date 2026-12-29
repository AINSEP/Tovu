import type { AssistantRunFinalizerOptions as EngineOptions } from "@jini-ai/chat/server/run-finalizer";
import type { RunLogPort } from "@jini-ai/chat/core/durable-runs/run-finalizer";
import { createNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createNoopTracker } from "@jini-ai/observability";
import type { SupervisorScheduler } from "@jini-ai/sidecar/supervisor";
import { createNodeSupervisorScheduler } from "@jini-ai/sidecar/supervisor/node";

import { agentCarriesOwnMemory } from "#src/assistant/agent-session-preset";
import type { ChatRunLedger } from "#src/assistant/index";
import { isDaemonRunId, translateRunFrame } from "#src/contracts/core/assistant-run-events";
import { verifyAttemptChildDead } from "#src/server/inbound/assistant/attempt-process-identity";

import { createHttpRunDaemonClient, type RunDaemonClient } from "../run-daemon-http-client.js";

/**
 * @file What this site hands the engine's run finalizer (`@jini-ai/chat/server/run-finalizer`):
 * its daemon over loopback HTTP, its run-id policy and frame wording, its process-identity and
 * session-memory checks, and its console log lines. The four settings that make the engine behave
 * as this site always has are fixed here and are not options: a terminal or hand-off write is
 * tried three times, a dropped stream resumes from the last frame it applied, no timing summary
 * is added to saved events, and an attempt launched by this site stays remembered while a
 * successor watch of the same run is live.
 */

export interface AssistantRunFinalizerOptions {
  readonly ledger: ChatRunLedger;
  /** Reset the serving process quiet clock only after the last watch releases its resources. */
  readonly onBecameIdle?: () => void;
  /** Site-owned run resources recheck durable liveness when an attempt observer ends. A failed
   * observer alone is not proof of a terminal run. No lifetime stream is added for this hook. */
  readonly onAttemptEnded?: (required: { runId: string }) => Promise<void>;
  readonly daemon?: RunDaemonClient;
  /** Previous site daemon, used only for adopted watches; new sends always use the current daemon. */
  readonly recoveryDaemon?: RunDaemonClient;
  readonly now?: () => number;
  /** Host admission for boot repair: `leave-owned` keeps a turn out of generic recovery (routine turns).
   * Read at call time so a shared finalizer can have it installed after construction. */
  admit?: NonNullable<Parameters<ChatRunLedger["reconcileInterrupted"]>[1]>["admit"];
  /** Wait between reconnects when the stream drops but the daemon still has the run. */
  readonly reconnectDelayMs?: number;
  /** Reconnects before resolving uncertainty. Runs with fresh live proof keep watching. */
  readonly maxReconnects?: number;
  /** Hard window without live proof, including stalled event requests/streams. Default 120 s.
   * A final status probe can add at most statusTimeoutMs; HTTP availability alone is not proof. */
  readonly resolutionTimeoutMs?: number;
  /** Bound every status probe, including boot discovery and the final liveness check. Default 5 s. */
  readonly statusTimeoutMs?: number;
  /** Jini's timer port; tests advance recovery deadlines without real sleeps or module mocks. */
  readonly scheduler?: SupervisorScheduler;
  /** Override the size-based interval between in-flight checkpoints; tests pass 0. */
  readonly checkpointIntervalMs?: number;
  // Each checkpoint rewrites the projection. Multi-MB turns at 1 s churn ~100 MB/s
  // (memory cause 3); the engine's shared pure size policy owns the 1/3/10 s cadence.
  /**
   * Traces the default daemon client's loopback requests (`RouteDeps.observability`).
   * Default: the no-op port.
   */
  readonly observability?: ObservabilityPort;
  /** Records why a checkpoint write failed. Read at each failure, so a host may install it later. */
  readonly reporter?: Pick<ErrorReporter, "record">;
  /** Agent-run spans use the facade; the raw port above only decorates the default HTTP client. */
  readonly tracker?: Tracker;
  readonly verifyChildDead?: (required: { pid: number; startedAt: string }, optional: {}) => Promise<boolean>;
  readonly supportsNativeResume?: (required: { agentId: string }, optional: {}) => boolean;
}

/** Shown in the saved turn when a run is confirmed gone and the output so far is kept. */
const SAVED_WORK_NOTICE = "Stopped. Saved work is above.";

/** The finalizer's reporter is the console. The checkpoint and watch lines are printed as they
 * always were; the cleanup warning is reduced to the error's class and code, and a write that is
 * about to be tried again says so. */
const consoleRunLog: RunLogPort = {
  error({ operation, runId, error }) {
    if (operation === "checkpoint") return console.error(`[assistant-run-finalizer] checkpoint of run ${runId} failed`, error);
    return console.error(`[assistant-run-finalizer] watching run ${runId} failed`, error);
  },
  warn: ({ operation, runId, error }) => console.warn(
    operation === "write-retry"
      ? `[assistant-run-finalizer] write for run ${runId} failed; trying again`
      : "[assistant-run-finalizer] attempt resource cleanup unavailable",
    describeErrorForLog({ err: error }),
  ),
};

/** The parts a caller may leave out, each filled with this site's own default. */
function hostDefaults({ options }: { options: AssistantRunFinalizerOptions }, _optional = {}) {
  const observability = options.observability ?? createNoopObservabilityPort({});
  return {
    daemon: options.daemon ?? createHttpRunDaemonClient({ observability }),
    scheduler: options.scheduler ?? createNodeSupervisorScheduler({}),
    tracker: options.tracker ?? createNoopTracker({}),
    // No process identity is guessed from daemon PID existence. Until the executor provides a
    // verified child identity, reconstruction is the safe universal continuation path.
    verifyChildDead: options.verifyChildDead ?? ((required, _options) => verifyAttemptChildDead(required, {})),
    supportsNativeResume: options.supportsNativeResume ?? (({ agentId }, _options) => agentCarriesOwnMemory({ agentId }, {})),
  };
}

/**
 * The engine's options for one site finalizer. Builds a fresh object on every call, which the
 * shared finalizer relies on: the engine keeps its own copy of the first one and later installs the
 * late-bound ports (`recoveryDaemon`, `onBecameIdle`, `onAttemptEnded`, `admit`, `reporter`) into it.
 */
export function engineOptionsFor(options: AssistantRunFinalizerOptions, _optional = {}): EngineOptions {
  return {
    ...hostDefaults({ options }),
    ledger: options.ledger,
    isDaemonRunId,
    translateRunFrame,
    savedWorkNotice: SAVED_WORK_NOTICE,
    log: consoleRunLog,
    writeAttempts: 3,
    resumeFromCursor: true,
    runTiming: false,
    keepLaunchedForLiveSuccessor: true,
    onBecameIdle: options.onBecameIdle,
    onAttemptEnded: options.onAttemptEnded,
    recoveryDaemon: options.recoveryDaemon,
    now: options.now,
    admit: options.admit,
    reconnectDelayMs: options.reconnectDelayMs,
    maxReconnects: options.maxReconnects,
    resolutionTimeoutMs: options.resolutionTimeoutMs,
    statusTimeoutMs: options.statusTimeoutMs,
    checkpointIntervalMs: options.checkpointIntervalMs,
    reporter: options.reporter,
  };
}
