import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

/**
 * @file Migration 0052: nullable `error_message` on `mail_send_ledger` (bug 2737).
 *
 * Jini 0.7.49's mail ledger can keep the provider's already-redacted failure text next to the error
 * code, so a failed send says why instead of only a code. The platform writes it only when the host
 * turns `storeErrorMessage` on, so this column has to exist first. The retention pass clears it with
 * the other per-send detail once a row is past the activity window.
 *
 * NULL means "no text recorded": every row written before this step, and every send that succeeded.
 * No default, no CHECK, no backfill: additive and O(1). Portable DDL for SQLite and Postgres, shared
 * with the fresh-database bootstrap. Added as an ADR-066 step: the Drizzle chain is frozen.
 */
export const MAIL_SEND_LEDGER_ERROR_MESSAGE_ID = "0052_mail_send_ledger_error_message";

export const MAIL_SEND_LEDGER_ERROR_MESSAGE_STATEMENTS = [
  "ALTER TABLE mail_send_ledger ADD COLUMN error_message text",
] as const;

async function up(kernel: KyselyKernel<unknown>): Promise<void> {
  for (const statement of MAIL_SEND_LEDGER_ERROR_MESSAGE_STATEMENTS) await kernel.execute(sql.raw(statement));
}

/** Build the immutable ADR-066 step. @example mailSendLedgerErrorMessage({ checksum: pinnedChecksum }, {}) */
export function mailSendLedgerErrorMessage(required: { checksum: string }, _options: Record<string, never> = {}): MigrationStep<KyselyKernel<unknown>> {
  return { id: MAIL_SEND_LEDGER_ERROR_MESSAGE_ID, checksum: required.checksum, up };
}
