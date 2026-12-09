import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { openMemorySqliteKernel } from '../../kernel/drivers/sqlite.js';
import { ownerPasskeys, ownerPasskeysSchema, OWNER_PASSKEYS_SQL } from '../0041_owner_passkeys.js';

for (const { name, apply } of [
  { name: 'bootstrap', apply: async ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => {
    for (const statement of OWNER_PASSKEYS_SQL) await kernel.execute(sql.raw(statement));
  } },
  { name: 'builder', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.run(async db => {
    for (const statement of ownerPasskeysSchema({ schema: db.schema, dialect: 'sqlite' }, {})) await statement.execute();
  }) },
  { name: 'migration', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => ownerPasskeys({ checksum: 'b'.repeat(64) }, {}).up(kernel, { note: assert.fail }) },
]) {
  test(`0041 ${name} reserves credentials per workspace and indexes the owning principal`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await apply({ kernel });
    await kernel.execute(sql`INSERT INTO owner_passkeys VALUES ('w','owner','credential','public-key',7,'example.test')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_passkeys VALUES ('w','other','credential','replacement',8,'example.test')`), {
      code: 'SQLITE_CONSTRAINT_PRIMARYKEY', message: 'UNIQUE constraint failed: owner_passkeys.workspace_id, owner_passkeys.credential_id',
    });
    await kernel.execute(sql`INSERT INTO owner_passkeys VALUES ('foreign','other','credential','foreign-key',12,'other.test')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_passkeys VALUES ('w','owner','missing-counter','public',NULL,'example.test')`), {
      code: 'SQLITE_CONSTRAINT_NOTNULL', message: 'NOT NULL constraint failed: owner_passkeys.counter',
    });
    assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('idx_owner_passkeys_scope') ORDER BY seqno`), [
      { name: 'workspace_id' }, { name: 'principal_id' },
    ]);
    assert.deepEqual(await kernel.query(sql`SELECT lower(type) AS type FROM pragma_table_info('owner_passkeys') WHERE name = 'counter'`), [{ type: 'integer' }]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM owner_passkeys ORDER BY workspace_id`), [
      { workspace_id: 'foreign', principal_id: 'other', credential_id: 'credential', public_key: 'foreign-key', counter: 12, rp_id: 'other.test' },
      { workspace_id: 'w', principal_id: 'owner', credential_id: 'credential', public_key: 'public-key', counter: 7, rp_id: 'example.test' },
    ]);
  });
}
