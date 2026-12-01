import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { isFileLevelRollup } from "../check-test-baseline.js";
import { isolatedScript } from "./helpers/isolated-script.js";

test("baseline CLI rejects missing arguments, missing TAP and missing baseline with specific diagnostics", (t) => {
  const f = isolatedScript({ t, script: "check-test-baseline.ts" });
  const usage = f.run();
  assert.equal(usage.status, 1, usage.stderr);
  assert.match(usage.stderr, /usage: tsx check-test-baseline\.ts/);
  const noTap = f.run({ args: ["baseline.json"] });
  assert.equal(noTap.status, 1, noTap.stderr);
  assert.match(noTap.stderr, /development\/coverage\/test-results\.tap does not exist/);
  f.write({ file: "development/coverage/test-results.tap", text: "TAP version 13\n1..0\n" });
  const noBaseline = f.run({ args: ["baseline.json"] });
  assert.equal(noBaseline.status, 1, noBaseline.stderr);
  assert.match(noBaseline.stderr, /baseline file not found:/);
  assert.match(noBaseline.stderr, /baseline\.json/);
});

test("baseline capture creates a new file from default TAP, deduplicates names and omits absent comments", (t) => {
  const f = isolatedScript({ t, script: "check-test-baseline.ts" });
  f.write({ file: "development/coverage/test-results.tap", text: "not ok 1 - zebra\nnot ok 2 - alpha\n  not ok 3 - alpha\n" });
  const captured = f.run({ args: ["--capture", "baseline.json"] });
  assert.equal(captured.status, 0, captured.stderr);
  assert.match(captured.stdout, /CAPTURED 2 failing test\(s\) into baseline\.json/);
  assert.doesNotMatch(captured.stdout, /excluded/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(f.root, "baseline.json"), "utf8")), { knownFailures: ["alpha", "zebra"] });
  const checked = f.run({ args: ["baseline.json"] });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /OK: 2 failing test\(s\), all in the 2-entry baseline/);
  assert.equal(checked.stderr, "");
});

test("baseline CLI reports fixed entries and file rollups with singular and plural wording", (t) => {
  const f = isolatedScript({ t, script: "check-test-baseline.ts" });
  for (const [knownFailures, rollups, word] of [
    [["fixed one"], ["src/first.test.ts"], "entry"],
    [["fixed one", "fixed two"], ["src/first.test.ts", "src/second.spec.ts"], "entries"],
  ] as const) {
    f.write({ file: "baseline.json", text: JSON.stringify({ knownFailures }) });
    f.write({ file: "failures.tap", text: rollups.map((file, i) => `not ok ${i + 1} - ${file}`).join("\n") });
    const result = f.run({ args: ["baseline.json", "failures.tap"] });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`${knownFailures.length} baseline ${word} no longer fail`));
    assert.match(result.stderr, new RegExp(`${rollups.length} file-level roll-up ${word}`));
    for (const name of [...knownFailures, ...rollups]) assert.equal(result.stderr.includes(`\n  - ${name}\n`), true, name);
    assert.doesNotMatch(result.stderr, /NEW failing/);
  }
});

test("CLI ignores TAP roll-ups, gates genuine new failures, and captures descriptions only", (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), "test-baseline-cli-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const baseline = path.join(scratch, "baseline.json");
  const tap = path.join(scratch, "fixture.tap");
  writeFileSync(baseline, JSON.stringify({ _comment: ["fixture"], knownFailures: ["known debt"] }));
  const oldFailures = "TAP version 13\nnot ok 1 - src/fixture.test.ts\n    not ok 1 - known debt\n";
  writeFileSync(tap, oldFailures + "    not ok 2 - a real regression\n");
  const run = (...extra: string[]) => spawnSync(process.execPath, [
    "--import", "tsx", path.resolve(import.meta.dirname, "../check-test-baseline.ts"), baseline, tap, ...extra,
  ], { encoding: "utf8" });
  const failing = run();
  assert.equal(failing.status, 1, failing.stderr);
  assert.match(failing.stderr, /1 NEW failing test\(s\)/);
  assert.match(failing.stderr.split("1 NEW failing test(s)")[1], /\n  - a real regression\n/);
  assert.doesNotMatch(failing.stderr.split("1 NEW failing test(s)")[1], /src\/fixture\.test\.ts|known debt/);
  writeFileSync(tap, oldFailures);
  const known = run();
  assert.equal(known.status, 0, known.stderr);
  assert.match(known.stderr, /informational, NOT gated/);
  writeFileSync(tap, oldFailures + "    not ok 2 - a real regression\n");
  const captured = run("--capture");
  assert.equal(captured.status, 0, captured.stderr);
  assert.deepEqual(JSON.parse(readFileSync(baseline, "utf8")), {
    _comment: ["fixture"], knownFailures: ["a real regression", "known debt"],
  });
});

