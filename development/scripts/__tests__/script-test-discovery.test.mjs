import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import test from "node:test";

const repoRoot = new URL("../../../", import.meta.url);
const { scripts } = JSON.parse(readFileSync(new URL("package.json", repoRoot), "utf8"));
const cwd = new URL("development/scripts/", repoRoot);

test("both root test entry points cover every Node script test", () => {
  const files = globSync("**/__tests__/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,tsx,jsx}", { cwd });
  assert.ok(files.length > 0, "the script test inventory must be populated");
  for (const name of ["test", "test:ci"]) {
    const patterns = [...scripts[name].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    const missing = files.map((file) => "development/scripts/" + file.replaceAll("\\", "/"))
      .filter((file) => !patterns.some((pattern) => matchesGlob(file, pattern)));
    assert.deepEqual(missing, [], name + " must select every script test");
  }
});

test("run every Python script test", () => {
  // Discover files directly because unittest discovery does not descend into directories without __init__.py.
  const files = globSync("**/__tests__/**/{test_*,*_test}.py", { cwd }).sort();
  assert.ok(files.length > 0, "the Python script test inventory must be populated");
  const python = process.platform === "win32" ? "python" : "python3";
  execFileSync(python, ["-B", "-m", "unittest", ...files], { cwd, stdio: "inherit" });
});
