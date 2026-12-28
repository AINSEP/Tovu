import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { buildPlan } from '../affected-tests.js';
import { isAncestorOfHead, lastTestedBase } from '../last-tested-base.mjs';
import { PLANNED_SKIPS, untestedReasons } from '../wait-for-tests.mjs';

const workflows = path.resolve('.github/workflows');
const workflow = (name: string) => load(readFileSync(path.join(workflows, name), 'utf8')) as any;
const WAIT = 'node development/scripts/wait-for-tests.mjs';
const ships = (step: any) => /\bflyctl deploy\b/.test(step.run ?? '') || (step.uses?.startsWith('docker/build-push-action@') && step.with?.push === true);

test('every job that deploys or publishes an image needs the job that waits for the tests', () => {
  const paths: string[] = [];
  for (const file of readdirSync(workflows).filter(name => name.endsWith('.yml'))) {
    const jobs: Record<string, any> = workflow(file).jobs ?? {};
    const waiting = Object.keys(jobs).filter(name => jobs[name].steps?.some((step: any) => step.run === WAIT));
    for (const [name, job] of Object.entries(jobs)) {
      if (!job.steps?.some(ships)) continue;
      paths.push(file);
      assert.ok([job.needs ?? []].flat().some(need => waiting.includes(need)), `${file} ${name} must need a job that runs ${WAIT}`);
      assert.doesNotMatch(String(job.if ?? ''), /always\(\)|cancelled\(\)|failure\(\)/, `${file} ${name} must not run past a failed wait`);
    }
    for (const name of waiting) assert.doesNotMatch(String(jobs[name].if ?? ''), /./, `${file} ${name} must never be skipped`);
  }
  assert.deepEqual(paths.sort(), ['fly-deploy.yml', 'publish-image.yml']);
});

test('a push to main is planned, and its route diff measured, from the last commit that passed', () => {
  const { jobs } = workflow('test-branch.yml');
  const plan = jobs.plan.steps.find((step: any) => step.id === 'tests');
  assert.match(plan.run, /"\$GITHUB_REF" == refs\/heads\/main \]\]; then\s+BASE_REF="\$\(node development\/scripts\/last-tested-base\.mjs\)"/);
  assert.equal(jobs.plan.permissions.actions, 'read');
  assert.match(jobs['route-coverage'].with['diff-base'], /needs\.plan\.outputs\.tested-base/);
});

/** A repository where `good` passed, `red` broke a test and HEAD only touches a document. */
function redThenDocs(t: { after: (done: () => void) => void }) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'tested-base-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = (file: string) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), 'x\n');
    git('add', file);
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  return { cwd, git, good: commit('start.txt'), red: commit('apps/admin/src/broken.test.ts'), sha: commit('development/docs/notes.md') };
}

const pushRun = (id: number, head_sha: string, conclusion = 'success') => ({ id, head_sha, conclusion });
const listing = (runs: ReturnType<typeof pushRun>[]) => async (url: string) => {
  assert.match(url, /test-branch\.yml\/runs\?event=push&branch=main&status=success/);
  return { workflow_runs: runs };
};

test('a docs commit on top of a red one tests the red one again', async t => {
  const { cwd, git, good, red, sha } = redThenDocs(t);
  const runs = [pushRun(1, good), pushRun(2, red, 'failure'), pushRun(3, 'f'.repeat(40))];
  const base = await lastTestedBase({ repo: 'o/r', sha, getJson: listing(runs), isAncestor: commit => isAncestorOfHead({ sha: commit, cwd }) });
  assert.equal(base, good);
  const changed = git('diff', '--name-only', base, 'HEAD').split('\n');
  assert.deepEqual(buildPlan(changed, changed, () => '').admin, ['apps/admin/src/broken.test.ts']);
});

test('with no passing ancestor there is no base, so everything runs', async t => {
  const { cwd, sha } = redThenDocs(t);
  const isAncestor = (commit: string) => isAncestorOfHead({ sha: commit, cwd });
  for (const runs of [[], [pushRun(1, 'f'.repeat(40))], [pushRun(2, sha)]]) {
    assert.equal(await lastTestedBase({ repo: 'o/r', sha, getJson: listing(runs), isAncestor }), '');
  }
});

type Run = { id: number; status: string; conclusion: string | null };
const passed: Run = { id: 1, status: 'completed', conclusion: 'success' };
const job = (name: string, conclusion = 'success') => ({ name, conclusion });

