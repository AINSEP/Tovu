import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { approvalInputString, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import { listCustomCredentials } from "#src/features/custom-credentials/index";
import type { DeployOpsToolDeps } from "./run-ops.js";

type DeployApprovalDeps = Pick<DeployOpsToolDeps, "workspaceId" | "customCredentialSetRepo" | "loadDeployWorkflowFiles">;

/**
 * The revision a `deployment_ops_deploy` card stands for: the saved credentials the deploy may
 * sign with (safe summaries; nothing is opened) and the workflow files the site declares. A key
 * replaced, retargeted or removed, or a different workflow declared, while the card is open makes
 * the approval stale, so a deploy never runs under a credential the person did not see.
 * @complexity One credential list read and one workflow-file read per capture.
 */
export function deployOpsApproval(deps: DeployApprovalDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "deployment-ops",
    targetOf: ({ input }) => `${approvalInputString({ input, key: "platform" })}:${approvalInputString({ input, key: "target" })}`,
    read: async () => ({
      credentials: await listCustomCredentials({ repo: deps.customCredentialSetRepo }, { workspaceId: deps.workspaceId }),
      workflows: await deps.loadDeployWorkflowFiles?.({ workspaceId: deps.workspaceId }) ?? null,
    }),
  });
}
