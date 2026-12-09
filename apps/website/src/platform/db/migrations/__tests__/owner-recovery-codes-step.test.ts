import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sql } from 'kysely';
import { eachDialect } from '../../kernel/__tests__/dialect-matrix.js';
import { listColumns } from '@jini-ai/db/kernel';
import { CONTENT_MIGRATIONS } from '../index.js';
import { runMigrations } from '../runner.js';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { openMemorySqliteKernel } from '../../kernel/drivers/sqlite.js';
import { ownerRecoveryCodes, ownerRecoveryCodesSchema, OWNER_RECOVERY_CODES_SQL } from '../0039_owner_recovery_codes.js';

for (const { name, apply } of [
  { name: 'bootstrap', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.execute(sql.raw(OWNER_RECOVERY_CODES_SQL)) },
  { name: 'builder', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.run(db => ownerRecoveryCodesSchema({ schema: db.schema }, {}).execute()) },
  { name: 'migration', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => ownerRecoveryCodes({ checksum: 'a'.repeat(64) }, {}).up(kernel, { note: assert.fail }) },
]) {
  test(`0039 ${name} requires complete recovery scope and isolates equal hashes by owner`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await apply({ kernel });
    for (const column of ['workspace_id', 'principal_id', 'code_hash']) {
      const values = { workspace_id: 'w', principal_id: 'owner', code_hash: 'digest', [column]: null };
      await assert.rejects(kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES (${values.workspace_id}, ${values.principal_id}, ${values.code_hash})`), {
        code: 'SQLITE_CONSTRAINT_NOTNULL', message: `NOT NULL constraint failed: owner_recovery_codes.${column}`,
      });
    }
    await kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('w','owner','digest'), ('w','other','digest'), ('foreign','owner','digest'), ('w','owner','second')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('w','owner','digest')`), {
      code: 'SQLITE_CONSTRAINT_PRIMARYKEY', message: 'UNIQUE constraint failed: owner_recovery_codes.workspace_id, owner_recovery_codes.principal_id, owner_recovery_codes.code_hash',
    });
    assert.deepEqual(await kernel.query(sql`SELECT * FROM owner_recovery_codes ORDER BY workspace_id, principal_id, code_hash`), [
      { workspace_id: 'foreign', principal_id: 'owner', code_hash: 'digest' },
      { workspace_id: 'w', principal_id: 'other', code_hash: 'digest' },
      { workspace_id: 'w', principal_id: 'owner', code_hash: 'digest' },
      { workspace_id: 'w', principal_id: 'owner', code_hash: 'second' },
    ]);
  });
}

for (const adapter of eachDialect({ tables: ['owner_recovery_codes'], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] recovery migration adds only scoped hashes, enforces uniqueness, and applies once`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === 'sqlite') t.after(() => kernel.close());
    await kernel.execute(sql`DROP TABLE owner_recovery_codes`);
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === '0039_owner_recovery_codes');
    assert.ok(step, 'recovery schema must be registered in the content history');
    const options = { ledgerTable: 'recovery_test_migrations' };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [step.id]);
    assert.deepEqual((await listColumns({ kernel, table: 'owner_recovery_codes' })).map(column => column.name).sort(),
      ['workspace_id', 'principal_id', 'code_hash'].sort());
    await kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('a', 'owner', 'hash')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('a', 'owner', 'hash')`));
    await kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('b', 'owner', 'hash')`);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
    assert.equal((await kernel.query(sql`SELECT code_hash FROM owner_recovery_codes`)).length, 2);
  });
}
