import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const repo = path.resolve(import.meta.dirname, "../../..");
const script = path.join(repo, "development/scripts/coverage-changed.ts");
const source = "development/scripts/check-theme-replaced-elements.ts";
const covering = "development/scripts/__tests__/check-theme-replaced-elements.test.ts";

function cliFixture({ t }: { t: TestContext }, _optional = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "coverage cli 'fixture-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  const capture = path.join(directory, "spawn.json");
  const gitCalls = path.join(directory, "git.jsonl");
  fs.writeFileSync(path.join(bin, "git"), `#!/usr/bin/env node
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(process.env.COV_GIT_CALLS, JSON.stringify(args) + '\\n');
    if (process.env.COV_FAIL_GIT === '1') { process.stderr.write('fixture git refusal'); process.exit(73); }
    if (args[0] !== 'ls-files') { process.stderr.write('unexpected git command'); process.exit(74); }
    process.stdout.write(args.includes('--others') ? '' : ${JSON.stringify(`${source}\0${covering}\0`)});
  `, { mode: 0o755 });
  // Only the external runner process is replaced. The CLI's real filesystem adapter, command
  // construction, descriptor redirection, parsers and report writer execute unchanged.
  fs.writeFileSync(path.join(bin, "env"), `#!/usr/bin/env node
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.writeFileSync(process.env.COV_CAPTURE, JSON.stringify({ args,
      passwordPresent: Object.hasOwn(process.env, 'TOVU_ADMIN_PASSWORD'),
      coveragePresent: Object.hasOwn(process.env, 'NODE_V8_COVERAGE'),
      tsconfigPresent: Object.hasOwn(process.env, 'TSX_TSCONFIG_PATH') }));
    const destination = args.find(arg => arg.startsWith('--test-reporter-destination='));
    if (!destination || args.at(-1) !== ${JSON.stringify(covering)}) process.exit(75);
    fs.writeFileSync(destination.slice('--test-reporter-destination='.length), ${JSON.stringify(`SF:${path.join(repo, source)}\nFN:1,findUnconstrainedElements\nFNDA:1,findUnconstrainedElements\nFNF:1\nFNH:1\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`)});
    process.stdout.write('# tests 1\\n# pass 1\\n# fail 0\\n');
    process.stderr.write('runner stderr captured\\n');
  `, { mode: 0o755 });
  const report = path.join(directory, "job.md");
  fs.writeFileSync(report, `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, COV_CAPTURE: capture, COV_GIT_CALLS: gitCalls };
  return { directory, bin, report, capture, gitCalls, env, out: path.join(directory, "output") };
}

test("coverage CLI runs its filesystem adapter with exact scope, sanitized child environment and captured output", t => {
  const fixture = cliFixture({ t });
  const result = spawnSync(process.execPath, ["--import", "tsx", script, fixture.report, "--out", fixture.out], {
    cwd: repo, encoding: "utf8", env: { ...fixture.env, TOVU_ADMIN_PASSWORD: "must-not-reach-runner" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const capture = JSON.parse(fs.readFileSync(fixture.capture, "utf8"));
  assert.equal(capture.passwordPresent, false);
  assert.equal(capture.coveragePresent, false);
  assert.equal(capture.tsconfigPresent, false);
  assert.deepEqual(capture.args.slice(0, 6), ["-u", "TOVU_ADMIN_PASSWORD", "-u", "NODE_V8_COVERAGE", "-u", "TSX_TSCONFIG_PATH"]);
  assert.equal(capture.args.at(-1), covering);
  assert.equal(capture.args.includes(`--test-coverage-include=${source}`), true);
  assert.equal(capture.args.includes("--test-concurrency=1"), true);
  assert.equal(capture.args.includes(path.join(repo, "development/scripts/run-gated.mjs")), true);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.out, "report.json"), "utf8"));
  assert.equal(report.exitCode, 0);
  assert.equal(report.evidence, true);
  assert.deepEqual(report.selectedTests, [covering]);
  assert.deepEqual(report.files, [source]);
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].executedTests, 1);
  assert.equal(fs.readFileSync(report.runs[0].log, "utf8"), "# tests 1\n# pass 1\n# fail 0\nrunner stderr captured\n");
  assert.deepEqual(fs.readFileSync(fixture.gitCalls, "utf8").trim().split("\n").map(line => JSON.parse(line)), [
    ["ls-files", "-z", "--", "apps/", "development/"],
    ["ls-files", "--others", "--exclude-standard", "-z", "--", "apps/", "development/"],
  ]);
  assert.match(fs.readFileSync(path.join(fixture.out, "fix-prompt.md"), "utf8"), /## Hard rules/);
  assert.match(result.stdout, /coverage-changed: exit 0;/);
});

test("coverage CLI reports git process failure and never starts its runner", t => {
  const fixture = cliFixture({ t });
  const result = spawnSync(process.execPath, ["--import", "tsx", script, fixture.report, "--out", fixture.out], {
    cwd: repo, encoding: "utf8", env: { ...fixture.env, COV_FAIL_GIT: "1" },
  });
  assert.equal(result.status, 2);
  assert.equal(fs.existsSync(fixture.capture), false);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.out, "report.json"), "utf8"));
  assert.deepEqual(report.toolErrors, ["git ls-files failed: fixture git refusal"]);
  assert.equal(report.evidence, false);
  assert.deepEqual(report.runs, []);
});

test("coverage CLI rejects invalid arguments on stderr before touching git or output", t => {
  const fixture = cliFixture({ t });
  const result = spawnSync(process.execPath, ["--import", "tsx", script, "--max-tests"], {
    cwd: repo, encoding: "utf8", env: fixture.env,
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^coverage-changed: usage: coverage-changed\.sh .*\n$/);
  assert.equal(fs.existsSync(fixture.gitCalls), false);
  assert.equal(fs.existsSync(fixture.capture), false);
  assert.equal(fs.existsSync(fixture.out), false);
});

test("coverage CLI records a runner spawn error and retains its log artifact", t => {
  const fixture = cliFixture({ t });
  fs.symlinkSync(process.execPath, path.join(fixture.bin, "node"));
  fs.rmSync(path.join(fixture.bin, "env"));
  const result = spawnSync(process.execPath, ["--import", "tsx", script, fixture.report, "--out", fixture.out], {
    cwd: repo, encoding: "utf8", env: { ...fixture.env, PATH: fixture.bin },
  });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.out, "report.json"), "utf8"));
  assert.deepEqual(report.toolErrors, ["node-aggregate: spawnSync env ENOENT"]);
  assert.equal(report.runs[0].status, null);
  assert.equal(report.evidence, false);
  assert.equal(fs.readFileSync(report.runs[0].log, "utf8"), "");
  assert.equal(fs.existsSync(fixture.capture), false);
});

test("coverage CLI writes a missing-report diagnostic without consulting git or launching a runner", t => {
  const fixture = cliFixture({ t });
  const missing = path.join(fixture.directory, "missing.md");
  const result = spawnSync(process.execPath, ["--import", "tsx", script, missing, "--out", fixture.out], {
    cwd: repo, encoding: "utf8", env: fixture.env,
  });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.out, "report.json"), "utf8"));
  assert.deepEqual(report.toolErrors, [`Missing report or invalid git ref: ${missing}`]);
  assert.equal(report.evidence, false);
  assert.deepEqual(report.runs, []);
  assert.equal(fs.existsSync(fixture.gitCalls), false);
  assert.equal(fs.existsSync(fixture.capture), false);
});

test("coverage CLI preserves a git spawn error in its report", t => {
  const fixture = cliFixture({ t });
  fs.symlinkSync(process.execPath, path.join(fixture.bin, "node"));
  fs.rmSync(path.join(fixture.bin, "git"));
  const result = spawnSync(process.execPath, ["--import", "tsx", script, fixture.report, "--out", fixture.out], {
    cwd: repo, encoding: "utf8", env: { ...fixture.env, PATH: fixture.bin },
  });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.out, "report.json"), "utf8"));
  assert.deepEqual(report.toolErrors, ["git ls-files failed: spawnSync git ENOENT"]);
  assert.equal(report.evidence, false);
  assert.deepEqual(report.runs, []);
  assert.equal(fs.existsSync(fixture.capture), false);
});

test("coverage CLI defaults to the checkout artifact directory when --out is omitted", t => {
  const fixture = cliFixture({ t });
  const out = path.join(repo, "ADS-memory/.local-artifacts/coverage-changed");
  const existed = fs.existsSync(out);
  const previousRuns = new Set(existed ? fs.readdirSync(out) : []);
  const names = ["report.json", "report.md", "fix-prompt.md"];
  // The default destination is part of the CLI contract. Preserve reports a developer may
  // already have there, and remove only the unique run directory created by this invocation.
  const originals = new Map(names.map(name => {
    const file = path.join(out, name);
    return [file, fs.existsSync(file) ? fs.readFileSync(file) : undefined] as const;
  }));
  let runDirectory: string | undefined;
  try {
    const missing = path.join(fixture.directory, "missing-default.md");
    const result = spawnSync(process.execPath, ["--import", "tsx", script, missing], {
      cwd: repo, encoding: "utf8", env: fixture.env,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stderr, "");
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    assert.equal(path.dirname(report.directory), out);
    assert.equal(previousRuns.has(path.basename(report.directory)), false);
    runDirectory = report.directory;
    assert.equal(fs.statSync(report.directory).isDirectory(), true);
    assert.deepEqual(report.toolErrors, [`Missing report or invalid git ref: ${missing}`]);
    assert.equal(fs.existsSync(fixture.gitCalls), false);
    assert.equal(fs.existsSync(fixture.capture), false);
  } finally {
    for (const [file, original] of originals) {
      if (original === undefined) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, original);
    }
    if (runDirectory !== undefined) fs.rmSync(runDirectory, { recursive: true, force: true });
    if (!existed && fs.existsSync(out) && fs.readdirSync(out).length === 0) fs.rmdirSync(out);
  }
});

test("coverage helpers remain callable from an eval host without starting the CLI", t => {
  const fixture = cliFixture({ t });
  const code = `const { parseCli } = await import(${JSON.stringify(pathToFileURL(script).href)}); process.stdout.write(JSON.stringify(parseCli({ args: ['HEAD'] })));`;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", code], {
    cwd: repo, encoding: "utf8", env: fixture.env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { input: "HEAD", cap: 20 });
  assert.equal(fs.existsSync(fixture.gitCalls), false);
  assert.equal(fs.existsSync(fixture.capture), false);
});
