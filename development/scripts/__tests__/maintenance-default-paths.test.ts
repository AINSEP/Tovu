import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as contentDb from '../../../apps/website/src/platform/db/sqlite/content-db.js';

for (const scenario of [
  { script: 'migrate-page-embed-markers.ts', exitCode: undefined,
    message: 'OK: no stored Page body carries a retired data-embed-type attribute.' },
  { script: 'convert-legacy-doc-pages-to-html.ts', exitCode: 1,
    message: "NOT FOUND: 'contact' — no row with this slug exists. Nothing done for it." },
]) {
  test(`${scenario.script}: omitted --db resolves the repository default and dry-run opens it read-only`, async t => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'maintenance-default-'));
    const dbPath = path.join(scratch, 'content.db');
    contentDb.openContentDb({ filePath: dbPath }).$client.close();
    const bytes = readFileSync(dbPath);
    const expectedDefault = path.resolve(import.meta.dirname, '../../../infra/content.db');
    const resolved: string[] = [], opened: contentDb.ContentDb[] = [], messages: string[] = [];
    const argv = process.argv, exitCode = process.exitCode;
    t.after(() => {
      process.argv = argv; process.exitCode = exitCode;
      for (const db of opened) db.$client.close();
      rmSync(scratch, { recursive: true, force: true });
    });
    // Only the path-existence adapter is redirected. The real CLI, readonly opener,
    // SQLite queries and rewrite/conversion decisions execute on the fixture file.
    t.mock.module('../backfill-db-path.js', { namedExports: { resolveExistingDbPath: (file: string) => {
      assert.equal(file, expectedDefault); resolved.push(file); return dbPath;
    } } });
    t.mock.module('../../../apps/website/src/platform/db/sqlite/content-db.js', { namedExports: { ...contentDb,
      openContentDb: () => { throw new Error('dry run must not open a writable database'); },
      openContentDbReadOnly: ({ filePath }: { filePath: string }) => {
        assert.equal(filePath, dbPath); const db = contentDb.openContentDbReadOnly({ filePath }); opened.push(db); return db;
      },
    } });
    t.mock.method(console, 'log', (message: string) => { messages.push(message); });
    t.mock.method(console, 'error', (message: string) => { messages.push(message); });
    process.exitCode = undefined;
    process.argv = [process.execPath, path.resolve(import.meta.dirname, '..', scenario.script)];
    await import(new URL(`../${scenario.script}`, import.meta.url).href);
    assert.deepEqual(resolved, [expectedDefault]);
    assert.equal(opened.length, 1);
    assert.equal(messages.some(message => message.includes(scenario.message)), true, messages.join('\n'));
    assert.equal(process.exitCode, scenario.exitCode);
    assert.deepEqual(readFileSync(dbPath), bytes, 'default dry run must leave the database file unchanged');
  });
}
