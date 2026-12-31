import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { buildPlan } from '../affected-tests.js';
import { isAncestorOfHead, lastTestedBase } from '../last-tested-base.mjs';
import { completedMainTests, PLANNED_SKIPS, untestedReasons } from '../wait-for-tests.mjs';

const workflow = (name: string) => load(readFileSync('.github/workflows/' + name + '.yml', 'utf8')) as any;

test('branch tests run on demand and retain both release tag triggers', () => {
  const { on, jobs, permissions } = workflow('test-branch');
  assert.deepEqual(Object.keys(on).sort(), ['push', 'workflow_call', 'workflow_dispatch']);
  assert.deepEqual(on.push, { tags: ['v*', 'desktop-v*'] });
  assert.deepEqual(on.workflow_dispatch.inputs, on.workflow_call.inputs);
  assert.equal(on.workflow_dispatch.inputs.base.default, '');
  assert.deepEqual(permissions, { contents: 'read' });
  assert.equal(jobs.plan.permissions?.actions, undefined);
  const plan = jobs.plan.steps.find((step: any) => step.id === 'tests');
  assert.equal(plan.env.BASE_REF, '${{ inputs.base || steps.gate-base.outputs.sha }}');
  assert.match(plan.run, /\$GITHUB_REF" == refs\/tags\/\*/);
  assert.match(plan.run, /export BASE_REF=''/);
  assert.match(plan.run, /npm run test:affected:plan -- --github/);
  assert.equal(jobs['route-coverage'].with['diff-base'], "${{ inputs.base || '' }}");
  assert.equal(jobs['jini-published-typecheck'].uses, './.github/workflows/jini-published-typecheck.yml');
  assert.equal(jobs['jini-published-typecheck'].if, 'github.event.pull_request.draft != true');
  for (const name of ['desktop-tests', 'redirects-tool-invoke-journey']) {
    assert.match(jobs[name].if, /github\.event_name == 'workflow_dispatch' && github\.ref_type != 'tag'/);
    assert.match(jobs[name].if, /github\.event\.pull_request\.draft != true/);
  }
});

test('route coverage can be dispatched with its own build or reuse the branch SDK', () => {
  const route = workflow('route-coverage');
  assert.deepEqual(Object.keys(route.on).sort(), ['workflow_call', 'workflow_dispatch']);
  assert.equal(route.on.workflow_dispatch.inputs['diff-base'].default, '');
  assert.equal(route.on.workflow_call.inputs['sdk-artifact'].default, '');
  const branch = workflow('test-branch');
  const share = branch.jobs.plan.steps.find((step: any) => step.name === 'Share the SDK build');
  assert.equal(branch.jobs['route-coverage'].with['sdk-artifact'], share.with.name);
  const steps = route.jobs.suite.steps;
  const restore = steps.find((step: any) => step.id === 'sdk');
  assert.equal(restore.with.name, '${{ inputs.sdk-artifact }}');
  assert.match(restore.if, /inputs\.sdk-artifact != ''/);
  const build = steps.find((step: any) => step.id === 'sdk-build');
  assert.equal(build.run, 'npm run build --workspace=packages/sdk');
  assert.match(build.if, /inputs\.sdk-artifact == ''/);
  const suite = steps.find((step: any) => step.name?.startsWith('Route tests + coverage'));
  assert.match(suite.if, /steps\.sdk\.outcome == 'success' \|\| steps\.sdk-build\.outcome == 'success'/);
});

test('Fly deploys the event commit on main pushes or a SHA-verified dispatch', () => {
  const fly = workflow('fly-deploy');
  assert.deepEqual(Object.keys(fly.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(fly.on.push, { branches: ['main'] });
  assert.equal(fly.on.workflow_dispatch.inputs.expected_sha.required, true);
  assert.equal(fly.on.workflow_dispatch.inputs.expected_sha.type, 'string');
  assert.deepEqual(fly.concurrency, { group: 'fly-deploy-tovu-ai-cms', 'cancel-in-progress': false });
  assert.deepEqual(Object.keys(fly.jobs), ['deploy']);
  const { deploy } = fly.jobs;
  assert.equal(deploy.needs, undefined);
  assert.equal(deploy.concurrency, undefined);
  assert.equal(deploy.env.BUILD_SHA, '${{ github.sha }}');
  const verify = deploy.steps.findIndex((step: any) => step.name === 'Verify manual dispatch SHA');
  const checkout = deploy.steps.findIndex((step: any) => step.uses?.startsWith('actions/checkout@'));
  assert.ok(verify >= 0 && checkout > verify);
  assert.equal(deploy.steps[verify].env.EXPECTED_SHA, '${{ inputs.expected_sha }}');
  assert.equal(deploy.steps[verify].env.RESOLVED_SHA, '${{ github.sha }}');
  assert.match(deploy.steps[verify].run, /"\$EXPECTED_SHA" != "\$RESOLVED_SHA"/);
  assert.equal(deploy.steps[checkout].with.ref, '${{ github.sha }}');
  const before = deploy.steps.findIndex((step: any) => step.name === 'Snapshot HTML before deploy');
  const freshness = deploy.steps.findIndex((step: any) => step.id === 'freshness');
  const ship = deploy.steps.findIndex((step: any) => step.id === 'deploy');
  assert.ok(before > checkout && freshness > before && ship > freshness);
  assert.equal(deploy.steps[ship].if, "${{ success() && (github.event_name == 'workflow_dispatch' || steps.freshness.outputs.current == 'true') }}");
});

test('image publishing starts from its original events without a test waiter', () => {
  const image = workflow('publish-image');
  assert.deepEqual(image.on, { push: { branches: ['main'] }, workflow_dispatch: {} });
  assert.deepEqual(Object.keys(image.jobs), ['publish']);
  assert.equal(image.jobs.publish.needs, undefined);
  const step = image.jobs.publish.steps.find((step: any) => step.uses?.startsWith('docker/build-push-action@'));
  assert.equal(step.with.push, true);
  assert.match(step.with['build-args'], /TOVU_BUILD_SHA=\$\{\{ github\.sha \}\}/);
});

// Keep the legacy helpers covered for historical workflow runs.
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

test('the legacy waiter accepts passed runs after polling', async () => {
  const running = { id: 1, status: 'in_progress', conclusion: null };
  assert.deepEqual(await untestedReasons(fake({ 'test-branch.yml': [[], [running], [passed]] })), []);
});

test('the legacy waiter rejects a failed, cancelled, skipped or missing run', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const reasons = await untestedReasons(fake({ 'test-branch.yml': [[{ ...passed, conclusion }]] }));
    assert.match(reasons.join(), new RegExp(`test-branch\\.yml.*${conclusion}`), conclusion);
  }
  assert.match((await untestedReasons(fake({ 'test-branch.yml': [[]] }))).join(), /no run/);
  assert.match((await untestedReasons(fake({ 'jini-published-typecheck.yml': [[]] }))).join(), /jini-published-typecheck\.yml.*no run/);
});

test('the legacy waiter requires a passing CI run', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const reasons = await untestedReasons(fake({ 'ci.yml': [[{ ...passed, conclusion }]] }));
    assert.deepEqual(reasons, [`ci.yml: the run ended ${conclusion}`]);
  }
  assert.deepEqual(await untestedReasons(fake({ 'ci.yml': [[]] })), ['ci.yml: no run for this commit']);
});

test('the legacy waiter rejects skipped CI jobs on a main push', async () => {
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

test('the legacy CLI warns on dispatch and exits with failure on a red push', () => {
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

test('the legacy completion checker selects the last successful run', async () => {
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

test('the legacy completion checker rejects failures, skipped jobs, stale SHAs and foreign completions', async () => {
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
