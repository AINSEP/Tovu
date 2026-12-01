import { type ContentKernel, schemaErasedKernel } from "../content-kernel.js";
import { SqlOutboxAdapter, type OutboxEventPreparation } from "@jini-ai/db/events";
import { DEFAULT_OUTBOX_CLAIM_LEASE_MS } from "@jini-ai/infra/events/outbox";
import type { ContentDb } from "./content-db.js";

/** Tovu owns the persisted name; the adapter and the transactional writers use the same wiring. */
export const OUTBOX_TABLES = { outboxEvents: "outbox_events" } as const;

// Claim locking and lease rationale: Jini packages/db/src/events/outbox-repo.sql.ts.

/**
 * @file The outbox on a site's SQLite `content.db`: {@link SqlOutboxAdapter} (the one Kysely query
 * body, in Jini `@jini-ai/db/events`), kept as a named class so the composition root that builds it from
 * the content db handle stays as it is. Transactional callers use the shared Kysely row builder,
 * `outboxEventValues` from the same Jini module. The claim lease is the host's number, passed here.
 */

export class SqliteOutboxAdapter extends SqlOutboxAdapter {
  /**
   * @param required.store the connection's kernel, or the content db handle it is derived from.
   * @param optional.claimLeaseMs claim lease length (default {@link DEFAULT_OUTBOX_CLAIM_LEASE_MS}).
   * @param optional.prepareOutboxEvent host hook run on each envelope inside its enqueue write (default: stored as given).
   */
  constructor({ store }: { store: ContentKernel | ContentDb }, optional: { claimLeaseMs?: number } & OutboxEventPreparation = {}) {
    const { claimLeaseMs = DEFAULT_OUTBOX_CLAIM_LEASE_MS, ...preparation } = optional;
    super({ kernel: schemaErasedKernel({ store }), tables: OUTBOX_TABLES, claimLeaseMs }, preparation);
  }
}

/** Outbox rows still owed delivery: a delayed retry waits as `pending` and is still queue load. */
const LIVE_OUTBOX_STATUSES = ["pending", "processing"] as const;

/**
 * The durable outbox depth of one workspace, for the drainer's `outbox.queue_depth` gauge: rows
 * `pending` or `processing` (delayed retries included), never `delivered` or terminal `failed`.
 * One aggregate query; no rows are materialized. Postgres returns the count as a string.
 * @param required.store the connection's kernel.
 * @param required.workspaceId the workspace whose rows count.
 * @returns the live row count (0 when none).
 * @complexity O(rows in the workspace) inside the database, O(1) memory here.
 */
export async function readOutboxQueueDepth({ store, workspaceId }: { store: ContentKernel; workspaceId: string }, _optional = {}): Promise<number> {
  const row = await store.run((db) =>
    db.selectFrom(OUTBOX_TABLES.outboxEvents)
      .select((eb) => eb.fn.countAll().as("depth"))
      .where("workspace_id", "=", workspaceId)
      .where("status", "in", LIVE_OUTBOX_STATUSES)
      .executeTakeFirst());
  return Number(row?.depth ?? 0);
}
