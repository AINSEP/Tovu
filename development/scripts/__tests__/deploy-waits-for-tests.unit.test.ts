import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { buildPlan } from '../affected-tests.js';
import { isAncestorOfHead, lastTestedBase } from '../last-tested-base.mjs';
import { completedMainTests, PLANNED_SKIPS, untestedReasons } from '../wait-for-tests.mjs';

const workflows = path.resolve('.github/workflows');
const workflow = (name: string) => load(readFileSync(path.join(workflows, name), 'utf8')) as any;
const WAIT = 'node development/scripts/wait-for-tests.mjs';
const CHECK_FLY = 'node development/scripts/check-fly-deploy-tests.mjs';
const ships = (step: any) => /\bflyctl deploy\b/.test(step.run ?? '') || (step.uses?.startsWith('docker/build-push-action@') && step.with?.push === true);

test('every job that deploys or publishes an image needs the job that waits for the tests', () => {
  const paths: string[] = [];
  for (const file of readdirSync(workflows).filter(name => name.endsWith('.yml'))) {
    const jobs: Record<string, any> = workflow(file).jobs ?? {};
    const command = file === 'fly-deploy.yml' ? CHECK_FLY : WAIT;
    const waiting = Object.keys(jobs).filter(name => jobs[name].steps?.some((step: any) => step.run === command));
    for (const [name, job] of Object.entries(jobs)) {
      if (!job.steps?.some(ships)) continue;
      paths.push(file);
      assert.ok([job.needs ?? []].flat().some(need => waiting.includes(need)), `${file} ${name} must need a job that runs ${command}`);
      if (file === 'fly-deploy.yml') {
        // A manual-only prerequisite is skipped on completion events. Explicit results
        // enforce the two gates even though the job cannot use implicit success().
        assert.match(job.if, /^!cancelled\(\) && needs\.wait-for-tests\.result == 'success' && needs\.wait-for-tests\.outputs\.sha != '' && needs\.jini-published-typecheck\.result != 'failure' && \(github\.event_name != 'workflow_dispatch' \|\| needs\.jini-published-typecheck\.result == 'success'\)$/);
      } else {
        assert.doesNotMatch(String(job.if ?? ''), /always\(\)|cancelled\(\)|failure\(\)/, `${file} ${name} must not run past a failed wait`);
      }
    }
    if (file !== 'fly-deploy.yml') {
      for (const name of waiting) assert.doesNotMatch(String(jobs[name].if ?? ''), /./, `${file} ${name} must never be skipped`);
    }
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
function fake(
  runs: Record<string, Run[][]>,
  testJobs = [job('plan'), job('Root tests (shard 1/32)'), job('jini-published-typecheck', 'skipped')],
  ciJobs = [job('build-and-test'), job('desktop-error-boundaries'), job('Coverage integrity inputs (shard 1)'), job('coverage-integrity')],
) {
  let clock = 0;
  const polls: Record<string, number> = {};
  // The run id range identifies the workflow when the jobs URL only has a run id.
  const offsets: Record<string, number> = { "test-branch.yml": 0, "jini-published-typecheck.yml": 100, "ci.yml": 200 };
  const getJson = async (url: string) => {
    const file = /workflows\/([^/]+)\/runs/.exec(url)?.[1];
    if (!file) {
      const id = Number(/runs\/(\d+)\/jobs/.exec(url)?.[1]);
      const jobs = id > 200 ? ciJobs : id > 100 ? [job('typecheck-against-registry')] : testJobs;
      return { total_count: jobs.length, jobs };
    }
    assert.match(url, /head_sha=abc&event=push&branch=main/);
    const answers = runs[file] ?? [[passed]];
    const poll = polls[file] ?? 0;
    polls[file] = poll + 1;
    const offset = offsets[file]!;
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

test('CI must pass before a commit can deploy or publish', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const reasons = await untestedReasons(fake({ 'ci.yml': [[{ ...passed, conclusion }]] }));
    assert.deepEqual(reasons, [`ci.yml: the run ended ${conclusion}`]);
  }
  assert.deepEqual(await untestedReasons(fake({ 'ci.yml': [[]] })), ['ci.yml: no run for this commit']);
});

test('a push to main has no planned CI job skips', async () => {
  // The draft-PR conditions never apply to main push runs, even to the coverage shards.
  const jobs = [job('build-and-test'), job('Coverage integrity inputs (shard 1)', 'skipped')];
  const reasons = await untestedReasons(fake({}, undefined, jobs));
  assert.deepEqual(reasons, ['ci.yml: job Coverage integrity inputs (shard 1) ended skipped']);
});

test('the waiter reads later jobs when the API rejects large pages', async () => {
  const api = fake({});
  const getJson = api.getJson;
  const pages: number[] = [];
  api.getJson = async (url) => {
    if (!url.includes('/runs/201/jobs?')) return getJson(url);
    const query = new URL(url, 'https://example.invalid').searchParams;
    if (query.get('per_page') !== '30') throw new Error('GitHub API answered 502');
    const page = Number(query.get('page'));
    pages.push(page);
    const jobs = page === 1 ? Array.from({ length: 30 }, (_, i) => job(`shard ${i + 1}`)) : [job('last gate', 'failure')];
    return { total_count: 31, jobs };
  };
  assert.deepEqual(await untestedReasons(api), ['ci.yml: job last gate ended failure']);
  assert.deepEqual(pages, [1, 2]);
});

test('CI success requires a complete set of job results', async () => {
  const empty = await untestedReasons(fake({}, undefined, []));
  assert.deepEqual(empty, ['ci.yml: no jobs reported']);
  const api = fake({});
  const getJson = api.getJson;
  api.getJson = async (url) => {
    if (url.includes('/runs/201/jobs?')) {
      return { total_count: 2, jobs: url.endsWith('page=1') ? [job('build-and-test')] : [] };
    }
    return getJson(url);
  };
  assert.deepEqual(await untestedReasons(api), ['ci.yml: incomplete job results']);
});

test('a manual dispatch warns and a push blocks when CI failed for the commit', () => {
  const mock = `globalThis.fetch = async (url) => Response.json(
    url.includes('/jobs?')
      ? { total_count: 1, jobs: [{ name: 'build-and-test', conclusion: 'success' }] }
      : { workflow_runs: [{ id: 1, status: 'completed', conclusion: url.includes('/ci.yml/') ? 'failure' : 'success' }] }
  );`;
  for (const [event, status, message] of [
    ['workflow_dispatch', 0, /::warning title=Tests were not checked::This run was started by hand/],
    ['push', 1, /ci\.yml: the run ended failure/],
  ] as const) {
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`,
      'development/scripts/wait-for-tests.mjs'], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc' },
    });
    assert.equal(result.status, status, `${event}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, message, event);
  }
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

test('a skipped matrix shard that the plan selected blocks the deploy', async () => {
  const jobs = [job('plan'), job('Root tests (shard 1/32)', 'skipped')];
  const reasons = await untestedReasons(fake({}, jobs));
  assert.deepEqual(reasons, ['test-branch.yml: job Root tests (shard 1/32) ended skipped']);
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

test('Fly waits for completion events from all required test workflows without running a push waiter', () => {
  const fly = workflow('fly-deploy.yml');
  assert.deepEqual(fly.on.workflow_run, {
    workflows: ['Test a branch', 'Jini Published Typecheck', 'CI'],
    branches: ['main'],
    types: ['completed'],
  });
  assert.match(fly.jobs['wait-for-tests'].if, /github\.event_name == 'workflow_run' && github\.event\.workflow_run\.event == 'push'/);
  assert.match(fly.jobs['wait-for-tests'].if, /head_repository\.full_name == github\.repository/);
  assert.match(fly.jobs['wait-for-tests'].if, /conclusion == 'success' \|\| github\.event_name == 'workflow_dispatch'$/);
  assert.equal(fly.jobs['jini-published-typecheck'].if, "github.event_name == 'workflow_dispatch'");
  assert.doesNotMatch(fly.jobs['wait-for-tests'].steps.map((step: any) => step.run ?? '').join(' '), /wait-for-tests\.mjs/);
});

const SHA = 'a'.repeat(40);
const REPO = 'example/site';
const completedPush = {
  event: 'push', head_sha: SHA, head_branch: 'main', head_repository: { full_name: REPO },
  run_attempt: 1, status: 'completed', conclusion: 'success',
};

function completionApi({
  ci = {}, branch = {}, typecheck = {}, main = SHA, jobs = [job('plan')],
}: { ci?: Partial<Run>; branch?: Partial<Run>; typecheck?: Partial<Run>; main?: string; jobs?: ReturnType<typeof job>[] } = {}) {
  const runs = {
    'ci.yml': { ...completedPush, id: 1, updated_at: '2026-12-15T00:01:00Z', ...ci },
    'jini-published-typecheck.yml': { ...completedPush, id: 2, updated_at: '2026-12-15T00:02:00Z', ...typecheck },
    'test-branch.yml': { ...completedPush, id: 3, updated_at: '2026-12-15T00:03:00Z', ...branch },
  };
  const reads: string[] = [];
  const getJson = async (url: string) => {
    reads.push(url);
    if (url.endsWith('/git/ref/heads/main')) return { object: { sha: main } };
    if (url.includes('/jobs?')) return { jobs, total_count: jobs.length };
    assert.match(url, new RegExp(`head_sha=${SHA}&event=push&branch=main`));
    const file = /workflows\/([^/]+)\/runs/.exec(url)?.[1] as keyof typeof runs;
    return { workflow_runs: [runs[file]] };
  };
  return { runs, reads, getJson, repo: REPO };
}

test('an earlier completion makes one check during another test queue and the later completion can deploy', async () => {
  const pending = completionApi({ ci: { status: 'queued', conclusion: null } });
  assert.deepEqual(await completedMainTests({ ...pending, run: pending.runs['test-branch.yml'] }), { reasons: [] });
  assert.equal(pending.reads.length, 4, 'one ref and three run lookups, with no polling or job reads');

  const finished = completionApi();
  const last = finished.runs['ci.yml'];
  last.updated_at = '2026-12-15T03:00:00Z';
  assert.deepEqual(await completedMainTests({ ...finished, run: last }), { sha: SHA, reasons: [] });
  assert.deepEqual(await completedMainTests({ ...finished, run: finished.runs['test-branch.yml'] }), { reasons: [] });
  assert.deepEqual(await completedMainTests({ ...finished, run: { ...last, run_attempt: 0 } }), { reasons: [] });
});

test('a failed run, skipped required job, stale SHA or foreign completion cannot deploy to Fly', async () => {
  for (const options of [{ ci: { conclusion: 'failure' } }, { main: 'b'.repeat(40) }, { jobs: [job('coverage-integrity', 'skipped')] }]) {
    const api = completionApi(options);
    const result = await completedMainTests({ ...api, run: api.runs['test-branch.yml'] });
    assert.equal(result.sha, undefined);
    if (options.jobs) assert.match(result.reasons.join(), /ci\.yml: job coverage-integrity ended skipped/);
  }
  const api = completionApi();
  for (const change of [{ event: 'pull_request' }, { head_branch: 'feature' }, { head_repository: { full_name: 'other/site' } }]) {
    assert.deepEqual(await completedMainTests({ ...api, run: { ...api.runs['test-branch.yml'], ...change } }), { reasons: [] });
  }
  assert.deepEqual(api.reads, []);
});
