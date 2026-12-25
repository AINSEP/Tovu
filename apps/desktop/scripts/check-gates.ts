#!/usr/bin/env node
/**
 * @file The desktop quality-gate runner. Reads `quality-gates.json`, runs every ENABLED gate, and
 * prints every gate — enabled, failing, or disabled — on every run.
 *
 * The policy it enforces lives in `@jini-ai/devops/checks/quality-gates` (and is tested there, under the normal
 * `npm test` glob); this file is the part that touches the process table and the filesystem. The
 * split exists so the rules can be tested without spawning anything.
 *
 * ## Exit-code discipline is the whole point of this file
 *
 * The 2026-09-12 survey that produced this harness found THREE separate exit-code hazards in the
 * existing one, and every user-visible failure it explains was the same shape — a check that ran,
 * found the problem, and reported success:
 *
 *  - `stage-payload.ts`'s staleness check wrote a WARNING to stderr and let the script exit 0, so a
 *    packaged app shipped a twelve-day-stale admin bundle and the package step said SUCCESS;
 *  - ESLint exits 2 with EMPTY stdout when a config crashes, and a caller testing `rc !== 1` reads
 *    that as a pass;
 *  - reading an exit code through a shell pipe yields the PIPE's status, which is how
 *    `npm run admin:build` was reported as "exits 0 while blocked" when it exits 1 correctly.
 *
 * Read status directly from spawnSync, while capturing and redacting child output before display.
 * Buffer exhaustion, a signal or a spawn error is always a failure. The exit-code tests exercise
 * this runner against deliberately failing gates.
 *
 * Usage: node scripts/check-gates.ts [--pre-push]
 *   --pre-push  The pre-push hook's form. Gates whose manifest entry says `"localPrePush": false`
 *               (tests, coverage) are NOT run — CI runs them — and each is printed as SKIPPED so
 *               it stays visible. Without the flag, which is how CI calls this, every enabled gate
 *               runs. The rule lives in `src/gate-pre-push.ts`; the manifest stays the one list.
 * Exit codes: 0 = every enabled gate passed and the manifest is sound.
 *             1 = a gate failed, or the manifest is unsound (undocumented/stale disablement, or a
 *                 gate script on disk that nothing runs).
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { redactLocalText } from "@jini-ai/observability/local-text";
import { sanitizeUntrustedText } from "@jini-ai/core/text";
import { gateOutputExcerpt } from "../src/gate-output.ts";
import { isSkippedInPrePush, localPrePushProblems } from "../src/gate-pre-push.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateManifest, detectGateDrift, formatSummary, isFailure, asGateEntryArray } from "@jini-ai/devops/checks/quality-gates";
import type { GateEntry, GateExitCode, GateManifest } from "@jini-ai/devops/checks/quality-gates";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** This runner is not itself a gate, so it must not be counted as one — without this it would
 *  report ITSELF as an unregistered gate script on every run. */
const RUNNER_BASENAME = "check-gates.ts";

/** Gate scripts are `apps/desktop/scripts/check-*.ts` by convention — that convention is what makes property 3
 *  (a script on disk that nothing runs is a hard failure) checkable at all.
 *  @complexity O(n) in files in `scripts/`. */
function gateScriptsOnDisk({ scriptsDir }: { scriptsDir: string }, _options = {}): string[] {
  try {
    return readdirSync(scriptsDir).filter(
      (name) => name.startsWith("check-") && name.endsWith(".ts") && name !== RUNNER_BASENAME
    );
  } catch {
    return [];
  }
}

/** Today as `YYYY-MM-DD`, in local time — the date a human would write in the manifest.
 *  @complexity O(1). */
