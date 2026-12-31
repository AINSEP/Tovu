import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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


test("staging links raw files locally and copies files across devices", t => {
  const cwd = mkdtempSync(join(tmpdir(), "route-coverage-staging-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const files = ["staging-one.test.mjs", "staging-two.test.mjs"];
  writeFileSync(join(cwd, "decision.mjs"), "export function decide(x) { return x ? 1 : 2; }\n");
  for (const [index, file] of files.entries()) {
    writeFileSync(join(cwd, file), `import { decide } from "./decision.mjs"; decide(${index === 0});`);
  }
  const raw = join(cwd, "raw");
  collect({ cwd, output: "original.info", files, raw });
  // Make the second link cross-device without requiring a second filesystem on every runner.
  const probe = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const link = fs.linkSync;
    const copy = fs.copyFileSync;
    let links = 0;
    let copies = 0;
    fs.linkSync = (source, destination) => {
      if (++links === 2) throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
      link(source, destination);
    };
    fs.copyFileSync = (...args) => { copies++; copy(...args); };
    const { mergeRouteCoverage } = require(process.argv[1]);
    mergeRouteCoverage({ output: "merged.info", shards: [process.argv[2]] }).then(() => {
      assert.ok(links >= 2);
      assert.equal(copies, 1);
    });
  `;
  execFileSync(process.execPath, ["--expose-internals", "--eval", probe, merger, raw], { cwd });
  const original = sourceReport({ cwd, output: "original.info" });
  assert.match(original, /BRH:2/);
  assert.equal(sourceReport({ cwd, output: "merged.info" }), original);
});

test("integrity rejects interrupted collections and missing or truncated artifacts", t => {
  const cwd = mkdtempSync(join(tmpdir(), "coverage-integrity-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "work.test.mjs"), "import assert from 'node:assert'; assert.ok(true);");
  const raw = join(cwd, "raw");
  collect({ cwd, output: "part.info", files: ["work.test.mjs"], raw });
  const run = (...args) => execFileSync(process.execPath, ["--expose-internals", merger, ...args], { cwd, stdio: "pipe" });
  const verify = () => run("--integrity", "merged.info", raw);
  // Valid raw files can remain after an interrupted run.
  assert.throws(verify, /completion manifest/);
  run("--complete", raw);
  verify();
  const files = readdirSync(raw).filter(name => name.startsWith("coverage-"));
  const file = join(raw, files[0]);
  const original = readFileSync(file);
  writeFileSync(file, original.subarray(0, 10));
  assert.throws(verify, /Incomplete coverage/);
  rmSync(file);
  assert.throws(verify, /Incomplete coverage/);
});
