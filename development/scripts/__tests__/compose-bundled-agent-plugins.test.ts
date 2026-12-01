/** Plugins plan v2 §3.3-3.4 (D0a): one composed bundled root; the build fails, never the boot. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SELECTED_AGENT_PLUGIN_PACKAGES } from '../../../apps/website/src/features/agent-plugins/bundled-catalog.ts';
import { composeBundledAgentPluginRoot, composeDevBundledAgentPlugins, DEV_COMPOSED_AGENT_PLUGINS_DIR } from '../compose-bundled-agent-plugins.mjs';

// Agent plugins ship as subpaths of one package: `@jini-ai/agent-plugins/<id>`.
const PACKAGE = '@jini-ai/agent-plugins/jev';
const PACKAGE_DIR = 'node_modules/@jini-ai/agent-plugins';

/** A checkout with two Tovu content plugins and one installed plugin package; npm listing is a port. */
function fixture(t: TestContext) {
  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'tovu-compose-agent-plugins-')));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const write = (relative: string, bytes: string) => {
    const target = path.join(repoRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  };
  write('content/agent-plugins/how-tovu-works/plugin.json', JSON.stringify({ name: 'how-tovu-works' }));
  write('content/agent-plugins/__tests__/shared.test.mjs', '// shared content tests');
  write('content/agent-plugins/fly/plugin.json', JSON.stringify({ name: 'fly' }));
  // `path` and `workflowFile` name files in the operator's site, not payload files: never checked.
  write('content/agent-plugins/fly/jini-deploy-configs.json', JSON.stringify({ schemaVersion: 1, generators: [
    { id: 'fly', module: 'deploy-configs/fly.mjs', candidatePaths: [{ path: 'fly.toml', order: 1 }], workflowFile: 'fly-deploy.yml' },
  ] }));
  write('content/agent-plugins/fly/deploy-configs/fly.mjs', 'export {};');
  write(`${PACKAGE_DIR}/package.json`, JSON.stringify({ name: '@jini-ai/agent-plugins', exports: {
    '.': './dist/index.js', './jev': './jev/plugin.json', './jev/*': './jev/*',
  } }));
  write(`${PACKAGE_DIR}/jev/plugin.json`, JSON.stringify({ name: 'jev' }));
  write(`${PACKAGE_DIR}/jev/skills/jev/SKILL.md`, '# jev v1');
  const files = ['package.json', 'jev/plugin.json', 'jev/skills/jev/SKILL.md'];
  const outputRoot = path.join(repoRoot, 'dist/content/agent-plugins');
  const options = { selection: new Map([['jev', PACKAGE]]), listPackageFiles: () => files };
  const read = (relative: string) => fs.readFileSync(path.join(outputRoot, relative), 'utf8');
  const siblings = () => fs.readdirSync(path.dirname(outputRoot)).sort();
  return { repoRoot, outputRoot, options, files, write, read, siblings };
}

test('composes Tovu content and the selected package payload into one root and leaves no staging folder', t => {
  const f = fixture(t);
  const composed = composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, f.options);
  assert.deepEqual(composed, { outputRoot: f.outputRoot, pluginIds: ['fly', 'how-tovu-works', 'jev'] });
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v1');
  assert.equal(f.read('fly/deploy-configs/fly.mjs'), 'export {};');
  // Test fixtures import repo sources the payload never ships; they stay in content/, not the composed root.
  assert.equal(fs.existsSync(path.join(f.outputRoot, '__tests__')), false);
  assert.equal(fs.existsSync(path.join(f.outputRoot, 'package.json')), false, 'only the payload folder is staged');
  assert.deepEqual(f.siblings(), ['agent-plugins']);
});

test('repeat composition follows unchanged packages, changed bytes and a changed selection', t => {
  const f = fixture(t);
  const input = { repoRoot: f.repoRoot, outputRoot: f.outputRoot };
  const first = composeBundledAgentPluginRoot(input, f.options);
  assert.deepEqual(composeBundledAgentPluginRoot(input, f.options), first);
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v1');
  f.write(`${PACKAGE_DIR}/jev/skills/jev/SKILL.md`, '# jev v2');
  composeBundledAgentPluginRoot(input, f.options);
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v2');
  assert.deepEqual(composeBundledAgentPluginRoot(input, { selection: new Map() }).pluginIds, ['fly', 'how-tovu-works']);
  assert.equal(fs.existsSync(path.join(f.outputRoot, 'jev')), false);
  assert.deepEqual(f.siblings(), ['agent-plugins']);
});

