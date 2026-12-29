/** Tovu notice copy and run-id policy over Jini's browser-safe run-event owner. */

import * as owner from "@jini-ai/chat/core/run-events";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import type { RunFrameOutcome, RunFrameCarry } from "@jini-ai/core/contracts/site/core-run-events";

export function terminalReasonNotice({ reason }: { reason: string }, _options = {}): AgentEvent | null { return owner.terminalReasonNotice({ reason, notice: RUN_NOTICES.toolStepLimit }, {}); }

export function terminalOutcomeNotice({ raw }: { raw: string | undefined }, _options = {}): AgentEvent | null { return owner.terminalOutcomeNotice({ raw, notices: RUN_NOTICES }, {}); }

/** Run-id prefixes minted for runs the agent daemon does not hold: BYOK turns (`byok:`) and AG-UI
 *  turns (`agui:`). Mirrors `assistant-transport.ts`'s `BYOK_RUN_ID_PREFIX` and
 *  `assistant-transport-ag-ui.ts`'s `AG_UI_RUN_ID_PREFIX`. */
const NON_DAEMON_RUN_ID_PREFIXES = ["byok:", "agui:"] as const;

export function isDaemonRunId({ runId }: { runId: string }, _options = {}): boolean { return owner.isDaemonRunId({ runId, excludedPrefixes: NON_DAEMON_RUN_ID_PREFIXES }, {}); }

/** `carry`: one fresh `{}` per daemon connection, so a split echo line's later chunks are dropped too. */
export function translateRunFrame({ kind, raw }: { kind: string; raw: string | undefined }, { carry }: { carry?: RunFrameCarry } = {}): RunFrameOutcome { return owner.translateRunFrame({ kind, raw, notices: RUN_NOTICES }, carry ? { carry } : {}); }

/** What stopped the agent, in a sentence a person can read and quote to support. Only a well-formed
 * code or signal is shown, so the notice never prints "none" or other daemon text; with neither,
 * the sentence is left out. The daemon's `resumable` flag is not shown: the guidance sentence
 * already carries what it means. */
function stopSentence({ outcome }: { outcome: { code: string; signal: string } }, _options = {}): string {
  const parts = [
    /^-?\d{1,10}$/.test(outcome.code) ? `exit code ${outcome.code}` : "",
    /^SIG[A-Z0-9]{2,12}$/.test(outcome.signal) ? `signal ${outcome.signal}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `The agent stopped with ${parts.join(" and ")}.` : "";
}

export const RUN_NOTICES: owner.RunNotices = {
  toolStepLimit: { kind: "status", label: "Stopped early — tool-step limit reached", detail: "This turn used all the tool steps allowed for one message, so it may be unfinished. Ask it to continue to pick up where it left off." },
  interrupted: { kind: "status", label: "Run interrupted" },
  neverStarted: { kind: "status", label: "Run failed before the agent started", detail: "No work started. Try sending your message again." },
  canceledLabel: "Run canceled",
  failedLabel: "Run failed — the agent process exited without answering",
  terminalDetail: ({ outcome }) => {
    if (outcome.status === "canceled") return "Any changes already made are still in place.";
    const guidance = outcome.resumable === "yes" ? "Check what finished before asking the assistant to continue."
      : "Check what finished before trying again.";
    return [guidance, stopSentence({ outcome })].filter(Boolean).join(" ");
  },
};
