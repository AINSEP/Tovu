import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { captureTovuArchitectureEvidence } from "../capture-architecture-evidence.mjs";

const SHA = "5aa91b9d0d852fb8717a4ae9d58246870072d7be";

async function fixture({ t, tools = ["depcruise", "tsx"] }, _optional = {}) {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "tovu-evidence-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const bin = path.join(repoRoot, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  for (const name of tools) await writeFile(path.join(bin, name), "fixture", { mode: 0o755 });
  return { repoRoot, outputDir: path.join(repoRoot, "evidence") };
}

async function writeMetricReport({ request, metrics }, _optional = {}) {
  if (metrics === "missing") return;
  const directory = request.args[request.args.indexOf("--out") + 1];
  await mkdir(directory, { recursive: true });
  const rows = ["coupling", "blast_radius", "circular_dependencies", "api_surface"].map((name) => ({
    name, available: metrics !== "unavailable", reason: metrics === "unavailable" ? "fixture: graph parse failed" : "",
  }));
  await writeFile(path.join(directory, "fixture-code-metrics.json"), metrics === "malformed" ? "{" : JSON.stringify(rows));
}

function fixtureGitResult({ request, dirty, changed, headReads }, _optional = {}) {
  if (request.args[0] === "status") return { exitCode: 0, stdout: dirty, stderr: "" };
  if (request.args.includes("--abbrev-ref")) return { exitCode: 0, stdout: "codex/todo-T42-2\n", stderr: "" };
  return { exitCode: 0, stdout: `${changed && headReads > 1 ? "b".repeat(40) : SHA}\n`, stderr: "" };
}

function fixtureCommandName({ request }, _optional = {}) {
  if (request.command === "python3") return "metrics";
  if (request.args.includes("--list")) return "architecture";
  return request.args.includes("--ts-pre-compilation-deps") ? "graph-all" : "graph-runtime";
}

function recordingRunner({ failure, dirty = "", changed = false, throws = false, metrics = "ready" }, _optional = {}) {
  const calls = [];
  let headReads = 0;
  const runCommand = async (request, _options = {}) => {
    calls.push(request);
    if (request.command === "git") {
      if (request.args.join(" ") === "rev-parse HEAD") headReads++;
      return fixtureGitResult({ request, dirty, changed, headReads });
    }
    const name = fixtureCommandName({ request });
    if (throws && name === failure) throw new Error("fixture command could not start");
    if (name === "metrics") await writeMetricReport({ request, metrics });
    return {
      exitCode: name === failure ? 7 : 0,
      stdout: name.startsWith("graph-") ? JSON.stringify({ modules: [], fixture: name }) : `${name}: edge witness\n`,
      stderr: name === failure ? `${name}: fixture diagnostic\n` : "",
    };
  };
  return { calls, runCommand };
}

test("captures Tovu metrics, listing and both raw graphs with source provenance", async (t) => {
  const required = await fixture({ t });
  const { calls, runCommand } = recordingRunner({});
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 0);
  assert.equal(result.source.state, "clean");
  assert.equal(result.source.before.head, SHA);
  assert.equal(result.source.before.branch, "codex/todo-T42-2");
  assert.deepEqual(result.source.before, result.source.after);
  assert.equal(result.commands.length, 4);
  for (const command of result.commands) {
    assert.equal(command.status, "ok", command.name);
    assert.equal(command.exitCode, 0, command.name);
    assert.equal(await readFile(path.join(required.outputDir, command.stdoutFile), "utf8"), command.name.startsWith("graph-")
      ? JSON.stringify({ modules: [], fixture: command.name }) : `${command.name}: edge witness\n`);
    assert.equal(await readFile(path.join(required.outputDir, command.stderrFile), "utf8"), "");
  }
  const metrics = calls.find(({ command }) => command === "python3");
  assert.deepEqual(metrics.args.slice(0, 3), ["development/scripts/code-metrics.py", "--target", "apps/website/src"]);
  assert.equal(metrics.args[metrics.args.indexOf("--skip") + 1], "complexity,cognitive_complexity,duplication,type_safety,dead_code,coverage");
  const all = result.commands.find(({ name }) => name === "graph-all");
  const runtime = result.commands.find(({ name }) => name === "graph-runtime");
  assert.deepEqual(all.args.filter((arg) => arg !== "--ts-pre-compilation-deps"), runtime.args);
  assert.ok(all.args.includes("--no-config"), "raw graphs must match the architecture checker's graph configuration");
  assert.ok(all.args.includes("apps/website/src"));
  assert.ok(result.commands.find(({ name }) => name === "architecture").args.includes("--list"));
  assert.ok(calls.every(({ args }) => !args.includes("--update")), "capture must never rewrite a baseline");
  for (const call of calls.filter(({ command }) => command !== "git")) {
    assert.equal(call.cwd, required.repoRoot);
    assert.equal(call.env.NPM_CONFIG_OFFLINE, "true");
    assert.equal(call.env.NPM_CONFIG_YES, "false");
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(required.outputDir, "manifest.json"), "utf8")), result);
});

