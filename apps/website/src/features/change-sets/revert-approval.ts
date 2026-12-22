import { ApprovalChangedError, requireInputRecord, requireString, type ApprovalPreconditionPort } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { CHANGE_SET_REVERT_PERMISSION } from "@jini-ai/cms/change-sets/agent-tools";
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
