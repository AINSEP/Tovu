import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { findDefaultSourceControlCredential, listSourceControlCredentials } from "@jini-ai/devops/source-control/site/store";
import type { SourceControlCredentialSetRepoPort } from "@jini-ai/core/contracts/site/source-control-credentials";
import { approvalInputRecord, approvalInputString, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "./store.js";

/** The repository and branch the card names, so an approval for one never commits to another. */
function commitTarget({ input }: { input: unknown }, _optional: Record<string, never> = {}): string {
  const { provider, owner, repo, branch } = approvalInputRecord({ input });
  return `${String(provider)}:${String(owner)}/${String(repo)}@${String(branch ?? "")}`;
}

/**
 * The revision a `source_control_execute_commit` card stands for: the saved credential the commit
 * pushes with, the provider's default (safe summary; nothing is opened). That key replaced,
 * re-scoped or removed, or another made the default, while the card is open makes the approval
 * stale, so the commit never pushes as an account the person did not see. Other keys do not.
 * @complexity One default lookup and one credential list read per capture.
 */
export function sourceControlCommitApproval(
  deps: { workspaceId: string; sourceControlCredentialSetRepo: SourceControlCredentialSetRepoPort },
  _optional: Record<string, never> = {},
): ApprovalPreconditionPort {
  const store = { repo: deps.sourceControlCredentialSetRepo, deps: SOURCE_CONTROL_CREDENTIAL_DEPS };
  return digestApprovalPrecondition({
    resourceKey: "source-control.commit",
    targetOf: commitTarget,
    read: async ({ input }) => {
      const providerId = approvalInputString({ input, key: "provider" });
      const selected = await findDefaultSourceControlCredential(store, { workspaceId: deps.workspaceId, providerId });
      if (!selected) return null;
      return (await listSourceControlCredentials(store, { workspaceId: deps.workspaceId })).find(({ id }) => id === selected.id) ?? selected;
    },
  });
}