for (const metrics of ["missing", "malformed", "unavailable"]) {
  test(`does not report complete evidence when metrics exit zero with a ${metrics} report`, async (t) => {
    const required = await fixture({ t });
    const { runCommand } = recordingRunner({ metrics });
    const result = await captureTovuArchitectureEvidence(required, { runCommand });
    assert.equal(result.exitCode, 1);
    assert.equal(result.commands[0].exitCode, 0, "retain the tool's real exit code even when the report is unusable");
    assert.equal(result.commands[0].status, "unavailable");
    assert.match(result.commands[0].reason, /metrics report/i);
    assert.ok(result.commands.slice(1).every(({ status }) => status === "ok"));
    if (metrics === "unavailable") assert.match(result.commands[0].reason, /coupling.*graph parse failed/);
  });
}

for (const failure of ["metrics", "architecture", "graph-all", "graph-runtime"]) {
  test(`retains diagnostics and continues after ${failure} fails`, async (t) => {
    const required = await fixture({ t });
    const { runCommand } = recordingRunner({ failure });
    const result = await captureTovuArchitectureEvidence(required, { runCommand });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.commands.map(({ name }) => name), ["metrics", "architecture", "graph-all", "graph-runtime"]);
    const failed = result.commands.find(({ name }) => name === failure);
    assert.equal(failed.status, "failed");
    assert.equal(failed.exitCode, 7, "the original command exit code must survive capture");
    assert.match(await readFile(path.join(required.outputDir, failed.stderrFile), "utf8"), /fixture diagnostic/);
    assert.ok((await readFile(path.join(required.outputDir, failed.stdoutFile), "utf8")).length > 0);
    assert.equal(result.source.after.head, SHA, "failure must not prevent the final provenance capture");
  });
}

test("records absent local tools as unavailable without executing metric tools or npx", async (t) => {
  const required = await fixture({ t, tools: [] });
  const { calls, runCommand } = recordingRunner({});
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 1);
  assert.ok(calls.every(({ command }) => command === "git"), "missing tools must not trigger package resolution or installation");
  assert.ok(result.tools.every(({ available }) => !available));
  for (const command of result.commands) {
    assert.equal(command.status, "unavailable");
    assert.equal(command.exitCode, null, "unmeasured evidence must not look like a successful measurement");
    assert.match(command.reason, /depcruise/);
    assert.match(await readFile(path.join(required.outputDir, command.stderrFile), "utf8"), /local tool/);
  }
});

test("missing tsx still permits metric and raw graph capture", async (t) => {
  const required = await fixture({ t, tools: ["depcruise"] });
  const { runCommand } = recordingRunner({});
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.commands.map(({ status }) => status), ["ok", "unavailable", "ok", "ok"]);
  assert.match(result.commands[1].reason, /tsx/);
});

test("marks dirty evidence as working-tree evidence instead of claiming clean HEAD", async (t) => {
  const required = await fixture({ t });
  const dirty = " M apps/website/src/features/site-backup/backup-service.ts\n";
  const { runCommand } = recordingRunner({ dirty });
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 0);
  assert.equal(result.source.state, "working-tree");
  assert.equal(result.source.before.status, dirty);
});

test("flags a changed HEAD during capture while preserving completed evidence", async (t) => {
  const required = await fixture({ t });
  const { runCommand } = recordingRunner({ changed: true });
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 1);
  assert.equal(result.source.state, "changed");
  assert.equal(result.source.before.head, SHA);
  assert.equal(result.source.after.head, "b".repeat(40));
  assert.ok(result.commands.every(({ status }) => status === "ok"));
});

test("a command launch exception becomes a captured failure and does not abort later commands", async (t) => {
  const required = await fixture({ t });
  const { runCommand } = recordingRunner({ failure: "metrics", throws: true });
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 1);
  assert.equal(result.commands[0].status, "failed");
  assert.match(await readFile(path.join(required.outputDir, result.commands[0].stderrFile), "utf8"), /fixture command could not start/);
  assert.ok(result.commands.slice(1).every(({ status }) => status === "ok"));
});

test("provenance failure cannot be reported as clean source evidence", async (t) => {
  const required = await fixture({ t });
  const recording = recordingRunner({});
  const runCommand = (request, _optional = {}) => request.command === "git"
    ? { exitCode: 128, stdout: "", stderr: "fixture: not a repository\n" }
    : recording.runCommand(request);
  const result = await captureTovuArchitectureEvidence(required, { runCommand });
  assert.equal(result.exitCode, 1);
  assert.equal(result.source.state, "unavailable");
  assert.ok(result.commands.every(({ status }) => status === "ok"), "tool evidence is still useful when provenance fails");
  assert.match(await readFile(path.join(required.outputDir, "before-head.stderr.txt"), "utf8"), /not a repository/);
});

test("refuses to overwrite an existing evidence directory before running commands", async (t) => {
  const required = await fixture({ t });
  await mkdir(required.outputDir);
  const sentinel = path.join(required.outputDir, "manifest.json");
  await writeFile(sentinel, "previous evidence");
  const { calls, runCommand } = recordingRunner({});
  await assert.rejects(captureTovuArchitectureEvidence(required, { runCommand }), /evidence directory already exists/i);
  assert.equal(await readFile(sentinel, "utf8"), "previous evidence");
  assert.deepEqual(calls, []);
  await access(sentinel);
});
