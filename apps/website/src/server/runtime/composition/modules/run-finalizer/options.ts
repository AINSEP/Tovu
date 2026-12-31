import type { AssistantRunFinalizerOptions as EngineOptions } from "@jini-ai/chat/server/run-finalizer";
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
  readonly observability?: ObservabilityPort;
};

// Return the console result so the engine can observe a reporter that fails late.
const log: NonNullable<EngineOptions["log"]> = {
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

export function finalizerOptions({ observability = createNoopObservabilityPort({}), ...options }: HostOptions): EngineOptions {
  return {
    ...options, log, isDaemonRunId, translateRunFrame,
    daemon: options.daemon ?? createHttpRunDaemonClient({ observability }),
    scheduler: options.scheduler ?? createNodeSupervisorScheduler({}),
    verifyChildDead: options.verifyChildDead ?? verifyAttemptChildDead,
    supportsNativeResume: options.supportsNativeResume ?? (({ agentId }) => agentCarriesOwnMemory({ agentId }, {})),
    savedWorkNotice: "Stopped. Saved work is above.",
    writeAttempts: 3, resumeFromCursor: true, runTiming: false, keepLaunchedForLiveSuccessor: true,
  };
}
