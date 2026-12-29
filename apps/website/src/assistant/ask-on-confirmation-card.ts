/**
 * @file One Confirm/Cancel card and the person's answer, in the shape Jini's approval gates take.
 * Kept apart from the federated-call confirmer: the daemon asks with this for its CLI's own
 * approvals, and it must not load federation code or the desktop capability.
 */
import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";

import { approvalToolHandler } from "../contracts/core/human-confirm.js";

/** Show the card and wait for the answer. Federated calls and the CLI's own approvals
 * (`server/inbound/assistant`) share it.
 */
export async function askOnConfirmationCard({ context, surfaceExchanges, spec }: {
  context: ToolExecutionContext & ToolExecutionOptions; surfaceExchanges: AssistantSurfaceDeps; spec: HumanConfirmSpec;
}, _optional = {}): Promise<{ confirmed: true; choice?: string } | { confirmed: false; result: ReturnType<typeof notConfirmedResult> }> {
  return approvalToolHandler({ surfaces: surfaceExchanges,
    prepare: async () => spec,
    describe: ({ prepared }) => prepared,
    run: async ({ choice }) => ({ confirmed: true, ...(choice === undefined ? {} : { choice }) }),
  }, { declined: ({ reason }) => ({ confirmed: false, result: notConfirmedResult({ confirmed: false, reason }) }) })(context,
    context.emitSurface ? { emitSurface: context.emitSurface } : {}) as Promise<{ confirmed: true; choice?: string } | { confirmed: false; result: ReturnType<typeof notConfirmedResult> }>;
}
