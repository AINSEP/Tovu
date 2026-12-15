import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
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

test('development composition asks for the resolved npm before staging package payloads', () => {
  const source = fs.readFileSync(new URL('../compose-bundled-agent-plugins.mjs', import.meta.url), 'utf8');
  const resolved = source.indexOf('resolveNpmCliEntrypoint({ env })');
  assert.ok(resolved > 0, 'development composition must resolve npm itself');
  assert.ok(resolved < source.indexOf('composeBundledAgentPluginRoot({ repoRoot, outputRoot: path.join(repoRoot, DEV_COMPOSED_AGENT_PLUGINS_DIR)'), 'npm resolves before the composition runs');
});
