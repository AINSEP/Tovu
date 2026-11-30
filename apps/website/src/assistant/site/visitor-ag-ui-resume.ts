import type { FrontendSessionOwner } from "@jini-ai/core/contracts/site/daemon";
import { createAgUiResumeRegistry, type AgUiResumeRecord } from "@jini-ai/chat/server/ag-ui/resume";
import type { SchedulerPort } from "@jini-ai/daemon/scheduler";

/**
 * @file The AG-UI visitor approval handoff (P6-T2.T): a bounded, process-local table of approvals
 * whose HTTP segment already ended with an interrupt, and the one way back into each of them.
 *
 * The pause is a one-use right to answer an already-running call. It never starts, recreates or
 * re-describes that call: the resume body supplies only a decision, and the model result, tool
 * name, arguments and approval owner all stay with the held execution. The challenge (interrupt
 * id) addresses a decision but cannot authenticate it; authority is the signed guest/tab owner the
 * route resolved, compared with the owner bound at park.
 */

/** The one refusal for missing, expired, foreign, mismatched, replayed and ownerless answers, so a
 *  probe learns nothing about whose approval an id belongs to. */
export const VISITOR_APPROVAL_EXPIRED = "This request expired. Ask again.";

/** How a parked approval ended without being resumed. */
export type VisitorApprovalEnd = "expired" | "stopped" | "shutdown";

/** Typed handle to the existing execution; never serialized, never derived from a request body. */
export interface HeldVisitorApproval<Segment> {
  /** Quota key (the client address). A cap input, not authority. */
  readonly quotaKey: string;
  /** Moves the still-running provider turn onto the resume response's segment. */
  attach(required: { segment: Segment }, optional?: Record<string, never>): void;
  /** Ends the held execution (abort + release) when nobody will ever answer it. */
  cleanup(required: { reason: VisitorApprovalEnd }, optional?: Record<string, never>): void;
}

/** The existing bound confirmation op: settles the exact challenge for the exact owner, once. */
export type ConfirmVisitorApproval = (
  required: { challengeId: string; allow: boolean; owner: FrontendSessionOwner }, optional?: Record<string, never>,
) => Promise<boolean>;

interface ParkedVisitorApproval<Segment> {
  readonly owner: FrontendSessionOwner;
  readonly held: HeldVisitorApproval<Segment>;
}

type Empty = Record<string, never>;
type ReportError = (required: { error: unknown }, optional?: Empty) => void;
type SegmentIds = { threadId: string; parentRunId: string; runId: string };

export interface VisitorAgUiResume<Segment> {
  parkVisitorApproval(required: {
    owner: FrontendSessionOwner; threadId: string; runId: string; interruptId: string;
    held: HeldVisitorApproval<Segment>; abandonAtMs: number;
  }, optional?: Empty): boolean;
  resumeVisitorApproval(required: {
    input: unknown; owner: FrontendSessionOwner | null; attachResponse: (required: SegmentIds) => Segment;
  }, optional?: Empty): Promise<"resumed" | "stopped" | "expired">;
  abandonVisitorApproval(required: { interruptId: string; reason: VisitorApprovalEnd }, optional?: Empty): void;
  shutdownVisitorApprovals(required?: Empty, optional?: Empty): void;
}

const MAX_HELD = 20;
const MAX_HELD_PER_QUOTA_KEY = 2;

/** Unambiguous key for the signed guest/tab identity. The IP is only a quota key. */
function ownerKey({ owner }: { owner: FrontendSessionOwner }, _optional = {}): string {
  return JSON.stringify([owner.workspaceId, owner.principalId, owner.tabId]);
}

async function denyVisitorApproval(
  { confirm, challengeId, owner, reportError }: {
    confirm: ConfirmVisitorApproval; challengeId: string; owner: FrontendSessionOwner; reportError: ReportError;
  },
  _optional = {},
): Promise<void> {
  try {
    await confirm({ challengeId, allow: false, owner });
  } catch (error) {
    reportError({ error });
  }
}

