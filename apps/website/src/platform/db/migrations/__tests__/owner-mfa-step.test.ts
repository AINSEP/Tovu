import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sql } from 'kysely';
import { eachDialect } from '../../kernel/__tests__/dialect-matrix.js';
import { listColumns } from '@jini-ai/db/kernel';
import { CONTENT_MIGRATIONS } from '../index.js';
import { runMigrations } from '../runner.js';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { openMemorySqliteKernel } from '../../kernel/drivers/sqlite.js';
import { ownerMfa, ownerMfaSchema, OWNER_MFA_SQL } from '../0040_owner_mfa.js';

for (const { name, apply } of [
  { name: 'bootstrap', apply: async ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => {
    for (const statement of OWNER_MFA_SQL) await kernel.execute(sql.raw(statement));
  } },
  { name: 'builder', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.run(async db => {
    for (const statement of ownerMfaSchema({ schema: db.schema, dialect: 'sqlite' }, {})) await statement.execute();
  }) },
  { name: 'migration', apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => ownerMfa({ checksum: 'a'.repeat(64) }, {}).up(kernel, { note: assert.fail }) },
]) {
  test(`0040 ${name} stores bounded challenges with scoped token uniqueness and nullable enrollment secrets`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await apply({ kernel });
    assert.deepEqual(await kernel.query(sql`SELECT name, lower(type) AS type, "notnull" AS required FROM pragma_table_info('owner_mfa_pending') WHERE name IN ('expires_at','attempts','sealed_secret') ORDER BY name`), [
      { name: 'attempts', type: 'integer', required: 1 },
      { name: 'expires_at', type: 'integer', required: 1 },
      { name: 'sealed_secret', type: 'text', required: 0 },
    ]);
    await kernel.execute(sql`INSERT INTO owner_mfa_factors VALUES ('w','owner','sealed',42)`);
    await kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('w','owner','login','digest',1800000000000,2,NULL)`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('w','other','enroll','digest',1800000000000,0,'sealed')`), {
      code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: owner_mfa_pending.workspace_id, owner_mfa_pending.token_hash',
    });
    await kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('foreign','other','enroll','digest',1800000000000,0,'sealed')`);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM owner_mfa_factors`), [{ workspace_id: 'w', principal_id: 'owner', sealed_secret: 'sealed', last_step: 42 }]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM owner_mfa_pending ORDER BY workspace_id`), [
      { workspace_id: 'foreign', principal_id: 'other', purpose: 'enroll', token_hash: 'digest', expires_at: 1800000000000, attempts: 0, sealed_secret: 'sealed' },
      { workspace_id: 'w', principal_id: 'owner', purpose: 'login', token_hash: 'digest', expires_at: 1800000000000, attempts: 2, sealed_secret: null },
    ]);
  });
}

for (const adapter of eachDialect({ tables: ['owner_mfa_factors', 'owner_mfa_pending'], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] MFA migration preserves recovery kits, adds bounded proofs and applies once`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === 'sqlite') t.after(() => kernel.close());
    await kernel.execute(sql`INSERT INTO owner_recovery_codes VALUES ('upgrade', 'owner', 'kept-hash')`);
    await kernel.execute(sql`DROP TABLE owner_mfa_pending`);
    await kernel.execute(sql`DROP TABLE owner_mfa_factors`);
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === '0040_owner_mfa');
    assert.ok(step, 'owner MFA schema must be registered in the content history');
    const options = { ledgerTable: 'mfa_test_migrations' };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [step.id]);
    assert.deepEqual((await listColumns({ kernel, table: 'owner_mfa_factors' })).map(column => column.name).sort(),
      ['workspace_id', 'principal_id', 'sealed_secret', 'last_step'].sort());
    assert.deepEqual((await listColumns({ kernel, table: 'owner_mfa_pending' })).map(column => column.name).sort(),
      ['workspace_id', 'principal_id', 'purpose', 'token_hash', 'expires_at', 'attempts', 'sealed_secret'].sort());
    await kernel.execute(sql`INSERT INTO owner_mfa_factors VALUES ('a', 'owner', 'sealed', 100)`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_mfa_factors VALUES ('a', 'owner', 'other', 101)`));
    await kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('a', 'owner', 'login', 'first', 1800000000000, 0, NULL)`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('a', 'owner', 'login', 'second', 1800000000000, 0, NULL)`));
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('a', 'other', 'login', 'first', 1800000000000, 0, NULL)`));
    await kernel.execute(sql`INSERT INTO owner_mfa_pending VALUES ('b', 'owner', 'login', 'first', 1800000000000, 0, NULL)`);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
    assert.deepEqual(await kernel.query(sql`SELECT code_hash FROM owner_recovery_codes WHERE workspace_id = 'upgrade'`), [{ code_hash: 'kept-hash' }]);
  });
}
