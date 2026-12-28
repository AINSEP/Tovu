import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const GUARD = path.resolve('.github/actions/npm-exit-guard/bin');
const hasTimeout = spawnSync('bash', ['-c', 'type -P timeout']).status === 0;

/** A PATH holding the guard first, then an npm and npx that run `body` and record how they were started. */
function fakeNpm(t: { after: (fn: () => void) => void }, { body = '' }: { body?: string } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'npm-exit-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.jsonl');
  mkdirSync(bin);
  const script = path.join(root, 'npm-cli.js');
  writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const log = ${JSON.stringify(log)};
fs.appendFileSync(log, JSON.stringify({ flags: process.execArgv, args: process.argv.slice(2) }) + '\\n');
const calls = fs.readFileSync(log, 'utf8').trim().split('\\n').length;
${body}
`);
  chmodSync(script, 0o755);
  for (const name of ['npm', 'npx']) symlinkSync(script, path.join(bin, name));
  const run = (name: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync(name, args, { encoding: 'utf8', env: { ...process.env, ...env, PATH: [GUARD, bin, process.env.PATH].join(path.delimiter) } });
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { run, calls };
}

const FLAGS = ['--no-maglev', '--no-concurrent-sparkplug'];

for (const name of ['npm', 'npx']) {
  test(`${name} runs once with the background compilers off, its arguments intact and its own exit code`, (t) => {
    const { run, calls } = fakeNpm(t, { body: 'process.exit(7);' });
    assert.equal(run(name, ['run', 'a b', '--', '--x=1']).status, 7);
    assert.deepEqual(calls(), [{ flags: FLAGS, args: ['run', 'a b', '--', '--x=1'] }]);
  });
}

test('npm ci that never exits is stopped and tried again', { skip: !hasTimeout && 'needs the timeout command' }, (t) => {
  const { run, calls } = fakeNpm(t, { body: 'if (calls === 1) setInterval(() => {}, 1000);' });
  const result = run('npm', ['ci', '--prefix', 'apps/admin'], { NPM_CI_LIMIT_SECONDS: '3' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), Array(2).fill({ flags: FLAGS, args: ['ci', '--prefix', 'apps/admin'] }));
  assert.match(result.stdout, /::warning::npm ci attempt 1 ended with status 124/);
});

test('npm ci that fails twice fails the step', { skip: !hasTimeout && 'needs the timeout command' }, (t) => {
  const { run, calls } = fakeNpm(t, { body: 'process.exit(9);' });
  assert.equal(run('npm', ['ci']).status, 9);
  assert.equal(calls().length, 2);
});

test('every release job that installs packages adds the guard after choosing Node and before the install', () => {
  const workflow = load(readFileSync(path.resolve('.github/workflows/desktop-release.yml'), 'utf8')) as any;
  const installing = Object.entries<any>(workflow.jobs).filter(([, job]) => job.steps?.some((step: any) => /\bnpm ci\b/.test(step.run ?? '')));
  assert.ok(installing.length > 0, 'desktop-release.yml should have at least one job that runs npm ci');
  for (const [name, job] of installing) {
    const guard = job.steps.findIndex((step: any) => step.uses === './.github/actions/npm-exit-guard');
    assert.ok(guard > job.steps.findIndex((step: any) => step.uses?.startsWith('actions/setup-node@')), `${name}: guard must follow setup-node`);
    assert.ok(guard < job.steps.findIndex((step: any) => /\bnpm\b/.test(step.run ?? '')), `${name}: guard must come before the first npm command`);
  }
});
