/**
 * @file END-TO-END exit-code tests for `scripts/check-gates.ts`. This file exists because reading
 * the runner and concluding "it propagates" is exactly the standard that failed in this repo, in
 * both directions:
 *
 *  - `stage-payload.ts` shipped a twelve-day-stale admin bundle because nobody ever watched its
 *    staleness check FAIL — it wrote a warning to stderr and the script exited 0;
 *  - `npm run admin:build` was reported as "prints Build blocked and exits 0" and carried
 *    downstream as a root cause, when it exits 1 correctly and the reporter had read the status
 *    through a shell pipe (`$?` is the PIPE's status; `PIPESTATUS[0]` was 1 all along).
 *
 * So every assertion here SPAWNS the real runner against a real manifest and reads `status` off the
 * child directly. No pipes anywhere in this file — a piped assertion would be testing the pipe.
 *
 * The manifests are written to `os.tmpdir()`, never into the repo, so a failed run cannot leave a
 * broken `quality-gates.json` behind.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-gates.ts");

/** One `runWith` call's outcome, read directly off the child process — never through a pipe. */
interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Writes a throwaway manifest and runs the real runner against it. Output is captured for
 * assertions, but `status` is read off the returned object — never through a shell pipe.
 *
 * `scriptNames` plants fake gate scripts in a temp `scripts/` directory the runner is pointed at,
 * so the property-3 drift check is exercised against a known set rather than against whatever
 * `apps/desktop/scripts/` happens to contain today — which would make this test's result depend on
 * unrelated commits.
 *
 * `manifest` is deliberately untyped beyond `unknown`: each test below writes a different
 * quality-gates.json shape (some deliberately unsound), so the type this function could honestly
 * declare is quality-gates.json's own on-disk shape, which is `unknown` until validated.
 */
