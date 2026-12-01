import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { BlobGcJournalEntry } from "@jini-ai/cms/media";

/**
 * @file Reads the durable `blob_gc_journal` and legacy orphans for the media-bytes report.
 * Stored rows remain reportable even though the serving app no longer writes this journal.
 */

/** Why a blob lost its last owner: an owner's confirmed purge, or the Trash retention timer. */
export type BlobPurgeReason = "manual" | "trash-ttl";
export type HostBlobGcJournalEntry = BlobGcJournalEntry & { kind: import("@jini-ai/core/contracts/blob-gc").BlobJournalRole; reason: BlobPurgeReason };

interface JournalRow { workspace_id: string; storage_key: string; sha256: string; kind: string; reason: string; journaled_at: string }

const toEntry = (row: JournalRow): HostBlobGcJournalEntry => ({
  id: row.storage_key, workspaceId: row.workspace_id, storageKey: row.storage_key, sha256: row.sha256,
  kind: row.kind as HostBlobGcJournalEntry["kind"], reason: row.reason as BlobPurgeReason, journaledAt: row.journaled_at,
});

/**
 * Build the SQL journal reader.
 * @param required.kernel the content database kernel (SQLite or Postgres; same SQL on both).
 * @returns `list` and `listLegacyOrphans` for the report.
 * @complexity `list`/`listLegacyOrphans` O(rows in the workspace).
 * @example createBlobGcJournal({ kernel }, {}).list({ workspaceId })
 */
export function createBlobGcJournal(required: { kernel: KyselyKernel<unknown> }, _optional: Record<string, never> = {}) {
  const { kernel } = required;
  return {
    async list(input: { workspaceId: string }): Promise<HostBlobGcJournalEntry[]> {
      const result = await kernel.run(db => sql<JournalRow>`SELECT workspace_id, storage_key, sha256, kind, reason, journaled_at FROM blob_gc_journal WHERE workspace_id = ${input.workspaceId} ORDER BY journaled_at, storage_key`.execute(db));
      return result.rows.map(toEntry);
    },
    /** Tombstoned blob rows from before the journal (NULL `purge_reason`): reported, never eligible. */
    async listLegacyOrphans(input: { workspaceId: string }): Promise<Array<{ sha256: string; storageKey: string }>> {
      const result = await kernel.run(db => sql<{ sha256: string; storage_key: string }>`SELECT sha256, storage_key FROM asset_blobs WHERE workspace_id = ${input.workspaceId} AND status = 'tombstoned' AND purge_reason IS NULL ORDER BY sha256`.execute(db));
      return result.rows.map(row => ({ sha256: row.sha256, storageKey: row.storage_key }));
    },
  };
}
