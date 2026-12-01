import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

let moduleId = 0;

for (const outcome of ['success', 'exit failure', 'spawn failure']) {
  test(`default scratch initializer handles ${outcome} without selecting an existing database`, async t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-init-port-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const repoRoot = path.join(root, 'checkout'), scratchRoot = path.join(root, 'scratch');
    fs.mkdirSync(repoRoot);
    const dir = path.join(scratchRoot, 'sites', 'tovu-scratch');
    const calls = [];
    const child = mock.module('node:child_process', { namedExports: {
      spawnSync(command, args, options) {
        calls.push({ command, args, options });
        assert.equal(command, process.execPath);
        assert.deepEqual(args, ['--import', 'tsx', 'apps/website/src/cli/main.ts', 'init', dir, '--name', 'Development scratch']);
        assert.deepEqual({ ...options, env: undefined }, { cwd: repoRoot, env: undefined, stdio: 'inherit', timeout: 120_000, windowsHide: true });
        assert.equal(options.env.TOVU_CONTENT_DB, undefined);
        assert.equal(options.env.TOVU_SITE_DIR, dir);
        if (outcome === 'spawn failure') return { status: null, error: new Error('could not spawn') };
        if (outcome === 'exit failure') return { status: 1 };
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'config.json'), '{}');
        fs.writeFileSync(path.join(dir, '.site-meta.json'), JSON.stringify({ siteId: 'initialized-id' }));
        return { status: 0 };
      },
    } });
    t.after(() => child.restore());
    const { prepareDevSitesHome } = await import(new URL(`../dev-sites-home.mjs?init-${moduleId++}`, import.meta.url).href);
    const logs = [];
    const selected = await prepareDevSitesHome({ repoRoot }, { env: {}, homeDir: root, scratchRoot, log: line => logs.push(line) });
    assert.equal(calls.length, 1);
    assert.equal(selected.dir, dir);
    if (outcome === 'success') {
      assert.equal(selected.dbPath, path.join(dir, 'data.nosync', 'content.db'));
      assert.equal(selected.env.TOVU_DB, undefined);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.site-meta.json'), 'utf8')), { siteId: 'initialized-id' });
    } else {
      assert.equal(selected.dbPath, ':memory:');
      assert.equal(selected.env.TOVU_DB, 'memory');
      assert.equal(logs.at(-1), 'tovu dev: scratch initialization is unavailable; continuing in memory. Changes will not persist; no existing site database will be migrated.');
      assert.equal(fs.existsSync(dir), false);
    }
  });
}
