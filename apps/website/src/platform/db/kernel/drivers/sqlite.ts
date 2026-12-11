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
