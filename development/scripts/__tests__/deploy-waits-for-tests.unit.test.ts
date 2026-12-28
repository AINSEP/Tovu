import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { untestedReasons } from '../wait-for-tests.mjs';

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

test('a push to main runs the full suite, which is what the deploy waits for', () => {
  const plan = workflow('test-branch.yml').jobs.plan.steps.find((step: any) => step.id === 'tests');
  assert.match(plan.run, /"\$GITHUB_EVENT_NAME" == push && "\$GITHUB_REF" == refs\/heads\/main/);
});

type Run = { id: number; status: string; conclusion: string | null };
const passed: Run = { id: 1, status: 'completed', conclusion: 'success' };
const job = (name: string, conclusion = 'success') => ({ name, conclusion });

/** A clock that only moves when the waiter sleeps, and an API answering from the two tables. */
function fake(runs: Record<string, Run[][]>, testJobs = [job('root-tests'), job('jini-published-typecheck', 'skipped')]) {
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

test('a skipped test job blocks even when its run says success', async () => {
  const reasons = await untestedReasons(fake({}, [job('admin-tests', 'skipped')]));
  assert.match(reasons.join(), /admin-tests.*skipped/);
});

test('an API that keeps failing blocks the deploy', async () => {
  const api = fake({});
  api.getJson = async () => { throw new Error('rate limited'); };
  assert.match((await untestedReasons(api)).join(), /rate limited/);
});
