import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createAgUiResumeRegistry, type AgUiApprovalCard } from "@jini-ai/chat/server/ag-ui/resume";
import type { SchedulerPort } from "@jini-ai/daemon/scheduler";

/**
 * @file The admin AG-UI approval handoff (P6-T2.T step 4): a bounded, process-local table of
 * approval cards whose HTTP segment already ended with an AG-UI interrupt, and the one way back
 * into each of them. The admin mirror of `site/visitor-ag-ui-resume.ts`.
 *
 * The daemon owns the live exchange: the held tool call keeps waiting in the daemon's surface
 * exchange store, and the only thing this table may do with it is answer it once through the
 * daemon's existing guarded answer (`mcp-ui/tool-calls`, bound to the run principal). The resume
 * body supplies a decision and an address, never the tool, the exchange or the owner — those were
 * recorded at park from the server-side daemon stream and the authenticated session.
 */

/** The one refusal for missing, expired, foreign, mismatched, replayed and ownerless answers, so a
 *  probe learns nothing about whose approval an id belongs to. */
export const ADMIN_APPROVAL_EXPIRED = "This request expired. Ask again.";

/** The daemon's existing guarded answer for one exchange, as the given principal. True when the
 *  daemon accepted the answer (the held call received it). */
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

type AdminRedemption = "expired" | { kind: "resumed"; checkpoint: AdminApprovalCheckpoint; runId: string };

type Empty = Record<string, never>;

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

/** Bind Jini's one-use approval registry to the owner and guarded daemon exchange. */
export function createAdminAgUiApprovals(
  { nowMs, scheduler, newInterruptId, answerExchange }: {
    nowMs: () => number; scheduler: SchedulerPort; newInterruptId: () => string; answerExchange: AnswerAdminExchange;
  },
  _optional = {},
): AdminAgUiApprovals {
  const registry = createAgUiResumeRegistry<ParkedAdminApproval>({
    caps: { global: MAX_PARKED, perScope: MAX_PARKED_PER_OWNER },
    nowMs,
    schedule: (required) => scheduler.schedule(required),
    // Expiry, Stop and shutdown only forget the checkpoint. The daemon owns the exchange.
    onAbandon: () => {},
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
        allow: claimed.decision === "allow" }).catch((error: unknown) => {
        console.warn("Could not deliver the approval answer", describeErrorForLog({ err: error }));
        return false;
      });
      if (!answered) return "expired";
      return { kind: "resumed", runId: claimed.runId,
        checkpoint: { owner, threadId, parentRunId, daemonRunId, ...(cursor ? { cursor } : {}) } };
    },

    settleAdminApprovalsOnStop({ owner, daemonRunId }, _optional = {}): number {
      return registry.abandonWhere({ reason: "stopped", matches: (entry) => entry.ownerKey === owner && entry.state.daemonRunId === daemonRunId });
    },

    shutdownAdminApprovals(_required = {}, _optional = {}): void { registry.shutdown({}); },
  };
}
