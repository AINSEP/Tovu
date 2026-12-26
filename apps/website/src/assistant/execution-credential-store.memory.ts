import type { ISODateTime, UUID } from "@jini-ai/core/primitives";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import type { AdminExecutionCredentialRecord, AdminExecutionCredentialRepoPort } from "./execution-credential-store.js";
import { assistantVaultRepo, type AssistantVaultRepo } from "./assistant-vault.js";
import {
  commitExecutionCredential, executionProviderRowId, executionVaultContext, readExecutionCredentialRows, selectExecutionCredentialRow,
  type ExecutionCredentialSelection,
} from "./execution-credential-selection.js";
import { assistantVaultKeyView, clearAssistantVaultKey, upsertAssistantVaultRow } from "./assistant-vault-compat.js";

/** Compatibility mapping only; Jini owns persistence, cloning, defaults and revision CAS.
 * The SQL adapter supplies its Jini repo to this same mapping, avoiding a second query body. */
export class InMemoryAdminExecutionCredentialRepo implements AdminExecutionCredentialRepoPort {
  readonly vault: AssistantVaultRepo;
  constructor({ vault = new InMemoryVaultRepo({}) }: { vault?: VaultRepoPort } = {}, _options = {}) { this.vault = assistantVaultRepo({ repo: { vault } }); }

  async findByWorkspaceAndPrincipal(required: { workspaceId: UUID; principalId: UUID }): Promise<AdminExecutionCredentialRecord | null> {
    const row = selectExecutionCredentialRow({ rows: await readExecutionCredentialRows({ repo: this.vault, scope: required }) });
    if (!row) return null;
    return { workspaceId: row.workspaceId,
      principalId: row.principalId!, protocol: row.meta.protocol as string,
      providerId: row.provider, baseUrl: row.meta.baseUrl as string | null,
      model: row.meta.model as string | null, maxTokens: row.meta.maxTokens as number | null,
      ...assistantVaultKeyView({ row }) };
  }

  /** Full-row compatibility write; ordinary store saves use the vault service directly. */
  async upsert(record: AdminExecutionCredentialRecord): Promise<void> {
    const context = executionVaultContext(record);
    const rows = await readExecutionCredentialRows({ repo: this.vault, scope: record });
    const active = selectExecutionCredentialRow({ rows });
    const existing = selectExecutionCredentialRow({ rows, providerId: record.providerId });
    // The first save uses the shared initial identity, just like the ordinary settings writer.
    const newId = active ? executionProviderRowId(record) : undefined;
    await upsertAssistantVaultRow({ vault: this.vault, context, write: { provider: record.providerId,
      meta: { protocol: record.protocol, baseUrl: record.baseUrl, model: record.model, maxTokens: record.maxTokens },
      sealed: record.sealed, createdAt: record.createdAt, updatedAt: record.updatedAt } },
      { target: { existing, newId, put: commitExecutionCredential({ repo: this.vault, active }) } });
  }

  /** Clearing is a nullable-envelope replacement, preserving settings and singleton identity. */
  async clearKey(input: ExecutionCredentialSelection & { updatedAt: ISODateTime }): Promise<void> {
    const rows = await readExecutionCredentialRows({ repo: this.vault, scope: input });
    const record = selectExecutionCredentialRow({ rows, providerId: input.providerId });
    await clearAssistantVaultKey({ vault: this.vault, context: executionVaultContext(input), updatedAt: input.updatedAt }, { record });
  }
}
