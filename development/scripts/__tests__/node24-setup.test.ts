import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
type Fixture = { root: string; bin: string; log: string };

/** Real shell adapters; PATH fakes observe child commands without installing or gating. */
function fixture({ t }: { t: TestContext }, _optional = {}): Fixture {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'tovu-node24 fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'fake-bin');
  const log = path.join(root, 'npm-calls');
  mkdirSync(bin);
  mkdirSync(path.join(root, 'development/scripts'), { recursive: true });
  for (const name of ['ci-local.sh', 'setup.sh', 'check-node-version.sh']) {
    const source = path.join(repoRoot, 'development/scripts', name);
    // Allow the previous runner to execute unchanged when demonstrating its missing preflight.
    if (existsSync(source)) copyFileSync(source, path.join(root, 'development/scripts', name));
  }
  writeFileSync(path.join(root, '.node-version'), '24\n');
  writeFileSync(path.join(root, '.nvmrc'), '24\n');
  writeFileSync(path.join(bin, 'node'), '#!/bin/bash\nprintf "%s\\n" "$FIXTURE_NODE_VERSION"\nexit "$FIXTURE_NODE_EXIT"\n', { mode: 0o755 });
  writeFileSync(path.join(bin, 'npm'), `#!/bin/bash
printf '%s|%s\\n' "$PWD" "$*" >> "$FIXTURE_NPM_LOG"
if [[ "$*" == "$FIXTURE_FAIL_COMMAND" ]]; then exit 13; fi
`, { mode: 0o755 });
  return { root, bin, log };
}

function runScript({ checkout, script, args = [] }: { checkout: Fixture; script: string; args?: string[] },
  { version = 'v24.1.0', nodeExit = '0', failCommand = '' } = {}) {
  return spawnSync('/bin/bash', [path.join(checkout.root, 'development/scripts', script), ...args], {
    cwd: tmpdir(), encoding: 'utf8', env: {
      ...process.env, BASH_ENV: '/dev/null', PATH: `${checkout.bin}:/usr/bin:/bin`,
      FIXTURE_NODE_VERSION: version, FIXTURE_NODE_EXIT: nodeExit,
      FIXTURE_NPM_LOG: checkout.log, FIXTURE_FAIL_COMMAND: failCommand,
    },
  });
}

function calls({ checkout }: { checkout: Fixture }, _optional = {}): string[] {
  if (!existsSync(checkout.log)) return [];
  return readFileSync(checkout.log, 'utf8').trim().split('\n');
}

test('host version selectors agree on the CI Node 24 major', () => {
  assert.equal(readFileSync(path.join(repoRoot, '.node-version'), 'utf8').trim(), '24');
  assert.equal(readFileSync(path.join(repoRoot, '.nvmrc'), 'utf8').trim(), '24');
});

for (const version of ['v22.18.0', 'v25.0.0', 'v24.0.0-rc.1', 'UNTRUSTED-PROBE-DETAIL']) {
  test(`ci-local refuses ${version} before any npm gate`, (t) => {
    const checkout = fixture({ t });
    const result = runScript({ checkout, script: 'ci-local.sh' }, { version });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(calls({ checkout }), []);
    assert.match(result.stderr, /Node 24/);
    assert.match(result.stderr, /nvm install/);
    assert.doesNotMatch(result.stderr, /UNTRUSTED-PROBE-DETAIL/);
  });
}

test('ci-local fails closed when the Node probe cannot execute', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'ci-local.sh' }, { nodeExit: '127' });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls({ checkout }), []);
  assert.match(result.stderr, /could not run node --version/i);
  assert.match(result.stderr, /Node 24/);
});

test('ci-local fails closed when Node is absent from PATH', (t) => {
  const checkout = fixture({ t });
  rmSync(path.join(checkout.bin, 'node'));
  // The runner and preflight need only bash and dirname before their Node probe.
  const tools = path.join(checkout.root, 'tools');
  mkdirSync(tools);
  for (const command of ['bash', 'dirname']) {
    const source = [`/bin/${command}`, `/usr/bin/${command}`].find(existsSync);
    assert.ok(source, `${command} is required by the real Bash adapter`);
    copyFileSync(source, path.join(tools, command));
  }
  const result = spawnSync('/bin/bash', [path.join(checkout.root, 'development/scripts/ci-local.sh')], {
    cwd: tmpdir(), encoding: 'utf8', env: { ...process.env, BASH_ENV: '/dev/null', PATH: tools },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls({ checkout }), []);
  assert.match(result.stderr, /could not run node --version/i);
});

for (const selector of ['.node-version', '.nvmrc']) {
  test(`ci-local refuses a missing ${selector} before any gate`, (t) => {
    const checkout = fixture({ t });
    rmSync(path.join(checkout.root, selector));
    const result = runScript({ checkout, script: 'ci-local.sh' });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(calls({ checkout }), []);
    assert.match(result.stderr, /version selectors/i);
  });
}

test('ci-local refuses selectors that disagree before any gate', (t) => {
  const checkout = fixture({ t });
  writeFileSync(path.join(checkout.root, '.nvmrc'), '22\n');
  const result = runScript({ checkout, script: 'ci-local.sh' });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls({ checkout }), []);
  assert.match(result.stderr, /version selectors/i);
});

