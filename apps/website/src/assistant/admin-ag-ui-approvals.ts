import { createAgUiResumeRegistry, type AgUiApprovalCard } from "@jini-ai/chat/server/ag-ui/resume";
import type { SchedulerPort } from "@jini-ai/daemon/scheduler";
import { tryRecordFailureReference, type ErrorReporter } from "@jini-ai/core/errors/reporter";

/**
 * @file The admin AG-UI approval handoff (P6-T2.T step 4): a bounded, process-local table of
 * approval cards whose HTTP segment already ended with an AG-UI interrupt, and the one way back
 * into each of them. The admin mirror of `site/visitor-ag-ui-resume.ts`.
 *
 * The live exchange owns the held tool call: a SITE tool parks in the site server's own exchange
 * store, a frontend `page.*` tool in the daemon's. This table only answers it once, through the
 * existing guarded answer (`mcp-ui/tool-calls`, bound to the run principal), trying the site's
 * store before the daemon's. The resume body supplies a decision and an address, never the tool,
 * the exchange or the owner — those were recorded at park from the server-side daemon stream and
 * the authenticated session.
 *
 * On timeout we deny a still-live exchange and keep only the incident reference for a late
 * resume. Stop and shutdown have their own cancellation paths.
 */

/** Common refusal text. Only a verified owner can receive an incident reference. */
export const ADMIN_APPROVAL_EXPIRED = "This request expired. Ask again.";

/** The existing guarded answer for one exchange, as the given principal. True when the parked
 *  exchange accepted the answer (the held call received it), wherever that exchange lives. */
export type AnswerAdminExchange = (
  required: { owner: string; toolId: string; exchangeId: string; allow: boolean }, optional?: Record<string, never>,
) => Promise<boolean>;

/** Where a resumed segment continues: the original thread, the interrupted AG-UI run, the daemon
 *  run behind it and the stream cursor at the interrupt (so nothing already shown repeats). */
interface AdminApprovalCheckpoint {
  readonly owner: string;
  readonly threadId: string;
  readonly parentRunId: string;
  readonly daemonRunId: string;
  readonly cursor?: string;
}

interface ParkedAdminApproval {
  readonly daemonRunId: string;
  readonly cursor?: string;
  readonly card: AgUiApprovalCard;
}

type AdminRedemption = "expired" | { kind: "answer-failed"; errorId?: string }
  | { kind: "timed-out"; errorId: string }
  | { kind: "resumed"; checkpoint: AdminApprovalCheckpoint; runId: string };

type Empty = Record<string, never>;
/** The host's one incident path, narrowed to recording. A failure to record never changes an answer. */
type ReportError = Pick<ErrorReporter, "record">;

export interface AdminAgUiApprovals {
  parkAdminApproval(required: {
    owner: string; threadId: string; runId: string; daemonRunId: string; card: AgUiApprovalCard; cursor?: string;
  }, optional?: Empty): string | undefined;
  redeemAgUiApproval(required: { input: unknown; owner: string }, optional?: Empty): Promise<AdminRedemption>;
  settleAdminApprovalsOnStop(required: { owner: string; daemonRunId: string }, optional?: Empty): number;
  shutdownAdminApprovals(required?: Empty, optional?: Empty): void;
}

const MAX_PARKED = 50;
const MAX_PARKED_PER_OWNER = 4;
const MAX_WAIT_MS = 15 * 60_000;
const DENY_LEAD_MS = 1_000;

/** Records one approval fault under the host's real incident path and returns its id.
 *  A reporter that throws (or none) leaves the answer unchanged, exactly as the route boundary does. */
function recordApprovalFault(
  { reportError, operation, card }: {
    reportError: ReportError | undefined; operation: string; card: AgUiApprovalCard;
  },
  _optional: Record<string, never> = {},
): string | undefined {
  const error = new Error(operation === "assistant.approval-timeout"
    ? `The parked approval for "${card.toolId}" expired before it was answered.`
    : `The parked approval for "${card.toolId}" could not be answered or denied at its exchange.`);
  return tryRecordFailureReference({ error, operation, step: operation }, { reporter: reportError });
}

