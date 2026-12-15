import { createAgUiResumeRegistry, type AgUiApprovalCard } from "@jini-ai/chat/server/ag-ui/resume";
import type { SchedulerPort } from "@jini-ai/daemon/scheduler";
import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";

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
 * A timeout is settled here too: the checkpoint's expiry denies the parked exchange, because no
 * other owner ends it (Stop cancels the run, shutdown closes the daemon). Every timeout and every
 * failed answer is recorded as a real incident; the all-zero placeholder is never an answer.
 */

/** The one refusal for missing, expired, foreign, mismatched, replayed and ownerless answers, so a
 *  probe learns nothing about whose approval an id belongs to. */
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

/** `answer-failed`: the claim was real but the daemon could not be told, so the held call is
 *  still pending. `errorId` is the recorded incident's id when the host reporter could write one. */
type AdminRedemption = "expired" | { kind: "answer-failed"; errorId?: string } | { kind: "resumed"; checkpoint: AdminApprovalCheckpoint; runId: string };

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

/** Records one approval fault under the host's real incident path and returns its id.
 *  A reporter that throws (or none) leaves the answer unchanged, exactly as the route boundary does. */
function recordApprovalFault(
  { reportError, operation, card }: {
    reportError: ReportError | undefined; operation: string; card: AgUiApprovalCard;
  },
  _optional: Record<string, never> = {},
): string | undefined {
  if (!reportError) return undefined;
  try {
    // The tool id is safe catalog vocabulary, so it belongs in the diagnostic; the owner and the
    // exchange are coordinates the host record's own labels drop, so they are not smuggled in here.
    const error = new Error(operation === "assistant.approval-timeout"
      ? `The parked approval for "${card.toolId}" expired before it was answered.`
      : `The parked approval for "${card.toolId}" could not be answered or denied at its exchange.`);
    const { errorId } = reportError.record({ error, operation, step: operation });
    // The placeholder means nothing was recorded; it is never offered as a reference.
    return errorId === UNAVAILABLE_ERROR_ID ? undefined : errorId;
  } catch { return undefined; }
}

/** Expiry is the one abandonment where nobody else ends the exchange: Stop cancels the run and
 *  shutdown closes the daemon, but a timeout leaves the held call waiting. Deny it once so the call
 *  settles and the pending approval no longer blocks later work. */
function expireParked(
  { answerExchange, reportError, owner, card }: {
    answerExchange: AnswerAdminExchange; reportError: ReportError | undefined; owner: string; card: AgUiApprovalCard;
  },
  _optional: Record<string, never> = {},
): void {
  recordApprovalFault({ reportError, operation: "assistant.approval-timeout", card });
  const failed = (): void => { recordApprovalFault({ reportError, operation: "assistant.approval-deny", card }); };
  try {
    void answerExchange({ owner, toolId: card.toolId, exchangeId: card.exchangeId, allow: false })
      .then((answered) => { if (!answered) failed(); }, failed);
  } catch { failed(); }
}

/** Bind Jini's one-use approval registry to the owner and guarded daemon exchange.
 *  @param required.reportError The site's incident path: an approval timeout and a failed
 *  answer are real incidents, so the owner is never left hunting a missing id. */
export function createAdminAgUiApprovals(
  { nowMs, scheduler, newInterruptId, answerExchange, reportError }: {
    nowMs: () => number; scheduler: SchedulerPort; newInterruptId: () => string; answerExchange: AnswerAdminExchange;
    reportError?: ReportError;
  },
  _optional = {},
): AdminAgUiApprovals {
  const registry = createAgUiResumeRegistry<ParkedAdminApproval>({
    caps: { global: MAX_PARKED, perScope: MAX_PARKED_PER_OWNER },
    nowMs,
    schedule: (required) => scheduler.schedule(required),
    onAbandon: ({ entry, reason }) => {
      // The registry names Stop and shutdown explicitly; a timer expiry (or no reason) is a timeout.
      const end = (reason as string | undefined) ?? "expired";
      if (end === "expired") expireParked({ answerExchange, reportError, owner: entry.ownerKey, card: entry.state.card });
    },
  });
  return {
    parkAdminApproval({ owner, threadId, runId, daemonRunId, card, cursor }, _optional = {}): string | undefined {
      const interruptId = newInterruptId();
      const expiresAtMs = Math.min(card.expiresAtMs ?? Number.POSITIVE_INFINITY, nowMs() + MAX_WAIT_MS);
      const parked = registry.park({ ownerKey: owner, scopeKey: owner, threadId, parentRunId: runId, interruptId, expiresAtMs,
        state: { daemonRunId, card, ...(cursor ? { cursor } : {}) } });
      return parked ? interruptId : undefined;
    },

    async redeemAgUiApproval({ owner, input }, _optional = {}): Promise<AdminRedemption> {
      const claimed = registry.claim({ input, ownerKey: owner });
      if (!claimed) return "expired";
      const { threadId, parentRunId, state: { daemonRunId, card, cursor } } = claimed.entry;
      // Claim first: a transport failure must never leave a replayable right to answer.
      const answered = await answerExchange({ owner, toolId: card.toolId, exchangeId: card.exchangeId,
        allow: claimed.decision === "allow" }).catch(() => false);
      if (!answered) {
        // The claim was real: this is a fault to record, not the plain refusal a probe gets.
        const errorId = recordApprovalFault({ reportError, operation: "assistant.approval-answer", card });
        return { kind: "answer-failed", ...(errorId ? { errorId } : {}) };
      }
      return { kind: "resumed", runId: claimed.runId,
        checkpoint: { owner, threadId, parentRunId, daemonRunId, ...(cursor ? { cursor } : {}) } };
    },

    settleAdminApprovalsOnStop({ owner, daemonRunId }, _optional = {}): number {
      return registry.abandonWhere({ reason: "stopped", matches: (entry) => entry.ownerKey === owner && entry.state.daemonRunId === daemonRunId });
    },

    shutdownAdminApprovals(_required = {}, _optional = {}): void { registry.shutdown({}); },
  };
}
