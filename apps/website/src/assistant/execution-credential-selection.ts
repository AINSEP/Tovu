import { VaultError, type VaultContext, type VaultRecord, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { assistantVaultContext, type AssistantVaultRepo } from "./assistant-vault.js";

export interface ExecutionCredentialScope {
  workspaceId: string;
  principalId: string;
}

export interface ExecutionCredentialSelection extends ExecutionCredentialScope {
  providerId?: string | null;
}

export function executionVaultContext(scope: ExecutionCredentialScope, _optional = {}): VaultContext {
  return assistantVaultContext({ ...scope, kind: "personal-execution" });
}

export async function readExecutionCredentialRows(
  { repo, scope }: { repo: AssistantVaultRepo; scope: ExecutionCredentialScope }, _optional = {},
): Promise<VaultRecord[]> {
  // CLI-bound fields share this personal vault but must never supply the API fallback.
  return (await repo.list(executionVaultContext(scope))).filter(row => row.binding === null);
}

export function selectExecutionCredentialRow(
  { rows, providerId }: { rows: readonly VaultRecord[]; providerId?: string | null }, _optional = {},
): VaultRecord | null {
  if (providerId !== undefined) return rows.find(row => row.provider === providerId) ?? null;
  // Older full-row saves did not set the default flag. A lone record still supplies the active key.
  return rows.find(row => row.isDefault) ?? (rows.length === 1 ? rows[0]! : null);
}

export function executionProviderRowId(
  { principalId, providerId }: { principalId: string; providerId: string | null }, _optional = {},
): string {
  return `vault:${JSON.stringify(["personal-execution", principalId, providerId])}`;
}

/** Switch the fallback and write the selected credential together under vault revision checks. */
export function commitExecutionCredential(
  { repo, active }: { repo: AssistantVaultRepo; active: VaultRecord | null }, _optional = {},
): VaultRepoPort["put"] {
  return async ({ record, expectedRevision }) => {
    const put = { record: { ...record, isDefault: true }, expectedRevision };
    if (!active || active.id === record.id) return repo.put(put);
    if (!repo.applyBatch) throw new VaultError({ code: "invalid-record" });
    const previous = { ...active, revision: active.revision + 1, isDefault: false };
    const [, saved] = await repo.applyBatch({ ops: [{ put: { record: previous, expectedRevision: active.revision } }, { put }] });
    if (!saved || typeof saved === "boolean") throw new VaultError({ code: "invalid-record" });
    return saved;
  };
}
