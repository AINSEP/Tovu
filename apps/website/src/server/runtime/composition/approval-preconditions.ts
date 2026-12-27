import type { ApprovalPreconditionPort } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import { agentPluginUpdateApproval } from "#src/features/agent-plugins/update-approval";
import { deployOpsApproval } from "#src/features/deployments/deploy-ops/deploy-approval";
import { allowedOriginsFor, listCustomCredentials } from "#src/features/custom-credentials/index";
import { fsWriteFilesApproval } from "#src/features/fs-files/write-approval";
import { publishContentApproval } from "#src/features/publish-content/publish-approval";
import { sourceControlCommitApproval } from "#src/features/source-control/commit-approval";
import { toPublishContentDeps } from "../../inbound/admin-http/routes/publish-content/deps.js";

/**
 * The revision reader of every asking domain action whose tools this composition registers, by
 * tool id: Jini re-reads it after the card and refuses a changed target. An asking action
 * without one still shows its card and runs once approved, only without that re-check.
 * Built per assembly from the same deps the tools get.
 * @complexity O(1); no port is invoked until an asking call captures.
 */
export function bindApprovalPreconditions(
  { routeDeps }: { routeDeps: AssistantToolRegistryDeps },
  _optional: Record<string, never> = {},
): Readonly<Record<string, ApprovalPreconditionPort>> {
  return {
    publish_content_publish: publishContentApproval({ ...routeDeps, makePublishContentDeps: () => toPublishContentDeps(routeDeps) }),
    fs_write_files: fsWriteFilesApproval(routeDeps),
    deployment_ops_deploy: deployOpsApproval({ ...routeDeps, deployCredentials: {
      list: input => listCustomCredentials({ repo: routeDeps.customCredentialSetRepo }, input), allowedOrigins: allowedOriginsFor,
    } }),
    source_control_execute_commit: sourceControlCommitApproval(routeDeps),
    agent_plugins_update: agentPluginUpdateApproval(routeDeps),
  };
}
