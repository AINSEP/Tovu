/**
 * Holds a deploy or image publish until the tests for its exact commit have passed. It reads the
 * push runs that commit already has, so nothing is tested twice. No dependencies (runner's Node).
 */
import { pathToFileURL } from "node:url";

const WORKFLOWS = ["test-branch.yml", "jini-published-typecheck.yml"];
// Skipped inside this run on main because it runs as its own workflow, which is waited for above.
const SKIPPED_BY_DESIGN = { "test-branch.yml": ["jini-published-typecheck"] };
// Jobs of test-branch.yml its plan may leave out when a change gives them nothing to test.
export const PLANNED_SKIPS = [
  "route-coverage", "build-server", "Root tests", "Admin tests", "Desktop tests",
  "Redirect edit parity, assistant voice and media filename (browser)",
];
const MINUTE = 60_000;
const APPEARS_WITHIN = 10 * MINUTE;
const FINISHES_WITHIN = 120 * MINUTE;

/** Only a plan that ran and passed may leave a job out. */
function skipAllowed({ file, job, jobs }) {
  if (SKIPPED_BY_DESIGN[file]?.includes(job.name)) return true;
  if (file !== "test-branch.yml" || !jobs.some((other) => other.name === "plan" && other.conclusion === "success")) return false;
  // A skipped matrix job keeps its unexpanded name, such as "Root tests (shard ${{ matrix.shard }})".
  return PLANNED_SKIPS.includes(job.name.split(" (shard ")[0]);
}

/** Jobs of a run that did not pass. A run can say success while jobs in it were skipped. */
async function unpassedJobs({ repo, getJson, runId, file }) {
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const body = await getJson(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`);
    jobs.push(...body.jobs);
    if (!body.jobs.length || jobs.length >= body.total_count) break;
  }
  return jobs
    .filter((job) => job.conclusion !== "success" && !(job.conclusion === "skipped" && skipAllowed({ file, job, jobs })))
    .map((job) => `${file}: job ${job.name} ended ${job.conclusion}`);
}

/** One look at a workflow's newest run: its verdict, or why there is none yet. */
async function lookAt({ repo, sha, getJson, file }) {
  const query = `head_sha=${sha}&event=push&branch=main&per_page=20`;
  const { workflow_runs: runs } = await getJson(`repos/${repo}/actions/workflows/${file}/runs?${query}`);
  const run = [...runs].sort((a, b) => b.id - a.id)[0];
  if (!run) return { waiting: `${file}: no run for this commit`, missing: true };
  if (run.status !== "completed") return { waiting: `${file}: still ${run.status}` };
  if (run.conclusion !== "success") return { reasons: [`${file}: the run ended ${run.conclusion}`] };
  return { reasons: await unpassedJobs({ repo, getJson, runId: run.id, file }) };
}

/** Polls one workflow until it has a verdict. API errors are retried until the deadline. */
async function verdict({ repo, sha, getJson, sleep, now, file }) {
  const start = now();
  for (;;) {
    let seen;
    try {
      seen = await lookAt({ repo, sha, getJson, file });
    } catch (error) {
      seen = { waiting: `${file}: ${error.message}` };
    }
    if (seen.reasons) return seen.reasons;
    if (now() - start >= (seen.missing ? APPEARS_WITHIN : FINISHES_WITHIN)) return [seen.waiting];
    console.log(seen.waiting);
    await sleep(MINUTE);
  }
}

/**
 * Why this commit does not count as tested; empty when it does.
 * @param {{repo: string, sha: string, getJson: (url: string) => Promise<any>, sleep: (ms: number) => Promise<unknown>, now: () => number}} required
 * @returns {Promise<string[]>}
 */
export async function untestedReasons(required, _optional = {}) {
  const reasons = [];
  for (const file of WORKFLOWS) reasons.push(...(await verdict({ ...required, file })));
  return reasons;
}

/** Reads the GitHub REST API with the job's token. */
export function githubGetJson({ env }, _optional = {}) {
  return async (url) => {
    const response = await fetch(`${env.GITHUB_API_URL}/${url}`, {
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(MINUTE),
    });
    if (!response.ok) throw new Error(`GitHub API answered ${response.status}`);
    return response.json();
  };
}

async function main({ env }) {
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    console.log("::warning title=Tests were not checked::This run was started by hand. Nothing confirmed that the tests passed for this commit.");
    return 0;
  }
  const getJson = githubGetJson({ env });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const reasons = await untestedReasons({ repo: env.GITHUB_REPOSITORY, sha: env.GITHUB_SHA, getJson, sleep, now: Date.now });
  for (const reason of reasons) console.log(`::error title=Tests did not pass for this commit::${reason}`);
  return reasons.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ env: process.env });
}
