/**
 * @file The approval cards a CLI run in the site chat needs: before a native delete on this computer,
 * and before a personal MCP server's tool spends, posts, sends or deletes. The executor refuses a
 * full-access run that has no delete card, so the site scope passes these to every run; a scheduled
 * run states that it is unattended instead (`agent-daemon-run-launch.ts`), so nothing waits on a card.
 */
import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { CreateAgentExecutorOptions, RunLifecycle } from "@jini-ai/daemon";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createAgentPermissionApprovals } from "@jini-ai/mcp/federation/approvals";
import type { RunAgentPayload } from "@jini-ai/protocol";

import { askOnConfirmationCard } from "../../../assistant/external-mcp-call-confirmation.js";
import { tovuFederationMessages, TOVU_MCP_APPROVAL_FINGERPRINT_DOMAIN } from "../../../assistant/mcp-federation/presets.js";

type CardContext = ToolExecutionContext & ToolExecutionOptions;

export function createSiteCliApprovals({ surfaceExchanges, lifecycle, principalOfRun, randomUUID }: {
  surfaceExchanges: SurfaceExchangeStore;
  lifecycle: Pick<RunLifecycle, "emit" | "suspendSlowRunNotice" | "resumeSlowRunNotice">;
  principalOfRun: (required: { runId: string }) => ToolExecutionContext["principal"] | undefined;
  randomUUID: () => string;
}, _optional = {}): Pick<CreateAgentExecutorOptions, "personalToolApproval" | "nativeDeleteApproval"> {
  const emit = ({ runId, data }: { runId: string; data: RunAgentPayload }) => lifecycle.emit({ runId, input: { event: "agent", data } });

  return createAgentPermissionApprovals<CardContext, { surfaceExchanges: SurfaceExchangeStore }>({
    surfaceExchanges: { surfaceExchanges },
    contextFor: ({ runId, signal }) => {
      const principal = principalOfRun({ runId });
      // Only the person who started the run may answer its card, so there is no fallback.
      if (!principal) throw new Error("This run has no signed-in person who could approve the action.");
      const toolUseId = randomUUID();
      return { executionId: toolUseId, principal, run: { id: runId }, input: {}, signal,
        emitSurface: async (emission) => {
          await emit({ runId, data: { ...emission.payload, type: emission.channel, toolUseId } as RunAgentPayload });
        } };
    },
    humanConfirm: { ask: async ({ context, surfaceExchanges: surfaces, spec }) => {
      const runId = context.run.id;
      await emit({ runId, data: { type: "tool_use", id: context.executionId, name: spec.toolId, input: {} } });
      lifecycle.suspendSlowRunNotice({ runId });
      try {
        return await askOnConfirmationCard({ context, surfaceExchanges: surfaces, spec });
      } finally {
        lifecycle.resumeSlowRunNotice({ runId });
        await emit({ runId, data: { type: "tool_result", toolUseId: context.executionId, content: "Approval request reviewed." } });
      }
    } },
  }, { messages: tovuFederationMessages, fingerprintDomain: TOVU_MCP_APPROVAL_FINGERPRINT_DOMAIN });
}
