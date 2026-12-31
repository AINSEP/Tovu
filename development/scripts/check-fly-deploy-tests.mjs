// Legacy completion-event checker. The current deploy uses the event SHA directly.

import { appendFileSync, readFileSync } from "node:fs";
import { completedMainTests, githubGetJson } from "./wait-for-tests.mjs";

async function candidate({ env }) {
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    console.log("::warning title=Tests were not checked::This run was started by hand. Nothing confirmed that the tests passed for this commit.");
    return { sha: env.GITHUB_SHA, reasons: [] };
  }
  const { workflow_run: run } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  return completedMainTests({ repo: env.GITHUB_REPOSITORY, run, getJson: githubGetJson({ env }) });
}

const { sha, reasons } = await candidate({ env: process.env });
for (const reason of reasons) console.log(`::error title=Tests did not pass for this commit::${reason}`);
if (sha) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
process.exitCode = reasons.length ? 1 : 0;
