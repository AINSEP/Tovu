import '../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sql } from 'kysely';
import { ToolInputError, type ToolRegistration } from '@jini-ai/core';
import { openSqliteFileKernel } from '#src/platform/db/kernel/drivers/sqlite';
import { LEDGER_TABLE } from '#src/platform/db/migrations/runner';
import { claimSiteRunning } from '#src/platform/site-dir/site-running';
import { peerFixture } from './peer-site-reads.fixture.js';

const inspection = (handler: ToolRegistration['handler']): ToolRegistration[] => [{
  descriptor: { id: 'inspect', readOnly: true, inputSchema: { type: 'object', properties: {} } },
  policy: { authorize: () => 'allow' }, handler,
}];
type Fixture = Awaited<ReturnType<typeof peerFixture>>;
const readB = (f: Fixture) => f.peer.resolve({ siteName: 'B', toolId: 'inspect', callerPrincipalId: f.a.ownerId, buildRegistrations: () => inspection(async () => null) });

/** Put B one step behind: the step's column is gone and the ledger does not record it. */
async function makeBehind(f: Fixture) {
  await f.b.kernel.execute(sql.raw('ALTER TABLE media DROP COLUMN description'));
  await f.b.kernel.execute(sql`DELETE FROM ${sql.table(LEDGER_TABLE)} WHERE id = ${'0046_media_description'}`);
}
const copiesOf = (f: Fixture, prefix = 'pre-migrations-') =>
  fs.readdirSync(path.join(path.dirname(f.b.paths.contentDbPath), 'ops')).filter(name => name.startsWith(prefix) && name.endsWith('.db'));
/** A fresh handle: a restore replaces the file, so the fixture's own writer still sees the old one. */
async function hasDescription(filePath: string): Promise<boolean> {
  const kernel = openSqliteFileKernel({ filePath }, { readOnly: true });
  try {
    return (await kernel.query(sql`SELECT 1 FROM pragma_table_info('media') WHERE name = 'description'`)).length === 1;
  } finally { await kernel.close(); }
}
const rejectsWith = (work: Promise<unknown>, pattern: RegExp) => assert.rejects(work, error => {
  assert.ok(error instanceof ToolInputError, "the invalid peer read is rejected as tool input");
  assert.match(error.message, pattern);
  return true;
});

test('an out-of-date site is backed up, upgraded, then read; two readers at once upgrade it once', async t => {
  const f = await peerFixture(t);
  await makeBehind(f);
  const [first, second] = await Promise.all([readB(f), readB(f)]);
  assert.notEqual(first, 'current');
  assert.notEqual(second, 'current');
  assert.equal(await hasDescription(f.b.paths.contentDbPath), true);
  const copies = copiesOf(f);
  assert.equal(copies.length, 1);
  assert.equal(await hasDescription(path.join(path.dirname(f.b.paths.contentDbPath), 'ops', copies[0]!)), false, 'the copy is from before');
  assert.equal(copiesOf(f, 'pre-chat-migrations-').length, 1);
  const lease = claimSiteRunning({ dir: f.b.dir, app: 'Web' }, { workspace: f.workspace, log: () => {} });
  assert.equal(lease.attached, null, 'the upgrade released the site');
  lease.release();
});

test('a failed upgrade puts the database back and says where the copy is', async t => {
  const f = await peerFixture(t);
  await makeBehind(f);
  // 0046 re-runs and commits; 0047 then fails because its column already exists.
  await f.b.kernel.execute(sql`DELETE FROM ${sql.table(LEDGER_TABLE)} WHERE id = ${'0047_change_set_actor_kind'}`);
  await rejectsWith(readB(f), /could not upgrade B's database, so it was put back as it was\. .*ops\/pre-migrations-.*\.db in B's site folder/);
  assert.equal(copiesOf(f).length, 1);
  assert.equal(await hasDescription(f.b.paths.contentDbPath), false);
});

test('a backup that cannot be written leaves the database unchanged', {
  skip: process.geteuid?.() === 0 && "Root can write through mode 0500, so this fixture cannot enforce read-only storage.",
}, async t => {
  const f = await peerFixture(t);
  await makeBehind(f);
  // A read-only ops folder: no copy can be written there.
  const ops = path.join(path.dirname(f.b.paths.contentDbPath), 'ops');
  fs.chmodSync(ops, 0o500);
  try {
    await rejectsWith(readB(f), /its content was left as it was/);
  } finally {
    fs.chmodSync(ops, 0o700);
  }
  assert.equal(await hasDescription(f.b.paths.contentDbPath), false);
});

test('a site open in another Tovu is not upgraded', async t => {
  const f = await peerFixture(t);
  await makeBehind(f);
  const lease = claimSiteRunning({ dir: f.b.dir, app: 'Desktop' }, { workspace: f.workspace, log: () => {} });
  t.after(() => lease.release());
  await rejectsWith(readB(f), /B is open in another Tovu \(Desktop\)/);
  assert.equal(await hasDescription(f.b.paths.contentDbPath), false);
});