function runWith(manifest: unknown, scriptNames: readonly string[] = []): RunResult {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-gates-"));
  const manifestPath = path.join(dir, "quality-gates.json");
  const scriptsDir = path.join(dir, "scripts");
  mkdirSync(scriptsDir);
  for (const name of scriptNames) writeFileSync(path.join(scriptsDir, name), "// planted\n");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  try {
    const result = spawnSync(
      process.execPath,
      [RUNNER, "--manifest", manifestPath, "--scripts-dir", scriptsDir],
      { encoding: "utf8" }
    );
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const today = (): string => {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
};

test("a manifest whose gates all pass exits 0", () => {
  const { status, stdout } = runWith({ gates: [{ id: "ok", run: "node -e \"process.exit(0)\"" }] });
  assert.equal(status, 0);
  assert.match(stdout, /check-gates: OK/);
});

test("ONE deliberately failing gate makes a non-zero code reach the caller", () => {
  const { status, stdout, stderr } = runWith({ gates: [{ id: "boom", run: "node -e \"process.exit(1)\"" }] });
  assert.equal(status, 1, "the failure must arrive as a non-zero exit code, not only as text");
  assert.match(stdout, /FAIL {4}\s+boom/);
  assert.match(stderr, /check-gates: FAILED/);
});

test("a gate failing with exit 2 also fails — ESLint's crash code must not read as a pass", () => {
  // The real hazard: `eslint` exits 2 with EMPTY stdout when a config cannot resolve a plugin, and
  // a caller testing `rc !== 1` treats that as success.
  const { status } = runWith({ gates: [{ id: "crash", run: "node -e \"process.exit(2)\"" }] });
  assert.equal(status, 1);
});

test("a gate whose command does not exist at all fails, rather than being skipped", () => {
  const { status, stdout } = runWith({ gates: [{ id: "ghost", run: "definitely-not-a-real-command-xyz" }] });
  assert.equal(status, 1);
  assert.match(stdout, /FAIL/);
});

test("EVERY gate runs even after an earlier one fails, so one run reports every problem", () => {
  const { status, stdout } = runWith({
    gates: [
      { id: "first", run: "node -e \"process.exit(1)\"" },
      { id: "second", run: "node -e \"process.exit(1)\"" },
      { id: "third", run: "node -e \"process.exit(0)\"" },
    ],
  });
  assert.equal(status, 1);
  assert.match(stdout, /3 gates: 1 pass, 2 fail, 0 DISABLED/, "a halt-on-first-failure run would report only one");
});

test("a passing gate alongside a failing one still yields a non-zero code", () => {
  const { status } = runWith({
    gates: [
      { id: "good", run: "node -e \"process.exit(0)\"" },
      { id: "bad", run: "node -e \"process.exit(1)\"" },
    ],
  });
  assert.equal(status, 1, "a green gate must never mask a red one");
});

// --- the manifest itself being unsound is ALSO a non-zero exit --------------------------------

test("a disabled gate with no reason fails the run even though every enabled gate passed", () => {
  const { status, stderr } = runWith({
    gates: [
      { id: "ok", run: "node -e \"process.exit(0)\"" },
      { id: "silent", run: "x", enabled: false, disabledOn: today() },
    ],
  });
  assert.equal(status, 1, "an undocumented disablement must be as fatal as a failing gate");
  assert.match(stderr, /disabledReason/);
});

test("a properly documented disabled gate does NOT fail the run — turning a gate off is allowed", () => {
  const { status, stdout } = runWith({
    gates: [
      { id: "ok", run: "node -e \"process.exit(0)\"" },
      { id: "parked", run: "x", enabled: false, disabledReason: "baseline pending", disabledOn: today() },
    ],
  });
  assert.equal(status, 0);
  assert.match(stdout, /DISABLED {2}parked/, "and it is still printed, every run");
  assert.match(stdout, /baseline pending/);
});

test("a stale disablement fails the run until the date is re-confirmed", () => {
  const { status, stderr } = runWith({
    gates: [{ id: "parked", run: "x", enabled: false, disabledReason: "r", disabledOn: "2020-01-01" }],
    maxDisabledDays: 30,
  });
  assert.equal(status, 1);
  assert.match(stderr, /re-confirm/);
});

test("an empty manifest fails rather than passing by measuring nothing", () => {
  const { status, stderr } = runWith({ gates: [] });
  assert.equal(status, 1);
  assert.match(stderr, /zero gates/);
});

test("a malformed gate entry (null, valid JSON) fails clearly instead of an obscure crash", () => {
  const { status, stderr } = runWith({ gates: [null] });
  assert.equal(status, 1, "a malformed entry must never pass silently");
  assert.match(stderr, /gates\[0\] must be an object/, "the runner must name the bad entry, not just crash");
});

test("a gate script on disk that the manifest does not run fails the run", () => {
  const { status, stderr } = runWith({ gates: [{ id: "ok", run: "node -e \"process.exit(0)\"" }] }, [
    "check-orphaned.ts",
  ]);
  assert.equal(status, 1, "an unwired gate script must be as fatal as a failing gate");
  assert.match(stderr, /gate scripts on disk that nothing runs/);
  assert.match(stderr, /check-orphaned\.ts/);
  assert.match(stderr, /11 dead check scripts/, "the message must say why this rule exists");
});

test("a gate script the manifest DOES run is not reported as drift", () => {
  const { status, stderr } = runWith(
    { gates: [{ id: "cov", run: "node scripts/check-coverage.ts", enabled: false, disabledReason: "fixture tests registration only", disabledOn: today() }, { id: "ok", run: "node -e \"process.exit(0)\"" }] },
    ["check-coverage.ts"]
  );
  assert.equal(status, 0);
  assert.doesNotMatch(stderr, /nothing runs|check-coverage\.ts/);
});

test("the runner does not report ITSELF as an unregistered gate script", () => {
  // `check-gates.ts` matches the `check-*.mjs` convention but is the runner, not a gate. Without
  // the explicit exclusion it would fail every single run, including this one.
  const { status, stderr } = runWith({ gates: [{ id: "ok", run: "node -e \"process.exit(0)\"" }] }, [
    "check-gates.ts",
  ]);
  assert.equal(status, 0);
  assert.doesNotMatch(stderr, /nothing runs/);
});


test("gate output is bounded and redacted while a failing child still fails the runner", () => {
  const secret = ["ghp", "_", "x".repeat(36)].join("");
  const homePath = path.join(os.homedir(), "private/gate.ts");
  // Build the secret in the child, so the manifest and shell command never contain it.
  const code = `const line = 'gate diagnostic ' + ['ghp','_', 'x'.repeat(36)].join('') + ' ' + require('node:path').join(require('node:os').homedir(), 'private/gate.ts'); console.log(line + ' detail'.repeat(1000)); console.error(line); process.exitCode = 7;`;
  const encoded = Buffer.from(code).toString("base64");
  const result = runWith({ gates: [{ id: "redacted", run: `node -e "eval(Buffer.from('${encoded}','base64').toString())"` }] });
  assert.equal(result.status, 1);
  // A failing gate prints its output's tail (src/gate-output.ts): the short stderr line survives whole,
  // the 7,000-character stdout line keeps only its end, and both stay bounded.
  assert.match(result.stderr, /gate diagnostic/);
  assert.match(result.stdout, /earlier characters dropped\]\n.* detail$/m);
  assert.match(result.stdout, /FAIL.*redacted/);
  for (const output of [result.stdout, result.stderr]) {
    assert.ok(!output.includes(secret));
    assert.ok(!output.includes(homePath));
    assert.ok(output.length < 6_500);
  }
});

test("a gate whose output overflows the capture buffer fails as unspawnable instead of passing on a truncated read", () => {
  const result = runWith({ gates: [{ id: "flood", run: `node -e "process.stdout.write('x'.repeat(2000000))"` }] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gate "flood" could not be spawned: .*ENOBUFS/);
  assert.match(result.stderr, /check-gates: FAILED/);
});

test("a gate killed by a signal fails the run and names the signal", { skip: process.platform === "win32" }, () => {
  const result = runWith({ gates: [{ id: "killed", run: "kill -9 $$" }] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gate "killed" was killed by SIGKILL — treating as FAILURE/);
});

test("an unreadable scripts directory means no planted scripts, not a crash", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-gates-noscripts-"));
  const manifestPath = path.join(dir, "quality-gates.json");
  writeFileSync(manifestPath, JSON.stringify({ gates: [{ id: "ok", run: "node -e \"process.exit(0)\"" }] }));
  try {
    const result = spawnSync(process.execPath, [RUNNER, "--manifest", manifestPath, "--scripts-dir", path.join(dir, "missing")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /check-gates: OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a trailing --scripts-dir with no value falls back to the real scripts/ directory", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-gates-fallback-"));
  const manifestPath = path.join(dir, "quality-gates.json");
  writeFileSync(manifestPath, JSON.stringify({ gates: [{ id: "ok", run: "node -e \"process.exit(0)\"" }] }));
  try {
    const result = spawnSync(process.execPath, [RUNNER, "--manifest", manifestPath, "--scripts-dir"], { encoding: "utf8" });
    // The real directory holds check-*.ts scripts this one-gate manifest does not run.
    assert.equal(result.status, 1);
    assert.match(result.stderr, /scripts\/check-complexity\.ts exists but no gate in quality-gates\.json runs it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


// --- `--pre-push`: the manifest's `localPrePush: false` gates run in CI only --------------------

/** Like {@link runWith}, but passes extra flags to the runner and gives gates a marker dir to write
 *  into, so "did this gate actually run" is a file on disk rather than something inferred from text. */
function runWithFlags(manifest: unknown, flags: readonly string[]): RunResult {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-gates-prepush-"));
  const manifestPath = path.join(dir, "quality-gates.json");
  const scriptsDir = path.join(dir, "scripts");
  mkdirSync(scriptsDir);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  try {
    const result = spawnSync(process.execPath, [RUNNER, "--manifest", manifestPath, "--scripts-dir", scriptsDir, ...flags], { encoding: "utf8" });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PASS = "node -e \"process.exit(0)\"";
const FAIL = "node -e \"process.exit(1)\"";

test("--pre-push skips a localPrePush:false gate, never runs it, and still prints it", () => {
  // The skipped gate FAILS if it runs, so exit 0 proves it was not spawned.
  const { status, stdout, stderr } = runWithFlags(
    { gates: [{ id: "quick", run: PASS }, { id: "heavy", run: FAIL, localPrePush: false }] },
    ["--pre-push"]
  );
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stdout, />>> GATE: heavy/, "a skipped gate must not be spawned");
  assert.match(stdout, /SKIPPED {2}heavy {2}— skipped locally — runs in CI/, "and it stays visible in the summary");
  assert.match(stdout, /PASS {4}\s+quick/);
  assert.match(stdout, /check-gates: OK/);
});

test("without --pre-push the SAME manifest runs every gate, so CI is unchanged", () => {
  const { status, stdout } = runWithFlags(
    { gates: [{ id: "quick", run: PASS }, { id: "heavy", run: FAIL, localPrePush: false }] },
    []
  );
  assert.equal(status, 1, "the localPrePush:false gate must still run and fail when no flag is given");
  assert.match(stdout, />>> GATE: heavy/);
  assert.doesNotMatch(stdout, /skipped locally/);
});

test("--pre-push still fails when a gate it DOES run fails", () => {
  const { status, stdout } = runWithFlags(
    { gates: [{ id: "broken", run: FAIL }, { id: "heavy", run: PASS, localPrePush: false }] },
    ["--pre-push"]
  );
  assert.equal(status, 1);
  assert.match(stdout, /FAIL {4}\s+broken/);
  assert.match(stdout, /SKIPPED {2}heavy/);
});

test("a gate with localPrePush:true or no field runs under --pre-push", () => {
  const { status, stdout } = runWithFlags(
    { gates: [{ id: "explicit", run: FAIL, localPrePush: true }, { id: "implicit", run: PASS }] },
    ["--pre-push"]
  );
  assert.equal(status, 1, "the explicit-true gate failed, so it must have run");
  assert.match(stdout, />>> GATE: explicit/);
  assert.match(stdout, />>> GATE: implicit/);
});

test("a non-boolean localPrePush fails the run, with or without --pre-push", () => {
  for (const flags of [[], ["--pre-push"]]) {
    const { status, stderr } = runWithFlags({ gates: [{ id: "tests", run: PASS, localPrePush: "false" }] }, flags);
    assert.equal(status, 1, `flags ${JSON.stringify(flags)}: a string where a boolean belongs must not pass quietly`);
    assert.match(stderr, /gate "tests".*localPrePush.*true or false/);
  }
});

test("a disabled gate marked localPrePush:false is printed as DISABLED, not SKIPPED, under --pre-push", () => {
  const { status, stdout } = runWithFlags(
    { gates: [{ id: "ok", run: PASS }, { id: "parked", run: FAIL, enabled: false, disabledReason: "baseline pending", disabledOn: today(), localPrePush: false }] },
    ["--pre-push"]
  );
  assert.equal(status, 0);
  assert.match(stdout, /DISABLED {2}parked/);
  assert.doesNotMatch(stdout, /SKIPPED {2}parked/);
});

test("--pre-push still reports a gate script on disk that no gate runs, even when the gate that runs it is skipped", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-gates-prepush-drift-"));
  const manifestPath = path.join(dir, "quality-gates.json");
  const scriptsDir = path.join(dir, "scripts");
  mkdirSync(scriptsDir);
  writeFileSync(path.join(scriptsDir, "check-covered.ts"), "// planted\n");
  writeFileSync(path.join(scriptsDir, "check-orphaned.ts"), "// planted\n");
  writeFileSync(manifestPath, JSON.stringify({ gates: [{ id: "covered", run: "node scripts/check-covered.ts", localPrePush: false }, { id: "ok", run: PASS }] }));
  try {
    const result = spawnSync(process.execPath, [RUNNER, "--manifest", manifestPath, "--scripts-dir", scriptsDir, "--pre-push"], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /check-orphaned\.ts/);
    assert.doesNotMatch(result.stderr, /check-covered\.ts/, "a skipped gate still counts as registered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- the real files: one list, two invocation points ----------------------------------------------

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("the real manifest marks exactly tests, coverage and complexity as CI-only", () => {
  const manifest = JSON.parse(readFileSync(path.join(DESKTOP_DIR, "quality-gates.json"), "utf8")) as { gates: { id: string; localPrePush?: unknown }[] };
  const ciOnly = manifest.gates.filter((gate) => gate.localPrePush === false).map((gate) => gate.id).sort();
  assert.deepEqual(ciOnly, ["complexity", "coverage", "tests"]);
  assert.ok(manifest.gates.every((gate) => gate.localPrePush === undefined || typeof gate.localPrePush === "boolean"));
});

test("the pre-push hook passes --pre-push and CI's workflow does not", () => {
  const hook = readFileSync(path.join(DESKTOP_DIR, "scripts", "hooks", "pre-push"), "utf8");
  assert.match(hook, /npm run --silent gates -- --pre-push/);
  const workflow = readFileSync(path.join(DESKTOP_DIR, "..", "..", ".github", "workflows", "desktop.yml"), "utf8");
  assert.match(workflow, /run: npm run gates\s*$/m);
  assert.doesNotMatch(workflow, /--pre-push/);
});
