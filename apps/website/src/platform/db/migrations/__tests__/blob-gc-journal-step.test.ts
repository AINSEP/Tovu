import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sql } from 'kysely';
import { eachDialect } from '../../kernel/__tests__/dialect-matrix.js';
import { listColumns } from '@jini-ai/db/kernel';
import { CONTENT_MIGRATIONS } from '../index.js';
import { runMigrations } from '../runner.js';
import { MIGRATION_CHECKSUMS } from '../checksums.js';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { openMemorySqliteKernel } from '../../kernel/drivers/sqlite.js';
import { blobGcJournal } from '../0048_blob_gc_journal.js';

/** P11 ST-11b.T: migration 0046 adds `asset_blobs.purge_reason` and the `blob_gc_journal` table. The
 *  fresh bootstrap (SQLite's `freshSiteOperations`, PGlite's migrated head) must equal the migrated
 *  shape: same columns, same nullability. Additive only, applied once, pinned checksum. */
const ID = '0048_blob_gc_journal';
const JOURNAL_COLUMNS = ['workspace_id', 'storage_key', 'sha256', 'kind', 'reason', 'journaled_at', 'attempts', 'next_attempt_at', 'last_error'];

test('0048 rolls back a journal-name collision and retries with legacy orphans and retry defaults intact', async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  const step = blobGcJournal({ checksum: 'journal-retry-pin' });
  const context = { note: assert.fail };
  assert.equal(step.id, '0048_blob_gc_journal');
  assert.equal(step.checksum, 'journal-retry-pin');
  await kernel.execute(sql`CREATE TABLE asset_blobs (id text PRIMARY KEY)`);
  await kernel.execute(sql`INSERT INTO asset_blobs VALUES ('legacy-blob')`);
  await kernel.execute(sql`CREATE TABLE blob_gc_journal (payload text)`);
  await kernel.execute(sql`INSERT INTO blob_gc_journal VALUES ('retain this journal')`);
  await assert.rejects(kernel.transaction(() => step.up(kernel, context)), {
    name: 'SqliteError', code: 'SQLITE_ERROR', message: 'table blob_gc_journal already exists',
  });
  assert.deepEqual((await listColumns({ kernel, table: 'asset_blobs' })).map(column => column.name), ['id']);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM asset_blobs`), [{ id: 'legacy-blob' }]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM blob_gc_journal`), [{ payload: 'retain this journal' }]);
  await kernel.execute(sql`DROP TABLE blob_gc_journal`);
  await kernel.transaction(() => step.up(kernel, context));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM asset_blobs`), [{ id: 'legacy-blob', purge_reason: null }]);
  await kernel.execute(sql`INSERT INTO blob_gc_journal (workspace_id, storage_key, sha256, kind, reason, journaled_at)
    VALUES ('w', 'blob/key', 'digest', 'image', 'trash-ttl', '2026-11-29T00:00:00.000Z')`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM blob_gc_journal`), [{
    workspace_id: 'w', storage_key: 'blob/key', sha256: 'digest', kind: 'image', reason: 'trash-ttl',
    journaled_at: '2026-11-29T00:00:00.000Z', attempts: 0, next_attempt_at: null, last_error: null,
  }]);
});

const shape = async (kernel: KyselyKernel<unknown>, table: string) =>
  (await listColumns({ kernel, table })).map(column => `${column.name}:${column.notNull ? 'not-null' : 'null'}`).sort();

for (const adapter of eachDialect({ tables: ['asset_blobs'], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] fresh bootstrap = migrated schema`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === 'sqlite') t.after(() => kernel.close());
    const freshJournal = await shape(kernel, 'blob_gc_journal');
    const freshBlobs = await shape(kernel, 'asset_blobs');
    assert.deepEqual(freshJournal.map(entry => entry.split(':')[0]).sort(), [...JOURNAL_COLUMNS].sort());
    assert.ok(freshBlobs.includes('purge_reason:null'), 'fresh asset_blobs has a nullable purge_reason');

    await kernel.execute(sql.raw('DROP TABLE blob_gc_journal'));
    await kernel.execute(sql.raw('ALTER TABLE asset_blobs DROP COLUMN purge_reason'));
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === ID);
    assert.ok(step, 'blob GC journal step must be registered in the content history');
    assert.equal(CONTENT_MIGRATIONS[CONTENT_MIGRATIONS.indexOf(step) - 1]?.id, '0047_change_set_actor_kind');
    assert.equal(step.checksum, MIGRATION_CHECKSUMS[ID]);
    const options = { ledgerTable: 'blob_gc_journal_test_migrations' };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [ID]);
    assert.deepEqual(await shape(kernel, 'blob_gc_journal'), freshJournal);
    assert.deepEqual(await shape(kernel, 'asset_blobs'), freshBlobs);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
  });
}
