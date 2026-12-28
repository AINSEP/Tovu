#!/usr/bin/env node
// Writes the Savant AI-flow sweep table to $GITHUB_STEP_SUMMARY (or stdout) from Playwright's JSON
// report, and exits 1 when any scenario did not pass (the workflow's final conclusion step).
// Usage: node development/scripts/savant-summary.mjs <results.json>
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { summarizeEvalReport } from "@jini-ai/agent-runtime/eval";

const reportPath = process.argv[2] ?? "development/test-results/savant/results.json";
const out = (text) => (process.env.GITHUB_STEP_SUMMARY ? appendFileSync(process.env.GITHUB_STEP_SUMMARY, text) : process.stdout.write(text));

if (!existsSync(reportPath)) {
  out(`## Savant AI-flow sweep\n\nNo Playwright JSON report at \`${reportPath}\`: the suite did not run (see the test step log).\n`);
  process.exit(1);
}
const { markdown, ok } = summarizeEvalReport({
  report: JSON.parse(readFileSync(reportPath, "utf8")),
  title: "Savant AI-flow sweep",
  model: process.env.SAVANT_MODEL ?? "subq/subq-savant-1.4",
});
out(markdown.replace("passed.\n", "passed. Data only: failures are findings, not fixes.\n"));
process.exit(ok ? 0 : 1);