/**
 * @file Coverage for `isFileLevelRollup`, the classifier that stops `check:route-test-baseline`
 * from gating on file-level TAP roll-ups.
 *
 * Not a hypothetical edge case. Node emits one top-level `not ok N - <file path>` for a whole test
 * file alongside its per-test entries, and under CI resource pressure it can emit ONLY that
 * roll-up, whose reason text is a bare `test failed`. Both shapes match the same
 * `not ok \d+ - (.+)$` regex the baseline checker uses, but the baseline is keyed on test
 * DESCRIPTIONS — so a roll-up can never match a baseline entry and is guaranteed to report as
 * "new" on every run forever. Observed on real runs 32091498514, 32093877745, 32284065315
 * (10 reported, 8 of them roll-ups) and 32288089565 (8 reported, 6 of them roll-ups); every
 * roll-up file passed clean when re-run individually.
 *
 * The strings below are copied verbatim from run 32288089565's own failure list, so this test is
 * not asserting against an invented shape.
 */

test("real CI roll-up entries are classified as file-level, not as test descriptions", () => {
  const fromRun32288089565 = [
    "src/server/__tests__/integration/boot-lifecycle-real-deps.integration.test.ts",
    "src/server/__tests__/integration/create-sqlite-route-deps-for-workspace.integration.test.ts",
    "src/server/__tests__/integration/create-sqlite-route-deps-overrides.integration.test.ts",
    "src/server/__tests__/routes/newsletter-routes.test.ts",
    "src/server/__tests__/routes/request-cost-traversal.measurement.test.ts",
    "src/server/__tests__/routes/settings-register-definitions-op-validation.test.ts",
  ];
  for (const entry of fromRun32288089565) {
    assert.equal(isFileLevelRollup(entry), true, `expected a file-level roll-up: ${entry}`);
  }
});

test("real test descriptions are NOT classified as roll-ups, so genuine regressions still gate", () => {
  // Both of these were real, description-shaped failures in the same run as the roll-ups above —
  // they were fixed in code, not excluded. If this classifier ever swallowed them, a real
  // regression would pass CI silently, which is the one failure mode that must not happen.
  const realFailures = [
    "GET themes lists discovered built-in themes, TB-01 ordered, exactly one marked active",
    "lineage present and non-null: the manifest's own lineage object is echoed back verbatim",
    "AC-27: ENABLE_PRINCIPAL route re-activates a disabled user",
    "packet-one admin and content routes expose the seeded post loop",
  ];
  for (const entry of realFailures) {
    assert.equal(isFileLevelRollup(entry), false, `expected a test description: ${entry}`);
  }
});

test("a description that merely MENTIONS a path or an extension is not a roll-up", () => {
  // The classifier requires BOTH a path separator and a test-file extension at the very END of the
  // string. A prose description quoting a filename mid-sentence must not be swallowed.
  const prose = [
    "theme-static-assets.test.ts is wired into the server before the catch-all",
    "reads src/server/routes/admin/themes/explore.ts and reports its own errors",
    "a post whose slug looks like src/foo.test.ts still renders",
  ];
  for (const entry of prose) {
    assert.equal(isFileLevelRollup(entry), false, `expected NOT a roll-up: ${entry}`);
  }
});

test("roll-up detection covers the other test-file extensions node can emit", () => {
  for (const entry of [
    "src/a/b.spec.ts",
    "src/a/b.test.tsx",
    "src/a/b.test.js",
    "src/a/b.test.mjs",
    "src/a/b.test.cjs",
    "src\\a\\b.test.ts", // Windows-style separator
  ]) {
    assert.equal(isFileLevelRollup(entry), true, `expected a file-level roll-up: ${entry}`);
  }
});
