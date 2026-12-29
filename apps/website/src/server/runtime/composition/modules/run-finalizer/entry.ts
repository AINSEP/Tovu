import type { ChatMessage } from "@jini-ai/chat/core";
import type { DurableRecovery } from "@jini-ai/chat/server/durable-runs";
import { createAssistantRunFinalizer as createEngineRunFinalizer } from "@jini-ai/chat/server/run-finalizer";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import type { RunDaemonClient } from "../run-daemon-http-client.js";
import { engineOptionsFor, type AssistantRunFinalizerOptions } from "./options.js";

export type { AssistantRunFinalizerOptions } from "./options.js";

/**
 * @file Saves an admin-chat turn when its agent run ends — whether or not a browser is still watching.
 *
 * Purpose (FINDING A, `ADS-memory/reports/2026-09-27-stuck-chat-root-cause.md`):
 * the browser used to be the only thing that ever wrote a finished turn. Close the tab mid-run, lose
 * a headless client, or let a restart kill the run, and the row stayed `running` with no content:
 * the answer the run produced existed only in the daemon's memory, and was gone at its next restart.
 *
 * How:
 * Server acceptance writes the logical assistant message before dispatch. Jini's run finalizer
 * (`@jini-ai/chat/server/run-finalizer`) follows each daemon attempt and checkpoints its projection,
 * independently of browser lifetime; `options.ts` binds it to this site's daemon, run-id policy,
 * frame wording and the four settings the site fixes. Legacy stub PUTs still start watches during
 * the transition.
 *
 * A dropped/stalled stream is not proof of process death. A verified missing or failed attempt
 * advances run_id by CAS and continues the same message. Exhaustion preserves saved output and
 * finalizes once; it never asks an operator to resend. Export apps still must not initiate serving
 * recovery. A detached daemon can survive failed teardown, so parent exit alone remains insufficient proof.
 *
 * Every write goes through `ChatRunLedger.settle`, which only changes a row that still belongs to
 * this run and is not yet terminal. A browser receives the saved projection and cannot
 * terminalize a daemon run through the store (`tenant-scope.ts`). A stale attempt cannot checkpoint or settle after its CAS fence.
 *
 * Why finalization stays in the API: the accepted row, principal and attempt meet here, and a
 * daemon cannot finalize its own death. The daemon saves early session locators and mutation
 * barriers through the same guarded persistence ports; projection recovery remains API-owned.
 */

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

/**
 * @complexity O(frame bytes + serialized checkpoint bytes) per run; O(collected events) space,
 *   with one open daemon connection and at most one pending checkpoint per in-flight run.
 */
export function createAssistantRunFinalizer(options: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  return createEngineRunFinalizer(engineOptionsFor(options), {});
}