function todayIso(): string {
  const now = new Date();
  const pad = ({ n }: { n: number }, _options = {}) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad({ n: now.getMonth() + 1 })}-${pad({ n: now.getDate() })}`;
}

/**
 * Run one gate, render bounded redacted output and return its own exit status.
 * `shell: true` accepts the manifest's command line without reading status through a shell pipe.
 *
 * @returns the numeric exit code, or `null` when the process never produced one.
 * @complexity O(1) plus the gate's own cost.
 */
function runGate(gate: GateEntry & { id: string; run: string }): GateExitCode {
  process.stdout.write(`\n${"=".repeat(66)}\n>>> GATE: ${gate.id}\n${"=".repeat(66)}\n`);
  const result = spawnSync(gate.run, { cwd: DESKTOP_ROOT, shell: true, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 1_000_000 });
  if (result.stdout) process.stdout.write(sanitizeUntrustedText({ text: redactLocalText({ text: gateOutputExcerpt({ text: result.stdout, failed: result.status !== 0 }) }) }, { maxLength: 12_000 }) + "\n");
  if (result.stderr) process.stderr.write(sanitizeUntrustedText({ text: redactLocalText({ text: gateOutputExcerpt({ text: result.stderr, failed: result.status !== 0 }) }) }, { maxLength: 12_000 }) + "\n");
  if (result.error) {
    process.stderr.write(`check-gates: gate "${gate.id}" could not be spawned: ${sanitizeUntrustedText({ text: redactLocalText({ text: result.error.message }) }, { maxLength: 2_000 })}\n`);
    return null;
  }
  if (result.signal) {
    process.stderr.write(`check-gates: gate "${gate.id}" was killed by ${result.signal} — treating as FAILURE.\n`);
    return null;
  }
  return result.status;
}

/** Prints the manifest problems and returns whether any were found. Kept separate so `main` stays
 *  well under the complexity ceiling this harness itself enforces.
 *  @complexity O(n). */
function reportProblems({ heading, problems }: { heading: string; problems: readonly string[] }, _options = {}): boolean {
  if (problems.length === 0) return false;
  process.stderr.write(`\ncheck-gates: ${heading}\n`);
  for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
  return true;
}

/**
 * The manifest to run. `--manifest <path>` exists so `check-gates-exit-code.test.ts` can point this
 * runner at deliberately-broken manifests and assert the exit code that comes back — the one claim
 * about this file that must be demonstrated rather than reasoned about.
 *
 * @complexity O(n) in argv.
 */
function flagValue({ argv, flag, fallback }: { argv: readonly string[]; flag: string; fallback: string }, _options = {}): string {
  const at = argv.indexOf(flag);
  if (at === -1 || !argv[at + 1]) return fallback;
  return path.resolve(argv[at + 1]!); // !: non-empty already checked on the line above
}

/** True when a gate is one this run should execute. A gate missing `id` or `run` is already
 *  reported by `validateManifest`; skipping it here avoids a second, noisier complaint. A type
 *  predicate, not just `boolean`, so every caller's `if (isRunnable(gate))` narrows `gate.id` and
 *  `gate.run` to `string` instead of needing a separate assertion at each call site.
 *  @complexity O(1). */
function isRunnable(gate: GateEntry): gate is GateEntry & { id: string; run: string } {
  return gate.enabled !== false && Boolean(gate.id) && Boolean(gate.run);
}

/** Reports every way the manifest fails to describe this harness honestly. Returns whether any did.
 *  @complexity O(n) in gates. */
function reportManifestProblems({ manifest, gates, scriptsDir }: { manifest: GateManifest; gates: readonly GateEntry[]; scriptsDir: string }, _options = {}): boolean {
  const driftProblems = detectGateDrift({ gates, scriptNames: gateScriptsOnDisk({ scriptsDir }) }).map(
    (name) =>
      `scripts/${name} exists but no gate in quality-gates.json runs it. A gate nobody invokes is ` +
      `how this repo ended up with 11 dead check scripts — register it or delete it.`
  );
  const unsound = reportProblems({
    heading: "quality-gates.json is not a sound description of this harness:",
    problems: [...validateManifest({ manifest, today: todayIso() }), ...localPrePushProblems({ gates })],
  });
  return reportProblems({ heading: "gate scripts on disk that nothing runs:", problems: driftProblems }) || unsound;
}

/** The gates a `--pre-push` run leaves to CI; empty on every other run.
 *  @complexity O(n) in gates. */
function gatesSkippedLocally({ gates, prePush }: { gates: readonly GateEntry[]; prePush: boolean }, _options = {}): Set<GateEntry> {
  return new Set(prePush ? gates.filter((gate) => isSkippedInPrePush({ gate })) : []);
}

/** The summary block. Skipped gates are listed under it, not folded into `formatSummary`'s counts,
 *  because that function reads "enabled but no outcome" as a FAILURE.
 *  @complexity O(n) in gates. */
function renderSummary({ gates, skipped, outcomes }: { gates: readonly GateEntry[]; skipped: ReadonlySet<GateEntry>; outcomes: ReadonlyMap<string | undefined, GateExitCode> }, _options = {}): string {
  const summary = formatSummary({ gates: gates.filter((gate) => !skipped.has(gate)), outcomes });
  const lines = [...skipped].map((gate) => `  SKIPPED  ${gate.id}  — skipped locally — runs in CI`);
  return [summary, ...lines].join("\n");
}

function main(): void {
  const argv = process.argv.slice(2);
  const manifestPath = flagValue({ argv, flag: "--manifest", fallback: path.join(DESKTOP_ROOT, "quality-gates.json") });
  const scriptsDir = flagValue({ argv, flag: "--scripts-dir", fallback: path.join(DESKTOP_ROOT, "scripts") });
  const manifest: GateManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  // `asGateEntryArray` throws a clear, index-naming error for a malformed entry (e.g. `null`) rather
  // than letting it pass a blind cast and crash later inside `gateProblems`/`detectGateDrift`; a
  // non-array `gates` is left to `validateManifest`'s own "no gates array" problem, below.
  const gates = asGateEntryArray({ value: manifest.gates });

  const unsound = reportManifestProblems({ manifest, gates, scriptsDir });
  const skipped = gatesSkippedLocally({ gates, prePush: argv.includes("--pre-push") });

  // Every enabled gate runs even after an earlier one fails: a run that halts at the first failure
  // reports exactly one problem when several exist, which is the behaviour `ci-local.sh` was
  // written to avoid for the same reason.
  const outcomes = new Map<string | undefined, GateExitCode>();
  for (const gate of gates) {
    if (isRunnable(gate) && !skipped.has(gate)) outcomes.set(gate.id, runGate(gate));
  }

  process.stdout.write(`${renderSummary({ gates, skipped, outcomes })}\n`);

  const anyGateFailed = [...outcomes.values()].some((exitCode) => isFailure({ exitCode }));
  const missingOutcome = gates.some((gate) => isRunnable(gate) && !skipped.has(gate) && !outcomes.has(gate.id));
  if (anyGateFailed || missingOutcome || unsound) {
    process.stderr.write("\ncheck-gates: FAILED\n");
    process.exit(1);
  }
  process.stdout.write("\ncheck-gates: OK\n");
}

try { main(); }
catch (error) {
  // `as Error`: everything `main` can throw is an Error (a read/parse failure of the manifest, or
  // `asGateEntryArray`'s refusal), so the old `String(error)` fallback for a non-Error was unreachable.
  process.stderr.write(sanitizeUntrustedText({ text: redactLocalText({ text: (error as Error).message }) }, { maxLength: 2_000 }) + "\n");
  process.exitCode = 1;
}
