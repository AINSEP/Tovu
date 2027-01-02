/**
 * @file The approval cards a CLI run in the site chat needs: before a native delete on this computer,
 * and before a personal MCP server's tool spends, posts, sends or deletes. The executor refuses a
 * full-access run that has no delete card, so the site scope passes these to every run; a scheduled
 * run states that it is unattended instead (`agent-daemon-run-launch.ts`), so nothing waits on a card.
 */
import type { ToolExecutionContext } from "@jini-ai/core";
import type { CreateAgentExecutorOptions, RunLifecycle } from "@jini-ai/daemon";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createCliCardApprovals } from "#src/assistant/agent-session-preset";

import { askOnConfirmationCard } from "#src/contracts/core/ask-on-confirmation-card";

export function createSiteCliApprovals({ surfaceExchanges, lifecycle, principalOfRun, randomUUID }: {
  surfaceExchanges: SurfaceExchangeStore;
  lifecycle: Pick<RunLifecycle, "suspendSlowRunNotice" | "resumeSlowRunNotice"> & { emit: (...args: Parameters<RunLifecycle["emit"]>) => unknown };
  principalOfRun: (required: { runId: string }) => ToolExecutionContext["principal"] | undefined;
  randomUUID: () => string;
}, _optional = {}): Required<Pick<CreateAgentExecutorOptions, "personalToolApproval" | "nativeDeleteApproval">> {
  return createCliCardApprovals({
    newId: randomUUID,
    principalFor: ({ runId }) => {
      const principal = principalOfRun({ runId });
      // Only the person who started the run may answer its card, so there is no fallback.
      if (!principal) throw new Error("This run has no signed-in person who could approve the action.");
      return principal;
    },
    emit: ({ runId, data }) => lifecycle.emit({ runId, input: { event: "agent", data } }),
    ask: async ({ context, spec }) => {
      const runId = context.run.id;
      lifecycle.suspendSlowRunNotice({ runId });
      try {
        return await askOnConfirmationCard({ context, surfaceExchanges: { surfaceExchanges }, spec });
      } finally {
        lifecycle.resumeSlowRunNotice({ runId });
      }
    },
  });
}
