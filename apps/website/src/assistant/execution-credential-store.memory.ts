import { isDeepStrictEqual } from "node:util";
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

  /** Full-row updates retain independent provider slots and keep a reused envelope with its row identity. */
  async upsert(record: AdminExecutionCredentialRecord): Promise<void> {
    const context = executionVaultContext(record);
    const rows = await readExecutionCredentialRows({ repo: this.vault, scope: record });
    const active = selectExecutionCredentialRow({ rows });
    const selected = selectExecutionCredentialRow({ rows, providerId: record.providerId });
    // A legacy relabel reuses the active envelope, whose authenticated data includes its row identity.
    const reusesEnvelope = record.sealed !== null && isDeepStrictEqual(active?.sealed, record.sealed);
    const existing = selected ?? (reusesEnvelope ? active : null);
    // Keep the initial identity shared with ordinary saves so concurrent creates contend on the same row.
    const newId = rows.length ? executionProviderRowId(record) : undefined;
    const put = rows.length && (!active || existing?.id !== active.id)
      ? commitExecutionCredential({ repo: this.vault, active })
      : this.vault.put.bind(this.vault);
    await upsertAssistantVaultRow({ vault: this.vault, context, write: { provider: record.providerId,
      meta: { protocol: record.protocol, baseUrl: record.baseUrl, model: record.model, maxTokens: record.maxTokens },
      sealed: record.sealed, createdAt: record.createdAt, updatedAt: record.updatedAt } },
      { target: { existing, newId, put } });
  }

  /** Clearing is a nullable-envelope replacement, preserving settings and singleton identity. */
  async clearKey(input: ExecutionCredentialSelection & { updatedAt: ISODateTime }): Promise<void> {
    const rows = await readExecutionCredentialRows({ repo: this.vault, scope: input });
    const record = selectExecutionCredentialRow({ rows, providerId: input.providerId });
    await clearAssistantVaultKey({ vault: this.vault, context: executionVaultContext(input), updatedAt: input.updatedAt }, { record });
  }
}
