// Legacy main-push planner. The current branch test plan uses the selected base.

/**
 * The base a push to main compares with: the newest ancestor whose own push run of "Test a branch"
 * passed. Comparing with the previous push would let a docs commit pass over the failure before it.
 * Prints nothing when there is none or GitHub cannot be asked, which the plan reads as a full run.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { githubGetJson } from "./wait-for-tests.mjs";

/** True when `sha` is in HEAD's history. A commit this clone does not have is not. */
export function isAncestorOfHead({ sha, cwd }, _optional = {}) {
  return spawnSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { cwd, stdio: "ignore" }).status === 0;
}

/**
 * @param {{repo: string, sha: string, getJson: (url: string) => Promise<any>, isAncestor: (sha: string) => boolean}} required
 * @returns {Promise<string>} the commit, or "" when none has passed
 */
export async function lastTestedBase({ repo, sha, getJson, isAncestor }, _optional = {}) {
  const query = "event=push&branch=main&status=success&per_page=100";
  const { workflow_runs: runs } = await getJson(`repos/${repo}/actions/workflows/test-branch.yml/runs?${query}`);
  const passed = runs.filter((run) => run.conclusion === "success" && run.head_sha !== sha).sort((a, b) => b.id - a.id);
  return passed.find((run) => isAncestor(run.head_sha))?.head_sha ?? "";
}

// Stdout is the answer the workflow captures, so everything else goes to stderr.
async function main({ env }) {
  try {
    const base = await lastTestedBase({
      repo: env.GITHUB_REPOSITORY, sha: env.GITHUB_SHA, getJson: githubGetJson({ env }),
      isAncestor: (sha) => isAncestorOfHead({ sha, cwd: process.cwd() }),
    });
    console.error(base ? `Comparing with ${base}, the last commit that passed.` : "No passing ancestor: running every test.");
    console.log(base);
  } catch (error) {
    console.error(`::warning title=Running every test::Could not find the last commit that passed: ${error.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main({ env: process.env });
}
