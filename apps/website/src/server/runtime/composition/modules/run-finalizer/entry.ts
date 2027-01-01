import { createAssistantRunFinalizer as createFinalizer, type RunFinalizerLedger } from "@jini-ai/chat/server/run-finalizer";
import { isDaemonRunId, translateRunFrame } from "#src/contracts/core/assistant-run-events";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { DurableRecovery } from "@jini-ai/chat/server/durable-runs";
import { createNoopTracker } from "@jini-ai/observability";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import {
  createNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import type { SupervisorScheduler } from "@jini-ai/sidecar/supervisor";
import { createNodeSupervisorScheduler } from "@jini-ai/sidecar/supervisor/node";

import { agentCarriesOwnMemory } from "#src/assistant/agent-session-preset";
import { type ChatRunLedger } from "#src/assistant/index";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { verifyAttemptChildDead } from "#src/server/inbound/assistant/attempt-process-identity";

import { createHttpRunDaemonClient, type RunDaemonClient } from "../run-daemon-http-client.js";
import { reportSafely, type RunLogPort, type RunTimerPort } from "@jini-ai/chat/core/durable-runs/run-finalizer";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file Saves an admin-chat turn when its agent run ends — whether or not a browser is still watching.
 *
 * Purpose (FINDING A, `ADS-memory/reports/2026-09-27-stuck-chat-root-cause.md`):
 * the browser used to be the only thing that ever wrote a finished turn. Close the tab mid-run, lose
 * a headless client, or let a restart kill the run, and the row stayed `running` with no content:
 * the answer the run produced existed only in the daemon's memory, and was gone at its next restart.
 *
 * How:
 * Server acceptance writes the logical assistant message before dispatch. This module follows
 * each daemon attempt and checkpoints its projection, independently of browser lifetime. The
 * original browser-created-stub gap is closed: even a tab lost before receiving a run id has a
 * durable binding. Legacy stub PUTs still start watches during the transition.
 *
 * A dropped/stalled stream is not proof of process death. The previous/current daemon probe,
 * bounded follow/readWithinBound loop and one-second trailing checkpoints remain here as the
 * live/uncertain arms of ONE recover() coordinator. A verified missing or failed attempt advances
 * run_id by CAS and continues the same message. Exhaustion preserves saved output and finalizes
 * once; it never asks an operator to resend. Export apps still must not initiate serving recovery.
 * A detached daemon can survive failed teardown, so parent exit alone remains insufficient proof.
 *
 * Every write goes through `ChatRunLedger.settle`, which only changes a row that still belongs to
 * this run and is not yet terminal. A browser receives the saved projection and cannot
 * terminalize a daemon run through the store (`tenant-scope.ts`). A stale attempt cannot checkpoint or settle after its CAS fence.
 *
 * Why finalization stays in the API: the accepted row, principal and attempt meet here, and a
 * daemon cannot finalize its own death. The daemon saves early session locators and mutation
 * barriers through the same guarded persistence ports; projection recovery remains API-owned.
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
  // (memory cause 3); the shared pure size policy owns the 1/3/10 s cadence.
  /**
   * Records each watched run as one agent run (`RouteDeps.observability`). This is the API-side
   * point that learns every daemon run's terminal outcome, so it is where that signal belongs; the
   * daemon cannot report its own death. Also traces the default daemon client's loopback requests.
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

export interface AssistantRunFinalizer {
  recover: DurableRecovery["recover"];
  /** Serving boot only: adopt persisted runs and resolve interruptions/uncertainty within a bound. */
  reconcileInterrupted(required?: { now?: number }, optional?: {}): Promise<number>;
  /**
   * Starts watching `message`'s run, if it is an in-flight daemon run not already watched. A no-op for
   * a user turn, a terminal turn, a turn with no run id, or a BYOK/AG-UI run id.
   */
  watch(input: { principalId: string; conversationId: string; message: ChatMessage }, optional?: { daemon?: RunDaemonClient; attemptBase?: AgentEvent[] }): void;
  /** Resolves when every watch started so far has settled or failed to persist. For tests. */
  idle(): Promise<void>;
  /** How many runs are being watched right now. */
  activeCount(): number;
}

/** The finalizer's reporter is the console. The three lines are printed exactly as before the
 * log port existed; only the cleanup warning is reduced to the error's class and code. Each call
 * returns what the console returned, so `reportSafely` also sees a reporter that fails late. */
const consoleRunLog: RunLogPort = {
  error({ operation, runId, error }) {
    if (operation === "checkpoint") return console.error(`[assistant-run-finalizer] checkpoint of run ${runId} failed`, error);
    return console.error(`[assistant-run-finalizer] watching run ${runId} failed`, error);
  },
  warn: ({ error }) => console.warn("[assistant-run-finalizer] attempt resource cleanup unavailable", describeErrorForLog({ err: error })),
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
  ledger: ChatRunLedger; timers: RunTimerPort; delayMs: number;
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

export function createAssistantRunFinalizer(options: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  const scheduler = options.scheduler ?? createNodeSupervisorScheduler({});
  return createFinalizer({
    ledger: recoveryLedger({ ledger: options.ledger, timers: scheduler, delayMs: options.reconnectDelayMs ?? 2_000 }),
    daemon: options.daemon ?? createHttpRunDaemonClient({ observability: options.observability ?? createNoopObservabilityPort({}) }),
    tracker: options.tracker ?? createNoopTracker({}),
    scheduler, log: consoleRunLog, now: options.now,
    reconnectDelayMs: options.reconnectDelayMs, maxReconnects: options.maxReconnects,
    resolutionTimeoutMs: options.resolutionTimeoutMs, statusTimeoutMs: options.statusTimeoutMs,
    checkpointIntervalMs: options.checkpointIntervalMs,
    isDaemonRunId, translateRunFrame, savedWorkNotice: "Stopped. Saved work is above.",
    resumeFromCursor: true, keepLaunchedForLiveSuccessor: true, runTiming: false, writeAttempts: 1,
    // No process identity is guessed from daemon PID existence. Until the executor provides a
    // verified child identity, reconstruction is the safe universal continuation path.
    verifyChildDead: options.verifyChildDead ?? ((required, _options) => verifyAttemptChildDead(required, {})),
    supportsNativeResume: options.supportsNativeResume ?? (({ agentId }, _options) => agentCarriesOwnMemory({ agentId }, {})),
    get recoveryDaemon() { return options.recoveryDaemon; },
    get reporter() { return options.reporter; },
    // Forwarded beside `recover`: the ledger consults admission first, so an owned turn is never recovered here.
    get admit() { return options.admit; },
    get onBecameIdle() { return options.onBecameIdle; },
    get onAttemptEnded() { return options.onAttemptEnded; },
  });
}
