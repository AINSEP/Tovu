/** Brings another local site's out-of-date SQLite databases up to this Tovu before a cross-site read.
 *
 * Peer reads open a site read-only, so a site last opened by an older Tovu could not be read until
 * the owner opened it by hand. The upgrade reuses the boot path's runner and pre-migration copy, but
 * requires the copy: a boot may go ahead without one on a full disk, a site the owner did not open may
 * not. The maintenance lease keeps any other Tovu from serving the site while it changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ToolInputError } from '@jini-ai/core';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { recoverIncompleteDataModuleMigrations } from '@jini-ai/db/data-modules';
import { DatabaseDiskSpaceError, SqliteDbOpsAdapter } from '@jini-ai/db/sqlite';
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from '@jini-ai/platform/fs';
import { contentKernel } from '#src/platform/db/content-kernel';
import { closeSqliteConnection } from '#src/platform/db/kernel/drivers/sqlite';
import { prepareContentStore } from '#src/platform/db/prepare-content-store';
import { openSiteChatDb } from '#src/platform/db/sqlite/chat-db';
import { migrateSqliteContentFile, openSqliteContentConnection, siteMigrationCopyPorts } from '#src/platform/db/sqlite/content-db';
import { processCopyCoordinator } from '#src/platform/db/sqlite/copy-coordinator';
import { compareSchemaVersion, runtimeSchemaVersion } from '#src/platform/site-dir/schema-guard';
import type { resolveSiteDatabasePaths } from '#src/platform/site-dir/site-databases';
import { claimSiteRunning } from '#src/platform/site-dir/site-running';
import type { SitesWorkspace } from '#src/platform/site-dir/sites-home';
import { defaultDatabaseJournalDbPath } from './site-paths.js';

interface PeerSiteTarget {
  name: string;
  dir: string;
  paths: ReturnType<typeof resolveSiteDatabasePaths>;
}
/** A database and the copy of it taken before this upgrade changed it. */
interface DatabaseCopy { filePath: string; backupPath: string }

/**
 * @throws ToolInputError naming what happened, and where the copy is when one was taken: the site is
 *   held by another Tovu, or the backup or upgrade failed (the databases are then put back).
 * @complexity O(database size) for the copy, plus the pending migrations.
 */
export async function upgradePeerSite({ name, dir, paths, workspace }: PeerSiteTarget & { workspace: SitesWorkspace }): Promise<void> {
  const lease = claimSiteRunning({ dir, app: 'Web', purpose: 'maintenance' }, { workspace, log: () => {} });
  if (lease.attached) throw new ToolInputError({ message: heldMessage({ name, holder: lease.attached }) });
  const copies: DatabaseCopy[] = [];
  try {
    const stamp = staleStamp({ dir });
    await upgradeContent({ filePath: paths.contentDbPath, copies });
    await upgradeChat({ paths, copies });
    if (stamp) writeStamp({ dir, meta: stamp });
  } catch (error) {
    console.error("[peer-sites] Could not upgrade another site's database", describeErrorForLog({ err: error }));
    throw new ToolInputError({ message: await putBack({ name, dir, copies, error }) });
  } finally {
    lease.release();
  }
}

function heldMessage({ name, holder }: { name: string; holder: { app: string; purpose?: string } }): string {
  if (holder.purpose === 'maintenance') return `${name} is being upgraded or cleaned up right now. Try again in a minute.`;
  return `${name} is open in another Tovu (${holder.app}) and its database is out of date. Close it there, then try again.`;
}

/** The boot path's stamp rule: a newer site throws before anything is written, an older one is restamped. */
function staleStamp({ dir }: { dir: string }): Record<string, unknown> | null {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, '.site-meta.json'), 'utf8')) as Record<string, unknown>;
  const { schemaVersion, schemaTag } = meta;
  if (typeof schemaVersion !== 'number' || typeof schemaTag !== 'string') return null;
  return compareSchemaVersion({ schemaVersion, schemaTag }) === 'migrate' ? meta : null;
}

