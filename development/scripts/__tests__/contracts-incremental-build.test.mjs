import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const tsrsCli = path.join(path.dirname(require.resolve('tsrs/package.json')), 'bin', 'tsrs');
const configUrl = new URL('../../../packages/contracts/tsconfig.json', import.meta.url);

// Written before enabling incremental compilation: the second build rewrites index.js today.
test('admin predev leaves fresh contracts untouched and still emits changed source', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-contracts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { compilerOptions } = JSON.parse(await readFile(configUrl, 'utf8'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions,
    include: ['src/**/*.ts'] }));
  const source = path.join(root, 'src/index.ts');
  const output = path.join(root, 'dist/index.js');
  await writeFile(source, 'export const revision = 1;');
  const build = () => {
    const result = spawnSync(process.execPath, [tsrsCli, '-p', root], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  build();
  // A deterministic old mtime distinguishes a skipped write without a timing-sensitive sleep.
  await utimes(output, 100, 100);
  const before = (await stat(output)).mtimeMs;
  build();
  assert.equal((await stat(output)).mtimeMs, before, 'fresh output must not trigger the API watcher');
  await writeFile(source, 'export const revision = 2;');
  build();
  assert.match(await readFile(output, 'utf8'), /revision = 2/);
});
