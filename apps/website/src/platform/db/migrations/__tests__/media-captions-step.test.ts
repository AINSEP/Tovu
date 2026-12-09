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
import { mediaCaptions, MEDIA_CAPTIONS_ID, MEDIA_CAPTIONS_STATEMENTS } from '../0045_media_captions.js';

test('0045 bootstrap keeps uncaptained media and round-trips a caption asset, language and label', async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  assert.equal(MEDIA_CAPTIONS_ID, '0045_media_captions');
  await kernel.execute(sql`CREATE TABLE media (id text PRIMARY KEY, filename text)`);
  await kernel.execute(sql`INSERT INTO media VALUES ('video','talk.mp4'), ('track','talk.vtt')`);
  for (const statement of MEDIA_CAPTIONS_STATEMENTS) await kernel.execute(sql.raw(statement));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM media WHERE id = 'video'`), [
    { id: 'video', filename: 'talk.mp4', captions_media_id: null, captions_srclang: null, captions_label: null },
  ]);
  await kernel.execute(sql`UPDATE media SET captions_media_id = 'track', captions_srclang = 'fr', captions_label = 'Français' WHERE id = 'video'`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM media ORDER BY id`), [
    { id: 'track', filename: 'talk.vtt', captions_media_id: null, captions_srclang: null, captions_label: null },
    { id: 'video', filename: 'talk.mp4', captions_media_id: 'track', captions_srclang: 'fr', captions_label: 'Français' },
  ]);
});

test('0045 propagates a middle-column failure so caption DDL rolls back and can be retried', async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE media (id text PRIMARY KEY, captions_srclang text)`);
  await kernel.execute(sql`INSERT INTO media VALUES ('legacy','fr')`);
  const step = mediaCaptions({ checksum: 'b'.repeat(64) }, {});
  assert.equal(step.id, '0045_media_captions');
  assert.equal(step.checksum, 'b'.repeat(64));
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: assert.fail })), {
    code: 'SQLITE_ERROR', message: 'duplicate column name: captions_srclang',
  });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM media`), [{ id: 'legacy', captions_srclang: 'fr' }]);
  await kernel.execute(sql`ALTER TABLE media DROP COLUMN captions_srclang`);
  await kernel.transaction(() => step.up(kernel, { note: assert.fail }));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM media`), [
    { id: 'legacy', captions_media_id: null, captions_srclang: null, captions_label: null },
  ]);
});

/** G7-9: migration 0045 (0044 is taken by a parallel lane) adds three nullable caption columns to
 *  `media` — additive only, applied once, pinned checksum — on SQLite and PGlite alike. */
const ID = '0045_media_captions';
const COLUMNS = ['captions_media_id', 'captions_srclang', 'captions_label'];

for (const adapter of eachDialect({ tables: ['media'], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] media captions migration adds nullable columns once and keeps rows`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === 'sqlite') t.after(() => kernel.close());
    const fresh = (await listColumns({ kernel, table: 'media' })).map(column => column.name);
    for (const column of COLUMNS) {
      assert.ok(fresh.includes(column), `fresh schema has ${column}`);
      await kernel.execute(sql.raw(`ALTER TABLE media DROP COLUMN ${column}`));
    }
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === ID);
    assert.ok(step, 'media captions step must be registered in the content history');
    assert.equal(step.checksum, MIGRATION_CHECKSUMS[ID]);
    const options = { ledgerTable: 'captions_test_migrations' };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [ID]);
    const columns = await listColumns({ kernel, table: 'media' });
    for (const name of COLUMNS) {
      assert.ok(columns.some(column => column.name === name), `migration restores ${name}`);
      assert.equal(columns.find(column => column.name === name)?.notNull ?? false, false, `${name} is nullable`);
    }
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
  });
}
