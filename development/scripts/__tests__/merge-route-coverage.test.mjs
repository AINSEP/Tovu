import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const merger = fileURLToPath(new URL("../merge-route-coverage.cjs", import.meta.url));

function collect({ cwd, files, output, raw }, _options = {}) {
  const env = { ...process.env };
  if (raw) env.NODE_V8_COVERAGE = raw;
  else delete env.NODE_V8_COVERAGE;
  delete env.NODE_TEST_CONTEXT;
  execFileSync(process.execPath, ["--test", "--experimental-test-coverage",
    "--test-reporter=lcov", `--test-reporter-destination=${output}`, ...files], {
    cwd, env,
  });
}

function sourceReport({ cwd, output }, _options = {}) {
  const text = readFileSync(join(cwd, output), "utf8");
  return text.match(/^SF:decision\.mjs\n[\s\S]*?^end_of_record$/m)?.[0];
}

test("raw shard merge reproduces Node's original line, function, and branch records", t => {
  const cwd = mkdtempSync(join(tmpdir(), "route-coverage-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "decision.mjs"), "export function decide(x) { return x ? 1 : 2; }\n");
  const files = ["one.test.mjs", "two.test.mjs"];
  for (const [index, file] of files.entries()) {
    writeFileSync(join(cwd, file),
      `import { decide } from "./decision.mjs"; import assert from "node:assert/strict"; assert.equal(decide(${index === 0}), ${index + 1});`);
  }
  collect({ cwd, output: "whole.info", files });
  const shards = files.map((file, index) => {
    const raw = join(cwd, `raw-${index}`);
    collect({ cwd, output: `part-${index}.info`, files: [file], raw });
    return raw;
  });
  execFileSync(process.execPath, ["--expose-internals", merger, "merged.info", ...shards], { cwd });
  const whole = sourceReport({ cwd, output: "whole.info" });
  assert.match(whole, /BRH:2/);
  assert.equal(sourceReport({ cwd, output: "merged.info" }), whole);
  assert.throws(() => execFileSync(process.execPath,
    ["--expose-internals", merger, "missing.info", ...shards, "absent"], { cwd, stdio: "pipe" }));
});