test('an id in both content and a selected package fails and keeps the previous output', t => {
  const f = fixture(t);
  const input = { repoRoot: f.repoRoot, outputRoot: f.outputRoot };
  composeBundledAgentPluginRoot(input, f.options);
  f.write('content/agent-plugins/jev/plugin.json', JSON.stringify({ name: 'jev' }));
  assert.throws(() => composeBundledAgentPluginRoot(input, f.options), /'jev' is both in content\/agent-plugins and in a selected package/);
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v1');
  assert.deepEqual(f.siblings(), ['agent-plugins']);
});

test('a selected package that does not resolve fails the build', t => {
  const f = fixture(t);
  const selection = new Map([...f.options.selection, ['missing', '@jini-ai/agent-plugins/missing']]);
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, { ...f.options, selection }), /missing\/plugin\.json/);
  assert.equal(fs.existsSync(f.outputRoot), false);
  assert.deepEqual(f.siblings(), []);
});

test('a payload without plugin.json fails the build', t => {
  const f = fixture(t);
  const listPackageFiles = () => f.files.filter(file => file !== 'jev/plugin.json');
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, { ...f.options, listPackageFiles }), /manifest is absent/);
});

test('a selection key that differs from the plugin name its package declares fails the build', t => {
  const f = fixture(t);
  const selection = new Map([['jev-typo', PACKAGE]]);
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, { ...f.options, selection }),
    /\[jev-typo\] differ from the plugin names their packages declare \[jev\]/);
});

test('two selection ids cannot alias one package even when its last expected id matches the manifest', t => {
  const f = fixture(t);
  const input = { repoRoot: f.repoRoot, outputRoot: f.outputRoot };
  composeBundledAgentPluginRoot(input, f.options);
  const selection = new Map([['alias', PACKAGE], ['jev', PACKAGE]]);
  assert.throws(() => composeBundledAgentPluginRoot(input, { ...f.options, selection }), {
    name: 'Error', message: 'Selected agent plugin ids [alias, jev] differ from the plugin names their packages declare [jev].',
  });
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v1');
  assert.deepEqual(f.siblings(), ['agent-plugins']);
});

test('every payload path a jini-*.json contribution names must exist inside that plugin', t => {
  const f = fixture(t);
  f.write('content/agent-plugins/fly/jini-deploy-ops.json', JSON.stringify({ schemaVersion: 1, platforms: [{ id: 'fly', module: 'deploy-ops/fly.mjs' }] }));
  f.write('content/agent-plugins/how-tovu-works/jini-admin-surfaces.json', JSON.stringify({ surfaces: [
    { entry: 'ui/panel.html', handlerModule: 'ui/panel.handler.mjs', files: ['ui/panel.mjs', '../fly/deploy-configs/fly.mjs'] },
  ], href: 'development/docs/guide.md' }));
  for (const file of ['ui/panel.html', 'ui/panel.handler.mjs', 'ui/panel.mjs']) f.write(`content/agent-plugins/how-tovu-works/${file}`, '');
  const error = (() => {
    try { composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, f.options); }
    catch (caught) { return caught as Error; }
    assert.fail('composition should refuse missing payload files');
  })();
  assert.equal(error.message, [
    'Agent plugin contribution files name payload files that are missing:',
    'fly/jini-deploy-ops.json: deploy-ops/fly.mjs',
    'how-tovu-works/jini-admin-surfaces.json: ../fly/deploy-configs/fly.mjs',
  ].join('\n'));
  assert.equal(fs.existsSync(f.outputRoot), false);
});

test('a contribution check also covers selected package payloads', t => {
  const f = fixture(t);
  f.write(`${PACKAGE_DIR}/jev/jini-agent-tools.json`, JSON.stringify({ tools: [{ module: 'tools/run.mjs' }] }));
  const listPackageFiles = () => [...f.files, 'jev/jini-agent-tools.json'];
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, { ...f.options, listPackageFiles }),
    /jev\/jini-agent-tools\.json: tools\/run\.mjs/);
});

