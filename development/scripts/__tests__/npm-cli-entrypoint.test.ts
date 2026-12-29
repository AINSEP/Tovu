import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeDevBundledAgentPlugins } from '../compose-bundled-agent-plugins.mjs';
import { resolveNpmCliEntrypoint } from '../npm-cli-entrypoint.mjs';

test('an npm-launched process keeps npm_execpath as the entrypoint', () => {
  assert.equal(resolveNpmCliEntrypoint(
    { env: { npm_execpath: '/npm/bin/npm-cli.js' }, execPath: '/usr/local/bin/node', platform: 'linux' },
    { exists: () => assert.fail('npm_execpath needs no lookup') },
  ), '/npm/bin/npm-cli.js');
});

test('a bare node run finds the npm that ships beside node on POSIX', () => {
  const asked: string[] = [];
  assert.equal(resolveNpmCliEntrypoint({ env: {}, execPath: '/opt/node/bin/node', platform: 'linux' }, {
    exists: (file: string) => { asked.push(file); return file === '/opt/node/lib/node_modules/npm/bin/npm-cli.js'; },
  }), '/opt/node/lib/node_modules/npm/bin/npm-cli.js');
  assert.deepEqual(asked, ['/opt/node/lib/node_modules/npm/bin/npm-cli.js']);
});

test('Windows looks under the node program folder', () => {
  assert.equal(resolveNpmCliEntrypoint({ env: {}, execPath: 'C:\\Program Files\\nodejs\\node.exe', platform: 'win32' }, {
    exists: (file: string) => file === 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
  }), 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js');
});

test('no npm beside node resolves to undefined so callers keep their own refusal', () => {
  assert.equal(resolveNpmCliEntrypoint({ env: {}, execPath: '/opt/node/bin/node', platform: 'linux' }, { exists: () => false }), undefined);
});

test('development composition invokes the resolved npm CLI for the selected package', t => {
  const source = fs.readFileSync(new URL('../compose-bundled-agent-plugins.mjs', import.meta.url), 'utf8');
  const resolved = source.indexOf('resolveNpmCliEntrypoint({ env })');
  assert.ok(resolved > 0, 'development composition must resolve npm itself');
  assert.ok(resolved < source.indexOf('return composeBundledAgentPluginRoot({ repoRoot, outputRoot }'), 'npm resolves before the composition runs');

  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-npm-compose-')));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const packageRoot = path.join(repoRoot, 'node_modules', 'fixture-plugin');
  const invocationFile = path.join(repoRoot, 'invocation.json');
  const npmCli = path.join(repoRoot, 'npm-cli.cjs');
  fs.mkdirSync(path.join(repoRoot, 'content', 'agent-plugins'), { recursive: true });
  const payloadRoot = path.join(packageRoot, 'payload');
  fs.mkdirSync(payloadRoot, { recursive: true });
  fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({ name: 'fixture-plugin', version: '1.0.0' }));
  fs.writeFileSync(path.join(payloadRoot, 'plugin.json'), JSON.stringify({ name: 'fixture-plugin' }));
  fs.writeFileSync(path.join(payloadRoot, 'SKILL.md'), 'Fixture payload');
  fs.writeFileSync(npmCli, `
    require('node:fs').writeFileSync(${JSON.stringify(invocationFile)}, JSON.stringify({
      cli: process.argv[1], cwd: process.cwd(), args: process.argv.slice(2),
    }));
    process.stdout.write(JSON.stringify([{files: [{path: 'payload/plugin.json'}, {path: 'payload/SKILL.md'}]}]));
  `);

  const output = composeDevBundledAgentPlugins({ repoRoot, env: { npm_execpath: npmCli } }, {
    selection: new Map([['fixture-plugin', 'fixture-plugin/payload']]),
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(invocationFile, 'utf8')), {
    cli: npmCli, cwd: packageRoot,
    args: ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--workspaces=false'],
  });
  assert.equal(fs.readFileSync(path.join(output, 'fixture-plugin', 'SKILL.md'), 'utf8'), 'Fixture payload');
});

test('native and non-npm launchers fall back to the bundled npm script', () => {
  const bundled = '/opt/node/lib/node_modules/npm/bin/npm-cli.js';
  const deps = { exists: (file: string) => file === bundled };
  for (const npm_execpath of ['/usr/bin/pnpm', '/usr/bin/yarn.cjs', '/usr/bin/npm']) {
    const input = { env: { npm_execpath }, execPath: '/opt/node/bin/node', platform: 'linux' };
    assert.equal(resolveNpmCliEntrypoint(input, deps), bundled);
    assert.equal(resolveNpmCliEntrypoint(input, { exists: () => false }), undefined);
  }
  assert.equal(resolveNpmCliEntrypoint({
    env: { npm_execpath: 'C:\\tools\\npm.cmd' }, execPath: 'C:\\node\\node.exe', platform: 'win32',
  }, { exists: file => file === 'C:\\node\\node_modules\\npm\\bin\\npm-cli.js' }),
  'C:\\node\\node_modules\\npm\\bin\\npm-cli.js');
});
