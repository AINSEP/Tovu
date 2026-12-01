import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

// The child process runs the real CLI/default runNode; no compiler or npm process is started.
for (const failure of [
  { name: 'spawn error', result: "{ error: new Error('fixture spawn denied'), status: null }", message: /fixture spawn denied/ },
  { name: 'nonzero status', result: '{ status: 7, signal: null }', message: /Build step failed \(7\): fixture-npm/ },
  { name: 'signal termination', result: "{ status: null, signal: 'SIGKILL' }", message: /Build step failed \(SIGKILL\): fixture-npm/ },
]) {
  test(`default build runner propagates ${failure.name} before touching runtime output`, (t) => {
    const result = runCli({ t, script: 'development/scripts/build-server.mjs', preload: `
cp.spawnSync = (command, args, options) => {
  assert.equal(command, process.execPath);
  assert.deepEqual(args, ['fixture-npm', 'run', 'build', '--workspace=@tovu/contracts']);
  assert.deepEqual(options, { cwd: repo, stdio: 'inherit' });
  return ${failure.result};
};
fs.rmSync = () => assert.fail('a failed first step must not delete output');
`, }, { env: { npm_execpath: 'fixture-npm' } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, failure.message);
  });
}

test('build CLI refuses a missing npm entrypoint before launching a process', (t) => {
  const result = runCli({ t, script: 'development/scripts/build-server.mjs', preload: `
cp.spawnSync = () => assert.fail('missing npm must fail before spawning');
fs.rmSync = () => assert.fail('missing npm must preserve existing output');
` }, { env: { npm_execpath: '' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Run this script through npm run build:server so npm_execpath is available\./);
});

for (const assetsOnly of [false, true]) {
  test(`build CLI stages exact runtime paths with assets-only=${assetsOnly}`, (t) => {
    const result = runCli({ t, script: 'development/scripts/build-server.mjs', args: assetsOnly ? ['--assets-only'] : [], preload: `
const { pathToFileURL } = await import('node:url');
const compositionUrl = pathToFileURL(path.join(repo, 'development/scripts/compose-bundled-agent-plugins.mjs')).href;
const composition = await import(compositionUrl);
const commands = [], removed = [], copied = [];
cp.spawnSync = (command, args, options) => {
  assert.equal(command, process.execPath);
  assert.deepEqual(options, { cwd: repo, stdio: 'inherit' });
  commands.push(args); return { status: 0 };
};
fs.rmSync = (file, options) => { assert.deepEqual(options, { recursive: true, force: true }); removed.push(path.relative(repo, file)); };
fs.mkdirSync = () => {};
fs.cpSync = (from, to, options) => { assert.equal(options.recursive, true); assert.equal(options.filter, composition.skipTestFolders); copied.push([path.relative(repo, from), path.relative(repo, to)]); };
mock.module(compositionUrl, { namedExports: { ...composition, composeBundledAgentPluginRoot(required, optional) {
  assert.deepEqual(required, { repoRoot: repo, outputRoot: path.join(repo, 'dist/content/agent-plugins') });
  assert.equal(optional.npmCli, ${assetsOnly ? 'undefined' : "'fixture-npm'"});
  assert.deepEqual(commands, ${assetsOnly ? '[]' : `[
    ['fixture-npm', 'run', 'build', '--workspace=@tovu/contracts'],
    ['fixture-npm', 'run', 'build', '--workspace=@tovu/sdk'],
    [path.join(repo, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'],
    [path.join(repo, 'development/scripts/emit-dist-package-json.mjs')]]`});
  assert.deepEqual(removed, ${assetsOnly ? '[]' : "['dist/src']"}.concat(['dist/content', 'dist/src/platform/db/drizzle', 'dist/src/platform/db/drizzle-database-journal']));
  assert.deepEqual(copied, ['content/templates', 'content/themes', 'content/agent-plugin-overlays', 'content/public', 'src/platform/db/drizzle'].map(relative => [relative.startsWith('src/') ? 'apps/website/' + relative : relative, 'dist/' + relative]));
  console.log('fixture runtime staged');
} } });
` }, { env: { npm_execpath: 'fixture-npm' } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'fixture runtime staged\n');
  });
}
