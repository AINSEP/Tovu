import { createApprovalHandler, isNonArrayRecord, requireInputRecord, ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { pageApprovalOptions } from "@jini-ai/daemon";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import { toolApprovalConfirmation } from "@jini-ai/ui/mcp-ui/surfaces";
import { ADMIN_PAGE_ACTION_CHECK, ADMIN_PAGE_ACTION_QUERY, directPageAction, isAdminPageAction, type AdminPageAction } from "../contracts/headless/index.js";
import { createToolHumanConfirmer } from "./tool-approval-policy.js";

type Execute = Parameters<typeof pageApprovalOptions>[0]["execute"];
type PageActionSnapshot = { revision: number; effect: AdminPageAction; live: boolean };
const RETRY_ON_CURRENT_VIEW = "The admin tab could not verify the current view for this click, so nothing was changed. Retry the action on the current view.";

async function readPageAction({ ctx, capabilityId, execute }: {
  ctx: ToolExecutionContext; capabilityId: string; execute: Execute;
}, _optional = {}): Promise<PageActionSnapshot> {
  const { handle, targetHandle, listHandle, index } = requireInputRecord({ input: ctx.input });
  const query = ADMIN_PAGE_ACTION_QUERY + JSON.stringify({ capabilityId, input: { handle, targetHandle, listHandle, index } });
  // The audited executor reads from the tab bound to this run. Tool input cannot declare its own effect.
  const result = await execute({ principal: ctx.principal, run: ctx.run, toolId: "page.find_elements", input: { query } }, { signal: ctx.signal });
  const output = { value: result.output };
  if (result.status !== "completed" || !isNonArrayRecord(output)) throw new ToolInputError({ message: RETRY_ON_CURRENT_VIEW });
  const { navigationRevision: revision, adminPageAction: effect } = output.value;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new ToolInputError({ message: RETRY_ON_CURRENT_VIEW });
  const declared = { value: effect };
  if (isAdminPageAction(declared)) return { revision, effect: declared.value, live: true };
  // Older attached tabs only report the navigation revision and keep their previous policy.
  return { revision, effect: directPageAction({ capabilityId, input: ctx.input }) ? "edit" : "delete", live: false };
}

export function withAdminPageApproval({ registration, surfaces, execute }: {
  registration: ToolRegistration; surfaces: AssistantSurfaceDeps; execute: Execute;
}, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  const read = (ctx: ToolExecutionContext) => readPageAction({ ctx, capabilityId: descriptor.id, execute });
  const handler = createApprovalHandler({
    prepare: ({ ctx }) => read(ctx),
    describe: ({ ctx, prepared }) => ({
      ask: prepared.effect !== "edit",
      description: toolApprovalConfirmation({ descriptor, input: ctx.input, locale: "en", danger: prepared.effect === "delete" }),
    }),
    askHuman: createToolHumanConfirmer({ surfaces }),
    run: async ({ ctx, prepared }, options) => {
      // Re-read after a human wait. The browser checks the same effect and view at dispatch.
      if (prepared.effect !== "edit") {
        const current = await read(ctx);
        if (current.revision !== prepared.revision || current.effect !== prepared.effect || current.live !== prepared.live) {
          throw new ToolInputError({ message: "The control changed while approval was pending. Retry on the current view." });
        }
      }
      ctx.signal.throwIfAborted();
      const input = requireInputRecord({ input: ctx.input });
      return registration.handler({ ...ctx, input: { ...input, __frontendNavigationRevision: prepared.revision,
        ...(prepared.live && { [ADMIN_PAGE_ACTION_CHECK]: prepared.effect }) } }, options);
    },
    notConfirmed: ({ reason }) => ({ executed: false, ...notConfirmedResult({ confirmed: false, reason }) }),
  });
  return { ...registration, handler };
}
