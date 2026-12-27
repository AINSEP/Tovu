import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { approvalInputString, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import type { CredentialSetSummary } from "@jini-ai/core/contracts/credentials";
import type { DeployOpsToolDeps } from "./run-ops.js";

type CredentialSummary = CredentialSetSummary<string>;

/** The credential owner's reads this approval needs; composition binds them to the custom-credential store. */
export interface DeployApprovalCredentials {
  /** Safe summaries of every saved credential in the workspace; nothing is opened. */
  list(required: { workspaceId: string }): Promise<readonly CredentialSummary[]>;
  /** The origins a saved credential may sign requests for. */
  allowedOrigins(credential: CredentialSummary): readonly string[];
}

type DeployApprovalDeps = Pick<DeployOpsToolDeps, "workspaceId" | "loadDeployOps" | "loadDeployWorkflowFiles"> & {
  readonly deployCredentials: DeployApprovalCredentials;
};

/** Safe summaries of the credentials this deploy can sign with, chosen as the deploy chooses:
 *  the named label, else every credential saved for the platform's API host. */
async function deployCredentials({ deps, input }: { deps: DeployApprovalDeps; input: unknown }, _optional: Record<string, never> = {}) {
  const saved = await deps.deployCredentials.list({ workspaceId: deps.workspaceId });
  const label = approvalInputString({ input, key: "credentialLabel" });
  if (label) return saved.filter(credential => credential.label === label);
  const platform = (await deps.loadDeployOps({ workspaceId: deps.workspaceId })).get(approvalInputString({ input, key: "platform" }));
  if (!platform) return [];
  const origin = `https://${platform.descriptor.hosts[0]}`;
  return saved.filter(credential => deps.deployCredentials.allowedOrigins(credential).includes(origin));
}

/**
 * The revision a `deployment_ops_deploy` card stands for: the saved credential the deploy signs
 * with (safe summary; nothing is opened) and the workflow files the site declares. That key
 * replaced, retargeted or removed, or a different workflow declared, while the card is open makes
 * the approval stale, so a deploy never runs under a credential the person did not see.
 * @complexity One credential list read, one platform registry load and one workflow-file read per capture.
 */
export function deployOpsApproval(deps: DeployApprovalDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "deployment-ops",
    targetOf: ({ input }) => `${approvalInputString({ input, key: "platform" })}:${approvalInputString({ input, key: "target" })}`,
    read: async ({ input }) => ({
      credentials: await deployCredentials({ deps, input }),
      workflows: await deps.loadDeployWorkflowFiles?.({ workspaceId: deps.workspaceId }) ?? null,
    }),
  });
}
