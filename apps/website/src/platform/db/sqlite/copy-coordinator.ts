import {
  createCopyCoordinator,
  listMigrationCopies as listTimestampedCopies,
  pruneMigrationCopies as pruneTimestampedCopies,
  quickCheckSqliteCopy,
  type CopyCoordinator,
  type DatabaseCopyFs,
  type ListedDatabaseCopy,
  type PruneMigrationCopiesRequired as JiniPruneRequired,
  type selectDatabaseCopiesToPrune,
} from "@jini-ai/db/sqlite";
import { sqliteRestorePointArtifacts } from "../kernel/drivers/sqlite.js";

/**
 * @file The one coordinator for a site's database copies in `<site>/ops/`: publication of a new copy,
 * pruning of old ones (migration callback and the daily retention pass) and Recovery's restore all go
 * through it, so a pruner never removes a copy that is being written, verified or restored from.
 */

/** Exact grammar the migration runner writes (`content-db.ts` `migrationBackupPath`); nothing else is a candidate. */
const MIGRATION_COPY_NAME = /^pre-migrations-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.db$/;
/** The copy's ISO stamp in ms, or `undefined` for any name this writer does not own. */
function migrationCopyTimestamp(name: string): number | undefined {
  const match = MIGRATION_COPY_NAME.exec(name);
  if (!match || match[0] !== name) return undefined;
  return Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
}

/** Newest first with bytes (copy plus its sidecars); only this writer's filenames are candidates.
 * @complexity O(n log n) in files beside the newest copy. */
export function listMigrationCopies({ opsDir, fs }: { opsDir: string; fs: Pick<DatabaseCopyFs, "readdir" | "lstat"> }, _optional: Record<string, never> = {}): Promise<ListedDatabaseCopy[]> {
  return listTimestampedCopies({ opsDir, fs, recognizeTimestamp: migrationCopyTimestamp });
}

export type PruneMigrationCopiesRequired = Omit<JiniPruneRequired, "recognizeTimestamp" | "selectCopies"> & {
  selectCopies: typeof selectDatabaseCopiesToPrune;
};

/**
 * Jini's pruner over this writer's filenames. The caller must hold the coordinator lane for `opsDir` (the
 * migration callback runs inside its own publication; the daily pass takes `runExclusive`).
 * @complexity O(n log n) in copies; at most `limit` removals, sequential.
 */
export function pruneMigrationCopies(
  required: PruneMigrationCopiesRequired,
  options: { keep?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<{ removed: number; freedBytes: number }> {
  return pruneTimestampedCopies({ ...required, recognizeTimestamp: migrationCopyTimestamp }, options);
}

/** The one coordinator a serving process composes: boot migration, `dbOps` and the retention pass all inject it. */
export const processCopyCoordinator: CopyCoordinator = createCopyCoordinator({}, {});

/** Read-only connection port (better-sqlite3's shape) for verification and journal reads. */
export type ReadonlySqliteOpener = (file: string, options: { readonly: true; fileMustExist: true }) => {
  pragma(source: string, options: { simple: true }): unknown;
  prepare(source: string): { pluck(): { all(): unknown[] } };
  close(): void;
};

/**
 * Real ports for the migration pruner and the retention policy. Protection is every `artifact_ref` in the
 * recovery journal (all sites, the safer superset); no journal file means no row can protect anything, but a
 * journal that exists and cannot be read throws, so the caller removes nothing.
 * @complexity verify O(copy size); listProtected O(rows).
 */
export function sqliteCopyPorts(
  { journalPath, copies, open, exists }: { journalPath: string; copies: CopyCoordinator; open: ReadonlySqliteOpener; exists: (file: string) => boolean },
  _optional: Record<string, never> = {},
): { copies: CopyCoordinator; verify: PruneMigrationCopiesRequired["verify"]; listProtected: PruneMigrationCopiesRequired["listProtected"] } {
  return {
    copies,
    verify: ({ path: file }) => quickCheckSqliteCopy({ path: file, open }),
    listProtected: async () => {
      if (!exists(journalPath)) return [];
      const journal = open(journalPath, { readonly: true, fileMustExist: true });
      try {
        return sqliteRestorePointArtifacts({ journal });
      } finally { journal.close(); }
    },
  };
}
