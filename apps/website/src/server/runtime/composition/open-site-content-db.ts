import { recoverIncompleteDataModuleMigrations, restoreSqliteSnapshots } from "@jini-ai/db/data-modules";
import { contentKernel } from "#src/platform/db/content-kernel";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { prepareContentStore } from "#src/platform/db/prepare-content-store";
import {
  type ContentDb,
  type ContentDbOpenOptions,
  migrateSqliteContentFile,
  siteMigrationCopyPorts,
  openSqliteContentConnection,
} from "#src/platform/db/sqlite/content-db";
import { seededPosts, seededPresentation, seededWorkspace } from "../configuration/seed.js";
import { runBootDataRepairs } from "./boot-data-repairs.js";
import { defaultDatabaseJournalDbPath } from "./site-paths.js";

/**
 * @file The site's content.db, opened the way every boot path of the composition root needs it:
 * open → crash recovery → migrate (the runner; a pre-change copy in `<site>/ops/` when a step is
 * pending, `migrateSqliteContentFile`) → watermark row + first-run demo seed → stored-data repairs
 * (`boot-data-repairs.ts`).
 *
 * ADR-023 §2 recovery is mandatory and blocking, and runs on the freshly opened connection BEFORE
 * the migrations touch the schema: an interrupted dataModule attempt is undone from its snapshot
 * (the connection is closed for the restore and reopened after), so the site never opens to end
 * users on a half-applied plugin schema.
 */

/**
 * @param dbPath - the content.db file (created when absent), or `:memory:`.
 * @returns the open, migrated, prepared handle; the caller owns it.
 */
export async function openSiteContentDb({ dbPath }: { dbPath: string }, options: ContentDbOpenOptions = {}): Promise<ContentDb> {
  const db = await openRecoverableContentDb({ dbPath }, options);
  try {
    await migrateSqliteContentFile({ db, filePath: dbPath, ...siteMigrationCopyPorts({ filePath: dbPath }, { journalPath: defaultDatabaseJournalDbPath({}, { contentDbPath: dbPath }) }) });
    await prepareContentStore({ kernel: contentKernel({ store: db }) }, {
      seed: { workspace: seededWorkspace, posts: seededPosts, presentation: seededPresentation },
    });
    await runBootDataRepairs({ kernel: contentKernel({ store: db }) });
    return db;
  } catch (error) {
    // Recovery transferred ownership of this live handle; later failures must release it too.
    closeSqliteConnection({ source: db });
    throw error;
  }
}

/**
 * Host-owned pre-migration opening for both normal composition and folder boot (ADR-023 §2).
 * Returns one recovered connection without migrations, seeds or repairs; the caller owns it.
 * Recovery failure closes whichever handle is still open, including after a failed reopen.
 */
export async function openRecoverableContentDb({ dbPath }: { dbPath: string }, options: ContentDbOpenOptions = {}): Promise<ContentDb> {
  let db = openSqliteContentConnection({ filePath: dbPath }, options);
  // Tracked here rather than read off the native handle: the restore closes it mid-sequence.
  let open = true;
  try {
    const recovery = await recoverIncompleteDataModuleMigrations({
      store: contentKernel({ store: db }),
      restoreSnapshots: (entries) => {
        closeSqliteConnection({ source: db });
        open = false;
        restoreSqliteSnapshots({ dbPath, entries });
      },
    });
    if (recovery.recovered > 0) {
      db = openSqliteContentConnection({ filePath: dbPath }, options);
      open = true;
      for (const entry of recovery.entries) {
        console.error(`[migration-recovery] restored ${dbPath} from ${entry.snapshotPath} (interrupted dataModule migration of plugin '${entry.pluginId}')`);
      }
    }
    return db;
  } catch (error) {
    // A failed boot must not hold the file open: a retry or a file replacement follows.
    if (open) closeSqliteConnection({ source: db });
    throw error;
  }
}
