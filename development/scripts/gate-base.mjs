/**
 * The commit a run's changes are compared with, resolved once per job.
 *
 * A pull request's `base.sha` can stay behind the target branch while the checked-out merge commit
 * already holds the newer target, so other people's merges were counted as this pull request's.
 * Outputs `sha` (pull request or push; empty when there is none) and `pr-sha` (pull request only).
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function git({ args, cwd }) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), error: result.error?.message ?? (result.stderr ?? "").trim() };
}

function pullRequestBase({ pullRequest, cwd }) {
  // Only GitHub's merge commit of this head has the target as first parent. Anywhere else HEAD^1 is
  // an earlier commit of the pull request, and comparing with it would skip what came before.
  const merged = git({ args: ["rev-parse", "--verify", "--quiet", "HEAD^2"], cwd }).out === pullRequest.head.sha;
  const args = merged ? ["rev-parse", "--verify", "HEAD^1"] : ["merge-base", `origin/${pullRequest.base.ref}`, "HEAD"];
  const base = git({ args, cwd });
  if (!base.ok) throw new Error(`git ${args.join(" ")} failed; is the checkout fetch-depth 0? ${base.error}`);
  return base.out;
}

/**
 * @param {{eventName: string, event: any, cwd: string}} required  `event` is GitHub's event payload
 * @returns {{sha: string, prSha: string}}
 */
export function gateBase({ eventName, event, cwd }, _optional = {}) {
  if (eventName === "pull_request") {
    const sha = pullRequestBase({ pullRequest: event.pull_request, cwd });
    return { sha, prSha: sha };
  }
  const before = event.before ?? "";
  return { sha: /^0+$/.test(before) ? "" : before, prSha: "" };
}

function main({ env }) {
  const { sha, prSha } = gateBase({
    eventName: env.GITHUB_EVENT_NAME, event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")), cwd: process.cwd(),
  });
  console.log(sha ? `Comparing with ${sha}.` : "No base commit for this event: each check uses its own default.");
  appendFileSync(env.GITHUB_OUTPUT, `sha=${sha}\npr-sha=${prSha}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main({ env: process.env });
