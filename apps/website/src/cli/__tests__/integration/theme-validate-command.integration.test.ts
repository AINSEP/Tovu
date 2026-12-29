import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { cliLaunchArgs } from "../helpers/cli-launch-args.js";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

/**
 * @file `tovu theme validate <dir>` — process-spawn integration tier, mirroring
 * `introspect-command.integration.test.ts`'s convention (`tsx` dev-mode, no prior build required).
 * The validator's own logic is certified in
 * `src/features/theme/validation/__tests__/validate-theme-package.test.ts`; this file only proves
 * the CLI wire — argv parsing, exit code, `--json` vs. human-readable output.
 */

/** See `export-command.integration.test.ts`'s identical constant for why this exists and why one
 * shared directory for the whole file is safe. */
const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [...cliLaunchArgs(), ...args], {
    encoding: "utf8",
    env: childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function writeValidV1Theme(dir: string): void {
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: path.basename(dir), name: "T", version: "1.0.0", tier: "declarative", engine: 1 }), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "entry.json"), "{}", "utf8");
}

/**
 * A v2-strict theme package that is VALID but missing the `author`-profile-advisory fields (license,
 * description) — see `validation/profiles.ts`'s `PUBLISH_ONLY_RULES`. Mirrors
 * `validate-theme-package.test.ts`'s `writeMinimalV2Static`, kept local to this file since this test
 * only needs to prove the CLI's warnings-section rendering, not the validator's own rule set.
 */
function writeValidV2ThemeMissingPolishFields(dir: string): void {
  fs.mkdirSync(path.join(dir, "render", "pages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "render", "partials"), { recursive: true });
  fs.mkdirSync(path.join(dir, "css"), { recursive: true });
  fs.writeFileSync(path.join(dir, "render", "pages", "index.html"), "<html></html>", "utf8");
  fs.writeFileSync(path.join(dir, "render", "partials", "nav.html"), "<nav></nav>", "utf8");
  fs.writeFileSync(path.join(dir, "css", "theme.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  const manifest = {
    apiVersion: 2,
    id: path.basename(dir),
    name: "My Theme",
    version: "0.1.0",
    tier: "static",
    description: "",
    partials: { nav: { source: "render/partials/nav.html" } },
  };
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify(manifest), "utf8");
}

test("tovu theme validate <dir>: a valid theme exits 0 and prints a human-readable VALID summary", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-ok-"));
  writeValidV1Theme(dir);

  const result = runCli(["theme", "validate", dir]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /: VALID$/m);
});

test("tovu theme validate <dir> --json: prints the full machine-readable result", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-json-"));
  writeValidV1Theme(dir);

  const result = runCli(["theme", "validate", dir, "--json"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.schemaVersion, 1);
});

test("tovu theme validate <dir>: an invalid theme exits 1 (a finding, not a crash) and reports errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-bad-"));
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "wrong-id", name: "T", version: "1.0.0", tier: "declarative", engine: 1 }), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");

  const result = runCli(["theme", "validate", dir]);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /INVALID/);
  assert.match(result.stdout, /must equal folder name/);
});

test("tovu theme validate <dir>: a valid theme missing author-profile-advisory fields exits 0 and prints a warnings section", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-warn-"));
  writeValidV2ThemeMissingPolishFields(dir);

  const result = runCli(["theme", "validate", dir]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /: VALID$/m);
  assert.match(result.stdout, /warnings \(\d+\):/);
  assert.match(result.stdout, /\[description-missing\]/);
});

test("tovu theme validate <dir> --profile <bad>: rejected as VALIDATION (exit 2), not a silent fallback", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-validate-badprofile-"));
  writeValidV1Theme(dir);

  const result = runCli(["theme", "validate", dir, "--profile", "nonsense"]);
  assert.equal(result.status, 2, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /^tovu: VALIDATION:/m);
});