/** A clock that only moves when the waiter sleeps, and an API answering from the two tables. */
function fake(runs: Record<string, Run[][]>, testJobs = [job('plan'), job('Root tests (shard 1/32)'), job('jini-published-typecheck', 'skipped')]) {
  let clock = 0;
  const polls: Record<string, number> = {};
  // Typecheck run ids sit above 100, so a jobs request says which workflow it is about.
  const getJson = async (url: string) => {
    const file = /workflows\/([^/]+)\/runs/.exec(url)?.[1];
    if (!file) {
      const jobs = Number(/runs\/(\d+)\/jobs/.exec(url)?.[1]) > 100 ? [job('typecheck-against-registry')] : testJobs;
      return { total_count: jobs.length, jobs };
    }
    assert.match(url, /head_sha=abc&event=push&branch=main/);
    const answers = runs[file] ?? [[passed]];
    const poll = polls[file] ?? 0;
    polls[file] = poll + 1;
    const offset = file === 'test-branch.yml' ? 0 : 100;
    return { workflow_runs: answers[Math.min(poll, answers.length - 1)]!.map(run => ({ ...run, id: run.id + offset })) };
  };
  return { repo: 'o/r', sha: 'abc', getJson, now: () => clock, sleep: async (ms: number) => { clock += ms; } };
}

test('passed runs, including one that is still going at first, allow the deploy', async () => {
  const running = { id: 1, status: 'in_progress', conclusion: null };
  assert.deepEqual(await untestedReasons(fake({ 'test-branch.yml': [[], [running], [passed]] })), []);
});

test('a failed, cancelled, skipped or missing run blocks the deploy', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const reasons = await untestedReasons(fake({ 'test-branch.yml': [[{ ...passed, conclusion }]] }));
    assert.match(reasons.join(), new RegExp(`test-branch\\.yml.*${conclusion}`), conclusion);
  }
  assert.match((await untestedReasons(fake({ 'test-branch.yml': [[]] }))).join(), /no run/);
  assert.match((await untestedReasons(fake({ 'jini-published-typecheck.yml': [[]] }))).join(), /jini-published-typecheck\.yml.*no run/);
});

test('a run that never finishes blocks the deploy', async () => {
  const running = { id: 1, status: 'queued', conclusion: null };
  assert.match((await untestedReasons(fake({ 'test-branch.yml': [[running]] }))).join(), /still queued/);
});

test('the newest run for the commit decides', async () => {
  const runs = { 'test-branch.yml': [[passed, { id: 2, status: 'completed', conclusion: 'failure' }]] };
  assert.equal((await untestedReasons(fake(runs))).length, 1);
});

const skippedRoots = job('Root tests (shard ${{ matrix.shard }})', 'skipped');

test('a job the passed plan left out does not block', async () => {
  const jobs = [job('plan'), ...PLANNED_SKIPS.map(name => job(name, 'skipped')), skippedRoots, job('Desktop tests (shard ${{ matrix.shard }}/4)', 'skipped')];
  assert.deepEqual(await untestedReasons(fake({}, jobs)), []);
});

test('any other skipped job blocks even when its run says success', async () => {
  const unplanned = await untestedReasons(fake({}, [job('plan'), job('jini-ci-workflow', 'skipped')]));
  assert.match(unplanned.join(), /jini-ci-workflow.*skipped/);
  for (const jobs of [[skippedRoots], [job('plan', 'skipped'), skippedRoots], [job('plan', 'failure'), skippedRoots]]) {
    assert.match((await untestedReasons(fake({}, jobs))).join(), /Root tests.*skipped/);
  }
});

test('a job skipped beside a failed one does not hide the failure', async () => {
  const reasons = await untestedReasons(fake({}, [job('plan'), job('build-server', 'failure'), skippedRoots]));
  assert.match(reasons.join(), /build-server ended failure/);
});

test('the jobs allowed to be skipped are exactly the ones the plan decides', () => {
  const planned = Object.entries<any>(workflow('test-branch.yml').jobs)
    .filter(([, value]) => String(value.if ?? '').includes('needs.plan.outputs.plan'))
    .map(([id, value]) => String(value.name ?? id).split(' (shard ')[0]);
  assert.deepEqual([...PLANNED_SKIPS].sort(), planned.sort());
});

test('an API that keeps failing blocks the deploy', async () => {
  const api = fake({});
  api.getJson = async () => { throw new Error('rate limited'); };
  assert.match((await untestedReasons(api)).join(), /rate limited/);
});
