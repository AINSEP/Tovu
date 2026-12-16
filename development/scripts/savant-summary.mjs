#!/usr/bin/env node
// Writes the Savant AI-flow sweep table to $GITHUB_STEP_SUMMARY (or stdout) from Playwright's JSON
// report, and exits 1 when any scenario did not pass (the workflow's final conclusion step).
// Usage: node development/scripts/savant-summary.mjs <results.json>
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const reportPath = process.argv[2] ?? "development/test-results/savant/results.json";
const out = (text) => (process.env.GITHUB_STEP_SUMMARY ? appendFileSync(process.env.GITHUB_STEP_SUMMARY, text) : process.stdout.write(text));
// Playwright error messages carry ANSI colour codes.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const cell = (text) => String(text ?? "").replace(ANSI, "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim().slice(0, 300);

if (!existsSync(reportPath)) {
  out(`## Savant AI-flow sweep\n\nNo Playwright JSON report at \`${reportPath}\`: the suite did not run (see the test step log).\n`);
  process.exit(1);
}
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const rows = [];
const walk = (suite) => {
  for (const child of suite.suites ?? []) walk(child);
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests ?? []) {
      const result = t.results?.at(-1) ?? {};
      const notes = [...(t.annotations ?? []), ...(result.annotations ?? [])];
      const checks = notes.filter((note) => note.type === "saved-state").map((note) => note.description);
      const incidents = notes.filter((note) => note.type === "incidents").map((note) => note.description).join(" ");
      const fixme = notes.find((note) => note.type === "fixme");
      const status = fixme ? "fixme" : t.status === "expected" ? "pass" : t.status === "skipped" ? "skipped" : "FAIL";
      const error = (result.errors ?? []).map((e) => e.message ?? "").join(" ").split("\n")[0];
      rows.push({ title: spec.title, status, failed: status === "FAIL" ? `${checks.at(-1) ?? "setup"}: ${error}` : fixme?.description ?? "", incidents: incidents || "none" });
    }
  }
};
for (const suite of report.suites ?? []) walk(suite);
const passed = rows.filter((row) => row.status === "pass").length;
out(`## Savant AI-flow sweep (${process.env.SAVANT_MODEL ?? "subq/subq-savant-1.4"})\n\n${passed}/${rows.length} passed. Data only: failures are findings, not fixes.\n\n`);
out("| Scenario | Result | Saved-state check that failed | Incident ids seen |\n|---|---|---|---|\n");
for (const row of rows) out(`| ${cell(row.title)} | ${row.status} | ${cell(row.failed)} | ${cell(row.incidents)} |\n`);
process.exit(rows.length > 0 && rows.every((row) => row.status === "pass" || row.status === "fixme" || row.status === "skipped") ? 0 : 1);
