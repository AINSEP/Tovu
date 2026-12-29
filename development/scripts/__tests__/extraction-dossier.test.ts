import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * @file `extraction-dossier.mjs` is plain JavaScript, run directly as `node development/scripts/
 * extraction-dossier.mjs [--tovu DIR] [--jini DIR] [--out DIR]` (see its own usage header). It
 * briefly carried TypeScript parameter annotations, which only surfaced on 2026-12-09 when CI began
 * type-checking development scripts: plain Node refused to load the file with "Unexpected token ':'".
 *
 * `node --check` parses the real file as an ES module without executing it, so this stays a fast
 * unit test with no TypeScript loader, no Jini checkout and no dossier run. That is exactly the
 * regression: the file must be valid input to plain Node.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join("development", "scripts", "extraction-dossier.mjs");

test("extraction-dossier.mjs parses under plain Node, with no TypeScript-only syntax", () => {
  // Throws (and fails the test) with the SyntaxError Node itself reports, if the file ever grows a
  // type annotation, interface or other TypeScript-only construct again.
  execFileSync(process.execPath, ["--check", SCRIPT], { cwd: REPO_ROOT, encoding: "utf8" });
});

test("with no --jini it looks for the Jini checkout beside the repo, and says so when it is missing", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dossier-no-jini-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [SCRIPT, "--tovu", path.join(root, "Tovu")], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.ok(run.stderr.includes(`No Jini checkout at ${path.join(root, "Jini")}.`), run.stderr);
});
