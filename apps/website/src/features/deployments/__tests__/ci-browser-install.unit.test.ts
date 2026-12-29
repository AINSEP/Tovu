import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/**
 * @file Keeps Playwright's `--with-deps` out of CI. The flag installs system packages the runner
 * image already has, and that download can hold up every browser job for many minutes.
 */

const GITHUB_DIR = join(process.cwd(), ".github");
/** A `#` comment, so a line explaining why the flag is gone does not count as using it. */
const COMMENT = /(^|\s)#.*$/;

test("no file under .github installs browsers with --with-deps", () => {
  const files = readdirSync(GITHUB_DIR, { recursive: true, encoding: "utf8" })
    .filter(path => statSync(join(GITHUB_DIR, path)).isFile());
  assert.ok(files.length > 0, "nothing was scanned");

  const uses = files.flatMap(path => readFileSync(join(GITHUB_DIR, path), "utf8").split("\n")
    .flatMap((line, index) => line.replace(COMMENT, "").includes("--with-deps") ? [`.github/${path}:${index + 1}`] : []));

  assert.deepEqual(uses, [], "Remove --with-deps: run `playwright install chromium` (or `--only-shell chromium`) alone. The runner image already has the system libraries.");
});
