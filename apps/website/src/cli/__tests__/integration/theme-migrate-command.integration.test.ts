import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { cliLaunchArgs } from "../helpers/cli-launch-args.js";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

/**
 * @file `tovu theme migrate <dir>` — process-spawn integration tier, mirroring
 * `theme-validate-command.integration.test.ts`'s convention. The migration orchestrator's own logic
 * is certified in `src/features/theme/migration/__tests__/migrate-theme.test.ts`; this file only
 * proves the CLI wire — argv parsing, exit code, `--dry-run`, `--json` vs. human-readable output.
 */

/** See `export-command.integration.test.ts`'s identical constant for why this exists and why one
 * shared directory for the whole file is safe. */
const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [...cliLaunchArgs(), ...args], {
    encoding: "utf8",
    env: childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function snapshotTree(dir: string): Record<string, string | null> {
  const snapshot: Record<string, string | null> = {};
  function walk(relative: string): void {
    for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      snapshot[name] = entry.isDirectory() ? null : fs.readFileSync(path.join(dir, name)).toString("hex");
      if (entry.isDirectory()) walk(name);
    }
  }
  walk("");
  return snapshot;
}

function writeValidV1DeclarativeTheme(dir: string): void {
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({ id: path.basename(dir), name: "T", version: "1.0.0", tier: "declarative", description: "d" }),
    "utf8"
  );
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
  fs.writeFileSync(path.join(dir, "templates", "entry.json"), '{"type":"doc","content":[]}', "utf8");
}

test("tovu theme migrate <dir>: migrates a valid v1 declarative theme in place and exits 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-ok-"));
  writeValidV1DeclarativeTheme(dir);

  const result = runCli(["theme", "migrate", dir]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /migrated to schema v2/);
  assert.ok(fs.existsSync(path.join(dir, "css/theme.css")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "theme.json"), "utf8")).apiVersion, 2);
  assert.equal(fs.readFileSync(path.join(dir, "css/theme.css"), "utf8"), "body{}");
  assert.equal(fs.readFileSync(path.join(dir, "tokens.json"), "utf8"), "{}");
  for (const page of ["home", "entry"]) assert.equal(fs.readFileSync(path.join(dir, "render", "pages", `${page}.json`), "utf8"), '{"type":"doc","content":[]}');
  const validated = runCli(["theme", "validate", dir]);
  assert.equal(validated.status, 0, `migrated theme must validate: ${validated.stdout} ${validated.stderr}`);
});

test("tovu theme migrate <dir> --dry-run --json: prints the machine-readable staged result, real dir untouched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-dryrun-"));
  writeValidV1DeclarativeTheme(dir);

  const before = snapshotTree(dir);
  const result = runCli(["theme", "migrate", dir, "--dry-run", "--json"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, "staged-dry-run");
  assert.ok(!fs.existsSync(path.join(dir, "css")), "dry run must never touch the real theme directory");
  assert.deepEqual(snapshotTree(dir), before, "dry run preserves every original directory and file byte");
});

test("tovu theme migrate <dir>: an already-migrated theme is a no-op and exits 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-already-"));
  writeValidV1DeclarativeTheme(dir);
  const first = runCli(["theme", "migrate", dir]);
  assert.equal(first.status, 0, `first migration failed: ${first.stderr}`);
  assert.match(first.stdout, /migrated to schema v2/);
  const before = snapshotTree(dir);

  const second = runCli(["theme", "migrate", dir]);
  assert.equal(second.status, 0, `stderr: ${second.stderr}`);
  assert.match(second.stdout, /already schema v2/);
  assert.deepEqual(snapshotTree(dir), before, "a second migration preserves every migrated file byte");
});

test("tovu theme migrate <dir>: a theme that fails staged-output verification exits 1 and prints validator + loadTheme findings plus the staged output path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-verify-fail-"));
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: path.basename(dir), name: "T", version: "1.0.0", tier: "declarative", description: "test theme" }), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), '{"--bg":"#000"}', "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body { margin: 0; }", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
  // No templates/entry.json — required by loadTheme(), so the staged v2 output fails verification.

  const result = runCli(["theme", "migrate", dir]);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /migration FAILED — staged output failed verification/);
  assert.match(result.stdout, /\[loadTheme\] .*render\/pages\/entry\.json is required/);
  assert.match(result.stdout, /staged output left for inspection at /);
  assert.ok(!fs.existsSync(path.join(dir, "css")), "a failed migration must leave the real theme directory untouched");
});

test("tovu theme migrate <dir>: refusing an unrecognized file exits 1 (a finding, not a crash)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-theme-migrate-refuse-"));
  writeValidV1DeclarativeTheme(dir);
  fs.writeFileSync(path.join(dir, "README.md"), "hi", "utf8");

  const result = runCli(["theme", "migrate", dir]);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /FAILED/);
  assert.match(result.stdout, /README\.md/);
});
