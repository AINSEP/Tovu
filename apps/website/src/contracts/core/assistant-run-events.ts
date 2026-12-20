/** Tovu notice copy and run-id policy over Jini's browser-safe run-event owner. */

import * as owner from "@jini-ai/chat/core/run-events";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import type { RunFrameOutcome, RunFrameCarry } from "@jini-ai/core/contracts/site/core-run-events";

export function terminalReasonNotice({ reason }: { reason: string }, _options = {}): AgentEvent | null { return owner.terminalReasonNotice({ reason, notice: RUN_NOTICES.toolStepLimit }, {}); }

export function terminalOutcomeNotice({ raw }: { raw: string | undefined }, _options = {}): AgentEvent | null { return owner.terminalOutcomeNotice({ raw, notices: DAEMON_RUN_NOTICES }, {}); }

/** Run-id prefixes minted for runs the agent daemon does not hold: BYOK turns (`byok:`) and AG-UI
 *  turns (`agui:`). Mirrors `assistant-transport.ts`'s `BYOK_RUN_ID_PREFIX` and
 *  `assistant-transport-ag-ui.ts`'s `AG_UI_RUN_ID_PREFIX`. */
const NON_DAEMON_RUN_ID_PREFIXES = ["byok:", "agui:"] as const;

export function isDaemonRunId({ runId }: { runId: string }, _options = {}): boolean { return owner.isDaemonRunId({ runId, excludedPrefixes: NON_DAEMON_RUN_ID_PREFIXES }, {}); }

/** `carry`: one fresh `{}` per daemon connection, so a split echo line's later chunks are dropped too. */
export function translateRunFrame({ kind, raw }: { kind: string; raw: string | undefined }, { carry }: { carry?: RunFrameCarry } = {}): RunFrameOutcome { return owner.translateRunFrame({ kind, raw, notices: DAEMON_RUN_NOTICES }, carry ? { carry } : {}); }

export const RUN_NOTICES: owner.RunNotices = {
  toolStepLimit: { kind: "status", label: "Stopped early — tool-step limit reached", detail: "This turn used all the tool steps allowed for one message, so it may be unfinished. Ask it to continue to pick up where it left off." },
  interrupted: { kind: "status", label: "Run interrupted" },
  neverStarted: { kind: "status", label: "Run failed before the agent started", detail: "No work started. Try sending your message again." },
  canceledLabel: "Run canceled",
  failedLabel: "Run failed — the agent process exited without answering",
  terminalDetail: ({ outcome }) => {
    if (outcome.status === "canceled") return "Any changes already made are still in place.";
    return outcome.resumable === "yes" ? "Check what finished before asking the assistant to continue."
      : "Check what finished before trying again.";
  },
};

/** Durable daemon turns carry bounded process diagnostics beside the operator’s next step. */
export const DAEMON_RUN_NOTICES: owner.RunNotices = {
  ...RUN_NOTICES,
  terminalDetail: ({ outcome }) => {
    const nextStep = RUN_NOTICES.terminalDetail({ outcome });
    const code = /^-?\d+$/.test(outcome.code) ? outcome.code : "none";
    const signal = /^SIG[A-Z0-9]{1,12}$/.test(outcome.signal) ? outcome.signal : "none";
    return `${nextStep} (exit code ${code}, signal ${signal}, resumable ${outcome.resumable})`;
  },
};