function writeStamp({ dir, meta }: { dir: string; meta: Record<string, unknown> }): void {
  const runtime = runtimeSchemaVersion();
  const data = { ...meta, schemaVersion: runtime.index, schemaTag: runtime.tag };
  writeJsonFileAtomic({ filePath: path.join(dir, '.site-meta.json'), data, fs: createNodeAtomicFilesystem({}, {}) }, {});
}

async function upgradeContent({ filePath, copies }: { filePath: string; copies: DatabaseCopy[] }): Promise<void> {
  const db = openSqliteContentConnection({ filePath });
  try {
    const kernel = contentKernel({ store: db });
    // Before the copy, as at boot: it only closes the records of interrupted plugin changes, never content.
    await recoverIncompleteDataModuleMigrations({ store: kernel });
    const journalPath = defaultDatabaseJournalDbPath({}, { contentDbPath: filePath });
    await migrateSqliteContentFile(
      { db, filePath, ...siteMigrationCopyPorts({ filePath }, { journalPath }) },
      { requireBackup: true, onBackup: ({ backupPath }) => { copies.push({ filePath, backupPath }); } },
    );
    await prepareContentStore({ kernel });
  } finally {
    closeSqliteConnection({ source: db });
  }
}

/** Chat history has its own migrations; its copy has its own prefix so content retention never takes it for content. */
async function upgradeChat({ paths, copies }: { paths: PeerSiteTarget['paths']; copies: DatabaseCopy[] }): Promise<void> {
  const filePath = paths.chatDbPath;
  if (!fs.existsSync(filePath)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(path.dirname(paths.contentDbPath), 'ops', `pre-chat-migrations-${stamp}.db`);
  const chat = await openSiteChatDb({ filePath }, { backupPath, onBackup: () => { copies.push({ filePath, backupPath }); } });
  chat.close();
}

/** Restores every copy taken and returns the sentence the owner reads. */
async function putBack({ name, dir, copies, error }: { name: string; dir: string; copies: DatabaseCopy[]; error: unknown }): Promise<string> {
  if (copies.length === 0) {
    const next = error instanceof DatabaseDiskSpaceError
      ? 'There is not enough free disk space for the backup. Free some up, then try again.'
      : `Open ${name} in Tovu to see why.`;
    return `Tovu could not back up and upgrade ${name}'s database, so its content was left as it was. ${next}`;
  }
  const where = copies.map(copy => describeCopy({ name, dir, backupPath: copy.backupPath })).join(' and ');
  try {
    for (const copy of copies) await restoreCopy(copy);
  } catch (restoreError) {
    console.error("[peer-sites] Could not restore another site's database", describeErrorForLog({ err: restoreError }));
    return `Tovu could not upgrade ${name}'s database and could not put it back. Before opening ${name}, restore the copy saved at ${where}.`;
  }
  return `Tovu could not upgrade ${name}'s database, so it was put back as it was. The copy made before the upgrade is at ${where}. Open ${name} in Tovu to see why.`;
}

function describeCopy({ name, dir, backupPath }: { name: string; dir: string; backupPath: string }): string {
  const relative = path.relative(dir, backupPath);
  return relative.startsWith('..') || path.isAbsolute(relative) ? backupPath : `${relative} in ${name}'s site folder`;
}

async function restoreCopy({ filePath, backupPath }: DatabaseCopy): Promise<void> {
  const adapter = new SqliteDbOpsAdapter({
    // Restore only swaps files; the capture half of the adapter is never used here.
    connection: { backup: async () => { throw new Error('This adapter only restores.'); } },
    filePath, readWatermark: async () => 0,
  });
  await processCopyCoordinator.holdCopy({ path: backupPath, work: () => adapter.restoreFromArtifact({ artifactRef: backupPath }) });
}
