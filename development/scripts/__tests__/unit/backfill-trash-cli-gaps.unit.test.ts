import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

// Real SQLite tables and SQL run; only opening and the restore-point port are replaced.
function trashPorts({ apply, failBackup = false, defaultPath = false }: { apply: boolean; failBackup?: boolean; defaultPath?: boolean }, _options = {}) {
  return `
const { pathToFileURL } = await import('node:url');
const { default: Database } = await import('better-sqlite3');
const dbPath = ${defaultPath ? "path.join(repo, 'infra/content.db')" : "path.resolve('fixture-trash.db')"};
const client = new Database(':memory:');
client.exec("CREATE TABLE posts (id TEXT, workspace_id TEXT, title TEXT, slug TEXT, deleted_at TEXT, version INTEGER);" +
  "INSERT INTO posts VALUES ('old-post', 'ws-fixture', 'Old post', 'old-post-slug', '2020-01-01', 4);" +
  "CREATE TABLE trashed_items (id TEXT, workspace_id TEXT, entity_type TEXT, entity_id TEXT, trashed_at TEXT, purge_after TEXT," +
  "actor_principal_id TEXT, display_title TEXT, display_subtitle TEXT, entity_version INTEGER, UNIQUE(workspace_id, entity_type, entity_id));");
const url = ({ relative }, _options = {}) => pathToFileURL(path.join(repo, relative)).href;
const contentUrl = url({ relative: 'apps/website/src/platform/db/sqlite/content-db.ts' });
const content = await import(contentUrl);
const open = (required, expected) => { assert.deepEqual(required, { filePath: dbPath }); assert.equal(${apply}, expected); return { $client: client }; };
mock.module(contentUrl, { namedExports: { ...content, openContentDb: required => open(required, true), openContentDbReadOnly: required => open(required, false) } });
const pathUrl = url({ relative: 'development/scripts/backfill-db-path.ts' });
mock.module(pathUrl, { namedExports: { resolveExistingDbPath(file) { assert.equal(file, dbPath); return file; } } });
const opsUrl = url({ relative: 'apps/website/src/platform/db/sqlite/db-ops.ts' });
mock.module(opsUrl, { namedExports: { SqliteDbOpsAdapter: class {
  constructor(required) { assert.equal(required.db.$client, client); assert.equal(required.filePath, dbPath); }
  async captureRestorePoint(required) {
    assert.deepEqual(required, { scopeId: 'backfill-trashed-items' });
    assert.deepEqual(client.prepare('SELECT * FROM trashed_items').all(), [], 'capture must precede inserts');
    ${failBackup ? "throw new Error('fixture backup failed');" : "return { artifactRef: 'fixture-backup.db', watermarkAtCapture: 17 };"}
  }
} } });
const NativeDate = Date;
globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : ['2026-11-01T00:00:00.000Z'])); } };
process.on('exit', () => {
  const rows = client.prepare('SELECT entity_type, entity_id, trashed_at, purge_after, actor_principal_id, display_title FROM trashed_items').all();
  assert.deepEqual(rows, ${apply && !failBackup ? "[{ entity_type: 'post', entity_id: 'old-post', trashed_at: '2020-01-01', purge_after: '2026-12-01T00:00:00.000Z', actor_principal_id: 'system-trash-backfill', display_title: 'Old post' }]" : '[]'});
  console.log('VERIFIED persisted trash rows=' + rows.length); client.close();
});
`;
}

for (const apply of [false, true]) {
  test(`trash backfill CLI ${apply ? 'captures before inserting' : 'counts without writing'} and reports absent domains`, (t) => {
    const result = runCli({ t, script: 'development/scripts/backfill-trashed-items.ts',
      args: ['--db', 'fixture-trash.db', ...(apply ? ['--apply'] : [])], preload: trashPorts({ apply }) });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    if (apply) {
      assert.match(result.stdout, /RESTORE POINT CAPTURED: artifactRef='fixture-backup.db' watermarkAtCapture=17/);
      assert.match(result.stdout, /BACKFILLED: post — 1 row\(s\) indexed\./);
      assert.match(result.stdout, /SKIPPED: media — table not present/);
      assert.match(result.stdout, /Done: 1 row\(s\) indexed, purge_after = 2026-12-01T00:00:00\.000Z/);
    } else {
      assert.match(result.stdout, /DRY RUN: post — 1 row\(s\) would be indexed\./);
      assert.match(result.stdout, /DRY RUN: media — table not present.*skipped/);
      assert.match(result.stdout, /DRY RUN: 1 row\(s\) total\. Re-run with --apply to write\./);
    }
    assert.match(result.stdout, new RegExp('VERIFIED persisted trash rows=' + (apply ? '1' : '0')));
  });
}

test('trash backfill CLI defaults to infra/content.db in dry-run mode', (t) => {
  const result = runCli({ t, script: 'development/scripts/backfill-trashed-items.ts', preload: trashPorts({ apply: false, defaultPath: true }) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN: 1 row\(s\) total/);
  assert.match(result.stdout, /VERIFIED persisted trash rows=0/);
});

test('trash backfill CLI reports a failed restore point and leaves the index empty', (t) => {
  const result = runCli({ t, script: 'development/scripts/backfill-trashed-items.ts', args: ['--db', 'fixture-trash.db', '--apply'],
    preload: trashPorts({ apply: true, failBackup: true }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture backup failed/);
  assert.equal(result.stdout, 'VERIFIED persisted trash rows=0\n');
});