/** Bind Jini's one-use approval registry to the owner and guarded exchange. */
export function createAdminAgUiApprovals(
  { nowMs, scheduler, newInterruptId, answerExchange, reportError }: {
    nowMs: () => number; scheduler: SchedulerPort; newInterruptId: () => string; answerExchange: AnswerAdminExchange;
    reportError?: ReportError;
  },
  _optional = {},
): AdminAgUiApprovals {
  const deliver: AnswerAdminExchange = async (answer) => {
    try { return await answerExchange(answer); }
    catch { return false; }
  };
  const registryOptions = {
    caps: { global: MAX_PARKED, perScope: MAX_PARKED_PER_OWNER },
    nowMs,
    schedule: scheduler.schedule.bind(scheduler),
  };
  // Reuse the same one-use address checks without retaining the card or occupying an approval slot.
  const timeouts = createAgUiResumeRegistry<{ errorId: string; daemonRunId: string }>({
    ...registryOptions, onAbandon: () => {},
  });
  const registry = createAgUiResumeRegistry<ParkedAdminApproval>({
    ...registryOptions,
    onAbandon: ({ entry, reason }) => {
      if (reason !== "expired") return;
      const { card, daemonRunId } = entry.state;
      // A delayed timer or a lazy expiry during claim can run after the store closed the exchange.
      // Delivering then would turn a local timeout into a spurious daemon request.
      if (card.expiresAtMs === undefined || nowMs() < card.expiresAtMs) {
        void deliver({ owner: entry.ownerKey, toolId: card.toolId, exchangeId: card.exchangeId, allow: false })
          .then(answered => {
            if (!answered) recordApprovalFault({ reportError, operation: "assistant.approval-deny", card });
          });
      }
      const errorId = recordApprovalFault({ reportError, operation: "assistant.approval-timeout", card });
      if (errorId) timeouts.park({ ...entry, state: { errorId, daemonRunId }, expiresAtMs: nowMs() + MAX_WAIT_MS });
    },
  });
  return {
    parkAdminApproval({ owner, threadId, runId, daemonRunId, card, cursor }, _optional = {}): string | undefined {
      const interruptId = newInterruptId();
      const now = nowMs();
      const deadline = card.expiresAtMs ?? Number.POSITIVE_INFINITY;
      if (deadline <= now) return undefined;
      // The store checks the clock even before its own timer fires. Leave delivery time while
      // preserving at least half of the remaining window on a short-lived card.
      const lead = Math.min(DENY_LEAD_MS, Math.floor((deadline - now) / 2));
      const expiresAtMs = Math.min(deadline - lead, now + MAX_WAIT_MS);
      const parked = registry.park({ ownerKey: owner, scopeKey: owner, threadId, parentRunId: runId, interruptId, expiresAtMs,
        state: { daemonRunId, card, ...(cursor ? { cursor } : {}) } });
      return parked ? interruptId : undefined;
    },

    async redeemAgUiApproval({ owner, input }, _optional = {}): Promise<AdminRedemption> {
      const claimed = registry.claim({ input, ownerKey: owner });
      if (!claimed) {
        const timeout = timeouts.claim({ input, ownerKey: owner });
        return timeout ? { kind: "timed-out", errorId: timeout.entry.state.errorId } : "expired";
      }
      const { threadId, parentRunId, state: { daemonRunId, card, cursor } } = claimed.entry;
      // Claim first: a transport failure must never leave a replayable right to answer.
      const answered = await deliver({ owner, toolId: card.toolId, exchangeId: card.exchangeId,
        allow: claimed.decision === "allow" });
      if (!answered) {
        // The claim was real: this is a fault to record, not the plain refusal a probe gets.
        const errorId = recordApprovalFault({ reportError, operation: "assistant.approval-answer", card });
        return { kind: "answer-failed", ...(errorId ? { errorId } : {}) };
      }
      return { kind: "resumed", runId: claimed.runId,
        checkpoint: { owner, threadId, parentRunId, daemonRunId, ...(cursor ? { cursor } : {}) } };
    },

    settleAdminApprovalsOnStop({ owner, daemonRunId }, _optional = {}): number {
      timeouts.abandonWhere({ reason: "stopped", matches: (entry) => entry.ownerKey === owner && entry.state.daemonRunId === daemonRunId });
      return registry.abandonWhere({ reason: "stopped", matches: (entry) => entry.ownerKey === owner && entry.state.daemonRunId === daemonRunId });
    },

    shutdownAdminApprovals(_required = {}, _optional = {}): void {
      registry.shutdown({});
      timeouts.shutdown({});
    },
  };
}
