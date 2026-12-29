import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("staged website code imports the shell's installed Jini modules", (t) => {
  const staging = mkdtempSync(path.join(tmpdir(), "tovu-website-stage-"));
  t.after(() => rmSync(staging, { recursive: true, force: true }));
  const website = path.join(staging, "website");
  const stage = spawnSync(process.execPath, [
    path.resolve(import.meta.dirname, "../scripts/stage-website-shared.ts"), website,
  ], { encoding: "utf8" });
  assert.equal(stage.status, 0, stage.stderr);

  const output = readFileSync(path.join(website, "src/server/runtime/composition/product-telemetry.ts"), "utf8");
  assert.match(output, /from ["'](?:\.\.\/)+app\.asar\/node_modules\/@jini-ai\/core\//);
  assert.match(output, /from ["'](?:\.\.\/)+tovu\/node_modules\/@jini-ai\/plugins\//);
  assert.doesNotMatch(output, /(?:^|\n)\/\/ [^\n]*node_modules\/@jini-ai\//);
});
