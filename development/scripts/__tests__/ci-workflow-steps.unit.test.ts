import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { gateBase } from '../gate-base.mjs';

const workflow = (name: string) => load(readFileSync(path.resolve('.github/workflows', name), 'utf8')) as any;
const ci = workflow('ci.yml');
const commands = (name: string) => Object.values<any>(workflow(name).jobs).flatMap(job => job.steps ?? []).map(step => String(step.run ?? ''));

test('every command step in CI still runs after an earlier step fails', () => {
  for (const [name, job] of Object.entries<any>(ci.jobs)) {
    for (const step of job.steps.filter((entry: any) => entry.run)) {
      assert.match(String(step.if ?? ''), /!cancelled\(\)|always\(\)/, `${name}: ${step.name ?? step.run}`);
    }
  }
});

test('the embed marker unit and CLI checks each report an outcome', () => {
  const steps: any[] = ci.jobs['build-and-test'].steps;
  for (const command of [
    'node --import tsx --test development/scripts/__tests__/check-embed-marker-drift.test.ts',
    'npm run check:embed-marker-drift -- --no-db',
  ]) {
    const step = steps.find(entry => entry.run?.trim() === command);
    assert.ok(step, `embed marker check needs an independent step: ${command}`);
    assert.equal(step['continue-on-error'], true);
  }
});

test('the typechecks CI leaves to Jini Published Typecheck run there, on the same events', () => {
  const other = workflow('jini-published-typecheck.yml');
  for (const event of ['push', 'pull_request']) assert.deepEqual(other.on[event], ci.on[event], event);
  for (const command of ['npm run typecheck', 'npm --prefix apps/admin run typecheck']) {
    const runs = (run: string) => run.split('\n').some(line => line.trim() === command || line.trim().startsWith(command + ' >'));
    assert.ok(commands('jini-published-typecheck.yml').some(runs), `${command} must run in Jini Published Typecheck`);
    assert.ok(!commands('ci.yml').some(runs), `${command} must not run a second time in CI`);
  }
});

test('the SDK build used by CI compiles with tsrs', () => {
  const sdk = JSON.parse(readFileSync('packages/sdk/package.json', 'utf8'));
  assert.match(sdk.scripts.build, /^tsrs\s/);
});

test('the contracts build invoked during CI installs compiles with tsrs', () => {
  const contracts = JSON.parse(readFileSync('packages/contracts/package.json', 'utf8'));
  assert.match(contracts.scripts.build, /^tsrs\s/);
});

test('no workflow takes its base from the pull request payload, which can be behind the merge commit', () => {
  for (const name of readdirSync('.github/workflows')) {
    assert.doesNotMatch(readFileSync(path.resolve('.github/workflows', name), 'utf8'), /pull_request\.base\.sha/, name);
    for (const [id, job] of Object.entries<any>(workflow(name).jobs)) {
      const steps: any[] = job.steps ?? [];
      const first = steps.findIndex(step => JSON.stringify(step).includes('steps.gate-base.'));
      if (first === -1) continue;
      const resolve = steps.findIndex(step => step.id === 'gate-base' && step.run === 'node development/scripts/gate-base.mjs');
      assert.ok(resolve !== -1 && resolve < first, `${name}: ${id} must resolve the base before using it`);
      const checkout = steps.find(step => String(step.uses).startsWith('actions/checkout@'));
      assert.equal(checkout?.with?.['fetch-depth'], 0, `${name}: ${id} needs full history`);
    }
  }
});

test('the base keeps every commit of the pull request and none of the newer target', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'gate-base-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = (file: string) => { writeFileSync(path.join(cwd, file), file); git('add', file); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const opened = commit('start');
  git('switch', '-qc', 'change');
  commit('ours-1');
  const head = commit('ours-2');
  git('switch', '-q', 'main');
  const target = commit('theirs');
  git('update-ref', 'refs/remotes/origin/main', target);
  const event = { pull_request: { base: { sha: opened, ref: 'main' }, head: { sha: head } } };
  const resolve = () => gateBase({ eventName: 'pull_request', event, cwd });
  const changed = () => git('diff', '--name-only', resolve().prSha, 'HEAD').split('\n');

  git('switch', '-qc', 'merge-ref');
  git('merge', '-q', '--no-ff', '-m', 'merge ref', head);
  assert.deepEqual(resolve(), { sha: target, prSha: target });
  assert.deepEqual(changed(), ['ours-1', 'ours-2']);

  // A head checkout: HEAD^1 would be the pull request's own earlier commit and hide `ours-1`.
  git('switch', '-q', 'change');
  assert.deepEqual(resolve(), { sha: opened, prSha: opened });
  assert.deepEqual(changed(), ['ours-1', 'ours-2']);

  // A branch that merged the target itself is also a merge commit, but not GitHub's one.
  git('merge', '-q', '--no-ff', '-m', 'update branch', 'main');
  event.pull_request.head.sha = git('rev-parse', 'HEAD');
  assert.deepEqual(resolve(), { sha: target, prSha: target });
  assert.deepEqual(changed(), ['ours-1', 'ours-2']);

  assert.deepEqual(gateBase({ eventName: 'push', event: { before: opened }, cwd }), { sha: opened, prSha: '' });
  assert.deepEqual(gateBase({ eventName: 'push', event: { before: '0'.repeat(40) }, cwd }), { sha: '', prSha: '' });
  assert.deepEqual(gateBase({ eventName: 'workflow_dispatch', event: {}, cwd }), { sha: '', prSha: '' });
});
