import { ApprovalChangedError, ToolInputError, type ToolExecutionContext, requireInputRecord, requireString, type ApprovalPreconditionPort } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { CHANGE_SET_REVERT_PERMISSION } from "@jini-ai/cms/change-sets/agent-tools";
import { PAGE_HTML_ENTITY_TYPE, parsePageHtmlInverse } from "@jini-ai/cms/pages/html-inverse";
import { markupResources, markupReviewDetails } from "../../contracts/core/review-authored-markup.js";
import { PAGES_EDIT_HTML_PERMISSION } from "../../contracts/core/page-html-permission.js";
import type { ChangeSetToolDeps } from "@jini-ai/cms/change-sets/tool-registrations";

/** Bind a revert to the workspace's recorded change. The domain handler also compares
 * the affected entities' versions before writing an inverse. */
export function changeSetRevertApproval(
  { workspaceId, changeSets, authorize, revertTransaction }: ChangeSetToolDeps,
  _optional: Record<string, never> = {},
): ApprovalPreconditionPort {
  const revisionFor = async (targetId: string) => JSON.stringify(
    await changeSets.findById({ workspaceId, id: targetId }) ?? null,
  );

  return {
    async capturePrecondition({ ctx, input }) {
      const targetId = requireString({ input: requireInputRecord({ input }), key: "changeSetId" });
      await requireToolPermission({
        authorize: adaptLegacyAuthorize({ authorize }),
        workspaceId,
        principalId: ctx.principal.id,
        permission: CHANGE_SET_REVERT_PERMISSION,
      }, { entityType: "change_set", entityId: targetId });
      return { resourceKey: workspaceId, targetId, token: await revisionFor(targetId) };
    },
    execute: ({ ctx, precondition, run }, options) => revertTransaction({ work: async () => {
      if (await revisionFor(precondition.targetId) !== precondition.token) throw new ApprovalChangedError();
      ctx.signal.throwIfAborted();
      return run(ctx, options);
    } }),
  };
}

/** A page undo can introduce the same executable markup as a direct edit. Disclose its recorded
 * source inside the existing revision-bound card, only to someone who can edit the page. */
export async function discloseRestoredMarkup(
  { deps, ctx }: { deps: Pick<ChangeSetToolDeps, "workspaceId" | "changeSets" | "authorize">; ctx: ToolExecutionContext },
  _optional = {},
) {
  const targetId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "changeSetId" });
  const change = await deps.changeSets.findById({ workspaceId: deps.workspaceId, id: targetId });
  const details = [];
  for (const item of change?.items ?? []) {
    if (item.entityType !== PAGE_HTML_ENTITY_TYPE) continue;
    const inverse = parsePageHtmlInverse({ payload: item.inversePayload });
    if (inverse?.format !== "html") continue;
    const resources = markupResources({ html: inverse.html });
    if (resources.length === 0) continue;
    if (ctx.run.scheduled) throw new ToolInputError({ message: "Restoring scripts or iframes requires interactive approval." });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: PAGES_EDIT_HTML_PERMISSION }, { entityType: "post", entityId: item.entityId });
    details.push({ label: "Page", value: item.entityId }, ...markupReviewDetails({ resources }));
  }
  return details;
}