test('version selector contents are validated as data and never executed', (t) => {
  const checkout = fixture({ t });
  const payload = '$(touch SELECTOR-WAS-EXECUTED)';
  for (const name of ['.node-version', '.nvmrc']) writeFileSync(path.join(checkout.root, name), payload);
  const result = runScript({ checkout, script: 'ci-local.sh' });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls({ checkout }), []);
  assert.equal(existsSync(path.join(checkout.root, 'SELECTOR-WAS-EXECUTED')), false);
  assert.doesNotMatch(result.stderr, /SELECTOR-WAS-EXECUTED/);
});

test('stable Node 24 gates the checkout when invoked from an unrelated directory', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'ci-local.sh' });
  assert.equal(result.status, 0, result.stderr);
  const observed = calls({ checkout });
  assert.equal(observed[0], `${checkout.root}|run check:moved-specifiers`);
  assert.equal(observed[1], `${checkout.root}|run typecheck`);
  assert.equal(observed.at(-1), `${checkout.root}|run admin:build`);
  assert.match(result.stdout, /GATE SUMMARY/);
});

test('a failed gate still runs later gates and makes ci-local fail on Node 24', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'ci-local.sh' }, { failCommand: 'run typecheck' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(calls({ checkout }).at(-1), `${checkout.root}|run admin:build`);
  assert.match(result.stdout, /FAIL  typecheck \(root\)/);
  assert.match(result.stdout, /PASS  admin:build/);
});

test('an old-import gate failure cannot produce a green local summary', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'ci-local.sh' }, { failCommand: 'run check:moved-specifiers' });
  assert.equal(result.status, 1, result.stderr);
  assert.ok(calls({ checkout }).includes(`${checkout.root}|run check:moved-specifiers`));
  assert.equal(calls({ checkout }).at(-1), `${checkout.root}|run admin:build`);
  assert.match(result.stdout, /FAIL  check:moved-specifiers/);
  assert.match(result.stdout, /PASS  admin:build/);
});

test('ci-local help remains available when Node cannot run', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'ci-local.sh', args: ['--help'] }, { nodeExit: '127' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage:/);
  assert.deepEqual(calls({ checkout }), []);
});

test('npm setup is wired to the portable setup adapter', () => {
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.setup, 'bash development/scripts/setup.sh');
});

test('setup refuses the wrong Node before installing or building', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'setup.sh' }, { version: 'v22.18.0' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Node 24/);
  assert.deepEqual(calls({ checkout }), []);
});

test('setup on Node 24 preserves the root install and admin install/build order', (t) => {
  const checkout = fixture({ t });
  const result = runScript({ checkout, script: 'setup.sh' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls({ checkout }), ['install', 'run admin:install', 'run admin:build']
    .map(command => `${checkout.root}|${command}`));
});

for (const failCommand of ['install', 'run admin:install', 'run admin:build']) {
  test(`setup propagates failure of ${failCommand} and stops later work`, (t) => {
    const checkout = fixture({ t });
    const result = runScript({ checkout, script: 'setup.sh' }, { failCommand });
    assert.equal(result.status, 13, result.stderr);
    const commands = ['install', 'run admin:install', 'run admin:build'];
    assert.deepEqual(calls({ checkout }), commands.slice(0, commands.indexOf(failCommand) + 1)
      .map(command => `${checkout.root}|${command}`));
  });
}

test('the named old-import check invokes the existing scanner', () => {
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts['check:moved-specifiers'], 'node --import tsx development/scripts/check-moved-specifiers.ts');
});

for (const { project, script } of [
  { project: '.', script: 'build' },
  { project: 'apps/admin', script: 'build' },
  { project: 'apps/site-chat', script: 'build' },
  { project: 'apps/desktop', script: 'release:inputs' },
]) {
  test(`${project} ${script} stops release work when the old-import check fails`, (t) => {
    const checkout = fixture({ t });
    const directory = path.join(checkout.root, project);
    mkdirSync(directory, { recursive: true });
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, project, 'package.json'), 'utf8'));
    const command = project === '.' ? 'run check:moved-specifiers' : '--prefix ../.. run check:moved-specifiers';
    // Execute the actual release command chain with observable npm, without running a compiler.
    const result = spawnSync('/bin/bash', ['-c', manifest.scripts[script]], {
      cwd: directory, encoding: 'utf8', env: {
        ...process.env, BASH_ENV: '/dev/null', PATH: `${checkout.bin}:/usr/bin:/bin`,
        FIXTURE_NODE_VERSION: 'v24.1.0', FIXTURE_NODE_EXIT: '0',
        FIXTURE_NPM_LOG: checkout.log, FIXTURE_FAIL_COMMAND: command,
      },
    });
    assert.equal(result.status, 13, result.stderr);
    assert.deepEqual(calls({ checkout }), [`${directory}|${command}`]);
    assert.equal(result.stdout, '');
  });
}
