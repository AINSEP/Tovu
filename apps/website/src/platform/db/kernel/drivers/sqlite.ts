/** @file Tovu compatibility facade over the shared Jini database package. */
// Driver rationale: Jini packages/db/src/kernel/sqlite/driver.ts (Tovu SPEC-033 transient-lock handling).
import { openSqliteDatabase } from "./sqlite-driver.js";
import {
  openMemorySqliteKernel as jiniOpenMemorySqliteKernel,
  openSqliteFileKernel as jiniOpenSqliteFileKernel,
  sqliteClientOf as jiniSqliteClientOf,
  sqliteConnectionOf as jiniSqliteConnectionOf,
  sqliteKernel as jiniSqliteKernel,
  closeSqliteConnection as jiniCloseSqliteConnection,
  type SqliteKernel,
} from "@jini-ai/db/kernel/sqlite";
import { DEFAULT_PRAGMAS } from "@jini-ai/db/sqlite";
import type { SqliteSyncClient } from "@jini-ai/core/contracts/storage";
import type { SnapshotClient } from "@jini-ai/db/transfer";
import type { KyselyKernel } from "@jini-ai/db/kernel";

export type NativeSqliteDatabase = ReturnType<typeof openSqliteDatabase>;

export type { SqliteKernel } from "@jini-ai/db/kernel/sqlite";

/** Preserve Tovu's native-driver type for existing callers of the legacy path. */
export type SqliteConnectionSource = NativeSqliteDatabase | { readonly $client: NativeSqliteDatabase };

/** Same shared functions, retaining Tovu's native connection input contract. */
export const sqliteKernel: <DB>(required: { source: SqliteConnectionSource }) => SqliteKernel<DB> = jiniSqliteKernel;
export const closeSqliteConnection: (required: { source: SqliteConnectionSource }) => void = jiniCloseSqliteConnection;

/** Open with Tovu's driver; Jini owns the kernel, cache and file turn locks. */
export function openSqliteFileKernel<DB>({ filePath }: { filePath: string }, optional: { readOnly?: boolean } = {}): SqliteKernel<DB> {
  return jiniOpenSqliteFileKernel<DB>({ filePath, open: openNativeSqlite }, optional);
}

/** A disposable, owning in-memory kernel using Tovu's driver. */
export function openMemorySqliteKernel<DB>(): SqliteKernel<DB> {
  return jiniOpenMemorySqliteKernel<DB>({ open: openNativeSqlite });
}

/** Jini returns the original handle; this boundary retains its native Tovu type. */
export function sqliteClientOf({ source }: { source: SqliteConnectionSource }, _optional: Record<string, never> = {}): NativeSqliteDatabase {
  return jiniSqliteClientOf({ source }) as NativeSqliteDatabase;
}

/** Kernels opened here carry Tovu's native handle in Jini's shared reverse cache. */
export function sqliteConnectionOf<DB>({ kernel }: { kernel: KyselyKernel<DB> }, _optional: Record<string, never> = {}): NativeSqliteDatabase | undefined {
  return jiniSqliteConnectionOf({ kernel }) as NativeSqliteDatabase | undefined;
}

/** Host-owned native opener reused by content/chat bootstraps; Jini owns the opener contract. */
export const openNativeSqlite = openSqliteDatabase;

/** Bind the existing transfer snapshot contract at the native driver seam. No lifecycle is duplicated.
 * @complexity O(snapshot bytes). Native open errors propagate. */
export function openSqliteSnapshot({ data }: { data: Buffer }, _options = {}): SnapshotClient {
  const database = openNativeSqlite(data, { readonly: true });
  return {
    // The snapshot port iterates only raw() rows; keep their cells typed as arrays at the driver seam.
    prepare: (sql: string) => database.prepare<unknown[], unknown[]>(sql),
    close: () => database.close(),
  };
}

/** Lets a boot path add a column only once, before any kernel exists to list columns. */
export function sqliteHasColumn({ db, table, column }: { db: NativeSqliteDatabase; table: string; column: string }, _options = {}): boolean {
  return db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== undefined;
}

/** `true` only for SQLite's exact `ok`; stops at the first problem because any one is disqualifying. */
export function sqliteQuickCheckPasses({ db }: { db: SqliteSyncClient }, _options = {}): boolean {
  return db.pragma("quick_check(1)", { simple: true }) === "ok";
}

/** Every `artifact_ref` in a recovery journal: the copies a pruner must not remove. */
export function sqliteRestorePointArtifacts(
  { journal }: { journal: { prepare(source: string): { pluck(): { all(): unknown[] } } } },
  _options = {},
): string[] {
  return journal.prepare("SELECT artifact_ref FROM restore_points WHERE artifact_ref <> ''").pluck().all().map(String);
}

/**
 * WAL setup on a newly created file can return SQLITE_BUSY without calling SQLite's busy handler, so two
 * first boots retry that lock only. The pragmas go to the retained handle: Jini's `openSqliteConnection`
 * closes the handle on a pragma failure, which would turn the retry into "database connection is not open".
 * @complexity O(1): at most 21 attempts and twenty 50 ms sleeps, plus driver lock waits.
 */
export function applyDefaultPragmasRetryingBusy({ db }: { db: NativeSqliteDatabase }, _options = {}): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      for (const pragma of DEFAULT_PRAGMAS) db.pragma(pragma);
      return;
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "SQLITE_BUSY" || attempt >= 20) throw error;
      Atomics.wait(pause, 0, 0, 50);
    }
  }
}