test('contribution paths reject directories root references and absolute escapes without replacing prior output', t => {
  const f = fixture(t);
  const input = { repoRoot: f.repoRoot, outputRoot: f.outputRoot };
  composeBundledAgentPluginRoot(input, f.options);
  const outside = path.join(f.repoRoot, 'outside.mjs');
  f.write('outside.mjs', 'export {};');
  f.write('content/agent-plugins/fly/jini-agent-tools.json', JSON.stringify({
    tools: [{ module: 'deploy-configs' }, { handlerModule: '.' }, { entry: outside }],
  }));
  assert.throws(() => composeBundledAgentPluginRoot(input, f.options), {
    name: 'Error', message: [
      'Agent plugin contribution files name payload files that are missing:',
      'fly/jini-agent-tools.json: deploy-configs', 'fly/jini-agent-tools.json: .', `fly/jini-agent-tools.json: ${outside}`,
    ].join('\n'),
  });
  assert.equal(f.read('jev/skills/jev/SKILL.md'), '# jev v1');
  assert.equal(fs.existsSync(path.join(f.outputRoot, 'fly/jini-agent-tools.json')), false);
  assert.deepEqual(f.siblings(), ['agent-plugins']);
});

test('contribution traversal checks nested string arrays and ignores null scalar metadata and site paths', t => {
  const f = fixture(t);
  f.write('content/agent-plugins/fly/jini-agent-tools.json', JSON.stringify({
    tools: [{ module: null, enabled: false, limit: 3, files: ['deploy-configs/fly.mjs', ['assets/helper.mjs']] }],
    entry: true, handlerModule: 42, href: 'not-a-payload.md', path: 'site-only.toml',
  }));
  f.write('content/agent-plugins/fly/assets/helper.mjs', 'export const helper = 7;');
  const composed = composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, f.options);
  assert.deepEqual(composed.pluginIds, ['fly', 'how-tovu-works', 'jev']);
  assert.equal(f.read('fly/assets/helper.mjs'), 'export const helper = 7;');
  assert.equal(f.read('fly/deploy-configs/fly.mjs'), 'export {};');
  fs.rmSync(path.join(f.repoRoot, 'content/agent-plugins/fly/assets/helper.mjs'));
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, f.options), {
    name: 'Error', message: 'Agent plugin contribution files name payload files that are missing:\nfly/jini-agent-tools.json: assets/helper.mjs',
  });
  assert.equal(f.read('fly/assets/helper.mjs'), 'export const helper = 7;', 'failed validation preserves the previous root');
});

test('an empty selection composes Tovu content alone without npm', t => {
  const f = fixture(t);
  const composed = composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, { selection: new Map(), npmCli: undefined });
  assert.deepEqual(composed.pluginIds, ['fly', 'how-tovu-works']);
});

test('relative output paths compose valid contribution files just like absolute paths', t => {
  const f = fixture(t);
  const outputRoot = path.relative(process.cwd(), f.outputRoot);
  const composed = composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot }, f.options);
  assert.deepEqual(composed.pluginIds, ['fly', 'how-tovu-works', 'jev']);
  assert.equal(f.read('fly/deploy-configs/fly.mjs'), 'export {};');
});

test('swapped selection keys fail the build even when the complete set of plugin names matches', t => {
  const f = fixture(t);
  f.write(`${PACKAGE_DIR}/package.json`, JSON.stringify({ name: '@jini-ai/agent-plugins', exports: { './*': './*' } }));
  f.write(`${PACKAGE_DIR}/other/plugin.json`, JSON.stringify({ name: 'other' }));
  const selection = new Map([['other', PACKAGE], ['jev', '@jini-ai/agent-plugins/other']]);
  assert.throws(() => composeBundledAgentPluginRoot({ repoRoot: f.repoRoot, outputRoot: f.outputRoot }, {
    selection, listPackageFiles: () => [...f.files, 'other/plugin.json'],
  }), /differ from the plugin names their packages declare/);
  assert.equal(fs.existsSync(f.outputRoot), false);
});

