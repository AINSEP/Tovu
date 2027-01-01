/**
 * @file The approval ports an agent CLI run needs, built one way for the site chat and the desktop
 * chat: before a native delete on this computer, and before a personal MCP server's tool spends,
 * posts, sends or deletes. The executor refuses both when a host passes no ports. Each host supplies
 * who may answer, how events reach its chat, and how one card is shown and answered.
 */
import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { CreateAgentExecutorOptions } from "@jini-ai/daemon";
import type { RunAgentPayload } from "@jini-ai/protocol";
import { createSiteAgentPermissionApprovals } from "./personal-connected-tool-approval.js";

export type CliApprovalContext = ToolExecutionContext & ToolExecutionOptions;
type HumanConfirm = Parameters<typeof createSiteAgentPermissionApprovals<CliApprovalContext, unknown>>[0]["humanConfirm"];

export interface CliApprovalHost {
  newId: () => string;
  /** The only person who may answer this run's card. Throws when the run has none. */
  principalFor: (required: { runId: string }) => ToolExecutionContext["principal"];
  emit: (required: { runId: string; data: RunAgentPayload }) => unknown;
  /** Show one card and wait for its answer. */
  ask: (required: Pick<Parameters<HumanConfirm["ask"]>[0], "context" | "spec">) => ReturnType<HumanConfirm["ask"]>;
}

/** Binds both approval ports to one host's chat. @complexity O(1) per call beyond the host's card. */
export function createCliCardApprovals(
  { newId, principalFor, emit, ask }: CliApprovalHost, _optional = {},
): Required<Pick<CreateAgentExecutorOptions, "personalToolApproval" | "nativeDeleteApproval">> {
  return createSiteAgentPermissionApprovals<CliApprovalContext, unknown>({
    surfaceExchanges: undefined,
    contextFor: ({ runId, signal }) => {
      const principal = principalFor({ runId });
      const toolUseId = newId();
      return { executionId: toolUseId, principal, run: { id: runId }, input: {}, signal,
        emitSurface: async (emission) => {
          await emit({ runId, data: { ...emission.payload, type: emission.channel, toolUseId } as RunAgentPayload });
        } };
    },
    humanConfirm: { ask: async ({ context, spec }) => {
      const runId = context.run.id;
      const toolUseId = context.executionId;
      // The chat places a card under the tool call it belongs to.
      await emit({ runId, data: { type: "tool_use", id: toolUseId, name: spec.toolId, input: {} } });
      try {
        return await ask({ context, spec });
      } finally {
        await emit({ runId, data: { type: "tool_result", toolUseId, content: "Approval request reviewed." } });
      }
    } },
  });
}