type VisitorApprovalRecord<Segment> = AgUiResumeRecord<ParkedVisitorApproval<Segment>>;
type VisitorApprovalPorts = { confirm: ConfirmVisitorApproval; reportError: ReportError };

function denyAndEndVisitorApproval<Segment>(
  { entry, reason, confirm, reportError }: VisitorApprovalPorts & { entry: VisitorApprovalRecord<Segment>; reason: VisitorApprovalEnd },
  _optional = {},
): void {
  const { owner, held } = entry.state;
  // Request the denial once, then abort without waiting. An exchange refusal or failure must
  // neither leave the provider held nor let it continue on a cancelled delivery.
  void denyVisitorApproval({ confirm, challengeId: entry.interruptId, owner, reportError });
  held.cleanup({ reason });
}

async function resumeHeldVisitorApproval<Segment>(
  { entry, runId, decision, attachResponse, confirm, reportError }: VisitorApprovalPorts & {
    entry: VisitorApprovalRecord<Segment>; runId: string; decision: "allow" | "deny";
    attachResponse: (required: SegmentIds) => Segment;
  },
  _optional = {},
): Promise<"resumed" | "expired"> {
  const { threadId, parentRunId, interruptId, state } = entry;
  try {
    state.held.attach({ segment: attachResponse({ threadId, parentRunId, runId }) });
  } catch (error) {
    // Claim removed the expiry timer. Without a response, deny the still-unanswered call and
    // release it here; the registry can no longer discover it during expiry or shutdown.
    denyAndEndVisitorApproval({ entry, reason: "expired", confirm, reportError });
    throw error;
  }
  let settled = false;
  try {
    settled = await confirm({ challengeId: interruptId, allow: decision === "allow", owner: state.owner });
    return settled ? "resumed" : "expired";
  } finally {
    // The bound exchange already ended. The new segment will not receive provider output.
    // A rejection can occur after the decision was accepted. Abort the held turn without sending
    // a second decision, and let the route report the original failure and close its response.
    if (!settled) state.held.cleanup({ reason: "expired" });
  }
}

/** Bind one-use claims to a held provider call, without opening a new turn on resume. */
export function createVisitorAgUiResume<Segment>(
  { nowMs, scheduler, confirm, reportError }: {
    nowMs: () => number; scheduler: SchedulerPort; confirm: ConfirmVisitorApproval; reportError: ReportError;
  },
  _optional = {},
): VisitorAgUiResume<Segment> {
  const registry = createAgUiResumeRegistry<ParkedVisitorApproval<Segment>>({
    caps: { global: MAX_HELD, perScope: MAX_HELD_PER_QUOTA_KEY }, nowMs,
    schedule: (required) => scheduler.schedule(required),
    onAbandon: (required) => denyAndEndVisitorApproval({ ...required, confirm, reportError }),
  });

  return {
    parkVisitorApproval({ owner, threadId, runId, interruptId, held, abandonAtMs }, _optional = {}): boolean {
      return registry.park({ ownerKey: ownerKey({ owner }), scopeKey: held.quotaKey, threadId, parentRunId: runId,
        interruptId, expiresAtMs: abandonAtMs, state: { owner, held } });
    },

    async resumeVisitorApproval({ input, owner, attachResponse }, _optional = {}): Promise<"resumed" | "stopped" | "expired"> {
      if (!owner) return "expired";
      const claimed = registry.claim({ input, ownerKey: ownerKey({ owner }) });
      if (!claimed) return "expired";
      const { entry, runId, decision } = claimed;
      if (decision === "cancelled") {
        denyAndEndVisitorApproval({ entry, reason: "stopped", confirm, reportError });
        return "stopped";
      }
      return resumeHeldVisitorApproval({ entry, runId, decision, attachResponse, confirm, reportError });
    },

    abandonVisitorApproval(required, _optional = {}): void { registry.abandon(required); },
    shutdownVisitorApprovals(_required = {}, _optional = {}): void { registry.shutdown({}); },
  };
}