test('development composes into the gitignored folder unless the operator already points at a bundled root', t => {
  const f = fixture(t);
  assert.equal(composeDevBundledAgentPlugins({ repoRoot: f.repoRoot, env: { TOVU_BUNDLED_AGENT_PLUGINS_DIR: '/operator/root' } }, f.options), '/operator/root');
  assert.equal(fs.existsSync(path.join(f.repoRoot, DEV_COMPOSED_AGENT_PLUGINS_DIR)), false);
  const composedDir = composeDevBundledAgentPlugins({ repoRoot: f.repoRoot, env: {} }, f.options);
  assert.equal(composedDir, path.join(f.repoRoot, '.generated/bundled-agent-plugins'));
  assert.equal(fs.readFileSync(path.join(composedDir, 'jev/skills/jev/SKILL.md'), 'utf8'), '# jev v1');
});

test('the development composer can be embedded without a script argument and preserves the operator root', () => {
  const moduleUrl = new URL('../compose-bundled-agent-plugins.mjs', import.meta.url).href;
  const source = `const { composeDevBundledAgentPlugins } = await import(${JSON.stringify(moduleUrl)});
    process.stdout.write(composeDevBundledAgentPlugins({ repoRoot: '/must-not-be-read', env: { TOVU_BUNDLED_AGENT_PLUGINS_DIR: '/operator/root' } }));`;
  const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '--eval', source], {
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '/operator/root');
});

test('the real composition CLI stages the default catalog into its own checkout and announces the result', t => {
  const f = fixture(t);
  fs.rmSync(path.join(f.repoRoot, 'content/agent-plugins/fly'), { recursive: true });
  f.write(`${PACKAGE_DIR}/package.json`, JSON.stringify({ name: '@jini-ai/agent-plugins', exports: { './*': './*' } }));
  const files: string[] = [];
  for (const [id, specifier] of SELECTED_AGENT_PLUGIN_PACKAGES) {
    assert.equal(specifier, `@jini-ai/agent-plugins/${id}`);
    f.write(`${PACKAGE_DIR}/${id}/plugin.json`, JSON.stringify({ name: id }));
    f.write(`${PACKAGE_DIR}/${id}/payload.txt`, `payload for ${id}`);
    files.push(`${id}/plugin.json`, `${id}/payload.txt`);
  }
  f.write(`${PACKAGE_DIR}/files.json`, JSON.stringify(files));
  f.write('fake-npm.cjs', `const assert = require('node:assert/strict');
    assert.deepEqual(process.argv.slice(2), ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--workspaces=false']);
    const files = JSON.parse(require('node:fs').readFileSync('files.json', 'utf8'));
    process.stdout.write(JSON.stringify([{ files: files.map(path => ({ path })) }]));`);
  const cli = path.join(f.repoRoot, 'development/scripts/compose-bundled-agent-plugins.mjs');
  // Preserve the main symlink so import.meta.url selects this disposable checkout, not the user's.
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.symlinkSync(fileURLToPath(new URL('../compose-bundled-agent-plugins.mjs', import.meta.url)), cli);
  fs.symlinkSync(fileURLToPath(new URL('../stage-selected-agent-plugin-assets.ts', import.meta.url)), path.join(path.dirname(cli), 'stage-selected-agent-plugin-assets.ts'));
  const catalog = path.join(f.repoRoot, 'apps/website/src/features/agent-plugins/bundled-catalog.ts');
  fs.mkdirSync(path.dirname(catalog), { recursive: true });
  fs.symlinkSync(fileURLToPath(new URL('../../../apps/website/src/features/agent-plugins/bundled-catalog.ts', import.meta.url)), catalog);
  const result = spawnSync(process.execPath, ['--preserve-symlinks-main', cli], {
    cwd: f.repoRoot, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, npm_execpath: path.join(f.repoRoot, 'fake-npm.cjs') },
  });
  assert.equal(result.status, 0, result.stderr);
  const outputRoot = path.join(f.repoRoot, DEV_COMPOSED_AGENT_PLUGINS_DIR);
  const expectedIds = ['how-tovu-works', ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()].sort();
  assert.deepEqual(fs.readdirSync(outputRoot).sort(), expectedIds);
  for (const id of SELECTED_AGENT_PLUGIN_PACKAGES.keys()) {
    assert.equal(fs.readFileSync(path.join(outputRoot, id, 'payload.txt'), 'utf8'), `payload for ${id}`);
  }
  assert.equal(result.stdout, `tovu: composed ${expectedIds.length} bundled agent plugins into ${outputRoot}; restart the API to seed them.\n`);
  assert.deepEqual(fs.readdirSync(path.dirname(outputRoot)), ['bundled-agent-plugins']);
});
