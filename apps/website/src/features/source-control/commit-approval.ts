import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { listSourceControlCredentials } from "@jini-ai/devops/source-control/site/store";
import type { SourceControlCredentialSetRepoPort } from "@jini-ai/core/contracts/site/source-control-credentials";
import { approvalInputRecord, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "./store.js";

/** The repository and branch the card names, so an approval for one never commits to another. */
function commitTarget({ input }: { input: unknown }, _optional: Record<string, never> = {}): string {
  const { provider, owner, repo, branch } = approvalInputRecord({ input });
  return `${String(provider)}:${String(owner)}/${String(repo)}@${String(branch ?? "")}`;
}

/**
 * The revision a `source_control_execute_commit` card stands for: the saved source-control
 * credentials the commit may push with (safe summaries; nothing is opened). A key replaced,
 * re-scoped or removed while the card is open makes the approval stale, so the commit never
 * pushes as an account the person did not see.
 * @complexity One credential list read per capture.
 */
export function sourceControlCommitApproval(
  deps: { workspaceId: string; sourceControlCredentialSetRepo: SourceControlCredentialSetRepoPort },
  _optional: Record<string, never> = {},
): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "source-control.commit",
    targetOf: commitTarget,
    read: () => listSourceControlCredentials({ repo: deps.sourceControlCredentialSetRepo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, { workspaceId: deps.workspaceId }),
  });
}
