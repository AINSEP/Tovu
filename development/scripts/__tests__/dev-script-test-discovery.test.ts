import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const manifest = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };

for (const scriptName of ["test", "test:ci"]) {
  test(`${scriptName} collects every development script MJS test exactly once`, () => {
    const directory = path.join(repoRoot, "development/scripts/__tests__");
    const files = readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(".test.mjs"))
      .map(entry => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
    assert.ok(files.length > 0, "the discovery assertion needs real MJS tests");
    const patterns = [...manifest.scripts[scriptName]!.matchAll(/"([^"\n]+\.test\.(?:ts|mjs))"/g)].map(match => match[1]!);
    for (const file of files) {
      assert.equal(patterns.filter(pattern => path.matchesGlob(file, pattern)).length, 1, `${scriptName}: ${file}`);
    }
  });
}
