/**
 * @file The approval cards the desktop chat's CLI needs: before a native delete on this computer, and
 * before a personal MCP server's tool spends, posts, sends or deletes. Without these ports the
 * executor refuses both. Cards are answered over IPC, so Jini's HTTP-answered card set does not fit.
 * The executor itself pauses the slow-run notice while a card waits.
 */
import { randomUUID } from "node:crypto";
import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import { createAgentExecutor, type CreateAgentExecutorOptions, type RunLifecycle } from "@jini-ai/daemon";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { notConfirmedResult, requireHumanConfirm } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import { createSiteAgentPermissionApprovals } from "../../website/src/assistant/personal-connected-tool-approval.ts";
import type { RunAgentPayload } from "@jini-ai/protocol";
import { buildConfirmationSurface } from "@jini-ai/ui/mcp-ui/surfaces";

import { DesktopIpcRefusal } from "./desktop-ipc-failure.ts";

type CardContext = ToolExecutionContext & ToolExecutionOptions;
type Surfaces = { surfaceExchanges: SurfaceExchangeStore };
type CardRender = Parameters<typeof requireHumanConfirm>[0]["render"];
type SurfaceAnswer = { toolName: string; params: Record<string, unknown> };

const REFUSAL = "Unknown or expired approval";

const renderCard: CardRender = ({ spec, exchange }) => {
  const answer = (decision: "confirm" | "cancel") => ({ toolName: spec.toolId, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, decision } });
  return buildConfirmationSurface({
    uri: `ui://tovu/desktop-approval/${exchange.id}`,
    title: spec.title,
    ...(spec.description ? { description: spec.description } : {}),
    details: spec.details,
    ...(spec.detailDisclosure ? { detailDisclosure: spec.detailDisclosure } : {}),
    ...(spec.warning ? { warning: spec.warning } : {}),
    danger: spec.danger ?? false,
    confirm: { label: spec.confirmLabel, ...answer("confirm") },
    cancel: { label: "Cancel", ...answer("cancel") },
    expiresAtMs: exchange.expiresAtMs(),
  });
};

function approvalPorts(
  { surfaces, principal, lifecycle }: { surfaces: SurfaceExchangeStore; principal: ToolExecutionContext["principal"]; lifecycle: Pick<RunLifecycle, "emit"> },
  _optional = {},
): Pick<CreateAgentExecutorOptions, "personalToolApproval" | "nativeDeleteApproval"> {
  return createSiteAgentPermissionApprovals<CardContext, Surfaces>({
    surfaceExchanges: { surfaceExchanges: surfaces },
    contextFor: ({ runId, signal }) => {
      const toolUseId = randomUUID();
      return { executionId: toolUseId, principal, run: { id: runId }, input: {}, signal,
        emitSurface: async (emission) => {
          await lifecycle.emit({ runId, input: { event: "agent", data: { ...emission.payload, type: emission.channel, toolUseId } as RunAgentPayload } });
        } };
    },
    humanConfirm: { ask: async ({ context, surfaceExchanges, spec }) => {
      const { id: runId } = context.run;
      const toolUseId = context.executionId;
      const emit = (data: RunAgentPayload) => lifecycle.emit({ runId, input: { event: "agent", data } });
      // The chat places a card under the tool call it belongs to.
      await emit({ type: "tool_use", id: toolUseId, name: spec.toolId, input: {} });
      try {
        const outcome = await requireHumanConfirm({ ctx: context, surfaces: surfaceExchanges, spec, render: renderCard,
          // The delete grant is a site permission; here the card's answer is the operator's own.
          requireDeleteGrant: async () => {},
        }, context.emitSurface ? { emitSurface: context.emitSurface } : {});
        return outcome.confirmed ? { confirmed: true } : { confirmed: false, result: notConfirmedResult(outcome) };
      } finally {
        await emit({ type: "tool_result", toolUseId, content: "Approval request reviewed." });
      }
    } },
  });
}

/**
 * The desktop chat's cards: an executor factory for the assistant host, and the answer to any card.
 * A card another feature drew (site tools) is passed to `answerElsewhere`.
 */
export function createDesktopCliApprovals(
  { principal, clock }: { principal: ToolExecutionContext["principal"]; clock: Parameters<typeof createSurfaceExchangeStore>[0]["clock"] },
  { answerElsewhere, createExecutor = createAgentExecutor }: {
    answerElsewhere?: (required: SurfaceAnswer) => Promise<unknown>;
    createExecutor?: typeof createAgentExecutor;
  } = {},
) {
  const surfaces = createSurfaceExchangeStore({ clock, scheduler: createTimeoutScheduler({}),
    idGenerator: { newId: () => randomUUID() }, defaultChannel: "mcp-ui" });

  const makeAgentExecutor: typeof createAgentExecutor = (required, options = {}) =>
    createExecutor(required, { ...options, ...approvalPorts({ surfaces, principal, lifecycle: required.lifecycle }) });

  async function answerSurface({ toolName, params }: SurfaceAnswer, _optional = {}): Promise<unknown> {
    const exchangeId = params?.[SURFACE_EXCHANGE_ID_PARAM];
    if (typeof exchangeId === "string") {
      const delivered = surfaces.deliver({ exchangeId, principalId: principal.id, params }, { toolId: toolName });
      if (delivered.ok) return { delivered: true };
      // A card of ours answered for the wrong tool must not be offered to anyone else.
      if (delivered.reason !== "unknown-or-closed") throw new DesktopIpcRefusal(REFUSAL);
    }
    if (params && answerElsewhere) return answerElsewhere({ toolName, params });
    throw new DesktopIpcRefusal(REFUSAL);
  }

  return { makeAgentExecutor, answerSurface };
}
