import { sql } from "kysely";

import { gateJournalKernel, type JournalDatabase, type JournalKernel } from "@jini-ai/db/recovery/journal-kernel";
import { openMemorySqliteKernel, openSqliteFileKernel, type SqliteKernel } from "../kernel/drivers/sqlite.js";
import { applyDatabaseJournalSchema } from "@jini-ai/db/recovery/journal-schema";

/**
 * @file Sidecar `ops/database-journal.db` bootstrap (ADR-041 §2).
 *
 * Purpose:
 * Opens the SQLite file that carries `database_ledger`/`migration_runs`/`restore_points` — a
 * physically separate file from `content.db`, so that restoring `content.db` from a snapshot
 * never erases the incident record describing that very restore, and boot recovery can append a
 * `migration.interrupted` row even when `content.db` itself won't open (ADR-041 §2). It stays a
 * local SQLite file on every content dialect.
 *
 * How it relates to the project:
 * The composition root (`apps/website/src/server/runtime/composition/deps.ts`) opens this alongside `content.db`, at
 * `<install-dir>/ops/database-journal.db` (ADR-012's install-dir tree), and injects the kernel into
 * `@jini-ai/db/recovery/journal-repo.sql`'s adapters.
 *
 * Architectural role:
 * Infrastructure. `features/database`/`features/recovery` domain code depends on the ports those
 * adapters implement, never on this file directly.
 */

/**
 * The journal file at `filePath` (created if missing) as a kernel over its own connection (5 s busy
 * timeout — the server and a CLI command may both have it open). Returns synchronously, so the
 * sync composition root can construct its repos at once; the WAL switch and schema are applied
 * through the kernel right after, and every call on the kernel waits for them (`ready`) and fails
 * with their error if they failed. A file that is not a readable database fails the same way, not
 * here. The parent directory must exist.
 */
export function openDatabaseJournalDb({ filePath }: { filePath: string }, _optional: Record<string, never> = {}): JournalKernel {
  let kernel: SqliteKernel<JournalDatabase>;
  try {
    kernel = openSqliteFileKernel<JournalDatabase>({ filePath });
  } catch (error) {
    // Opening reads the file header. A damaged journal must not stop the composition root, so an
    // empty stand-in carries the error to each caller; the gate never lets a call reach it.
    if (!isUnreadableDatabase(error)) throw error;
    return gateJournalKernel({ kernel: openMemorySqliteKernel<JournalDatabase>(), ready: Promise.reject(error) });
  }
  const ready = (async () => {
    await kernel.query(sql`PRAGMA journal_mode = WAL`);
    await applyDatabaseJournalSchema({ kernel });
  })();
  return gateJournalKernel({ kernel, ready });
}

function isUnreadableDatabase(error: unknown): boolean {
  return /^SQLITE_(NOTADB|CORRUPT)/.test((error as { code?: string } | null)?.code ?? "");
}
