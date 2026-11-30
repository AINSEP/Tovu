/**
 * Capture Tovu's existing architecture evidence without installing tools or changing a guard.
 * Usage: node development/scripts/capture-architecture-evidence.mjs [new-output-directory]
 * Default: ADS-memory/.local-artifacts/metrics/architecture-<timestamp>-<unique-id>/
 * Exit 1 means incomplete/failed evidence or changed source; all completed output is retained.
 * This is Tovu command wiring, not a second graph analyser. See CODEX-REPORT.md for cloud checks.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Other metric families are separate slices. In particular, do not let npx --yes fetch optional
// jscpd/type-coverage tools, or turn untriaged Knip output into a deletion queue during this run.
const SKIP_METRICS = "complexity,cognitive_complexity,duplication,type_safety,dead_code,coverage";
const SOURCE_PATHS = ["apps/website/src", "development/scripts", ".dependency-cruiser.mjs", "tsconfig.json", "package.json", "package-lock.json"];

function runLocalCommand({ command, args, cwd, env }, _optional = {}) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: "utf8", timeout: 60 * 60 * 1000, maxBuffer: 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    exitCode: result.status,
    stdout: result.stdout ?? "",
    stderr: `${result.stderr ?? ""}${result.error ? `\nCommand could not finish: ${result.error.message}\n` : ""}${result.signal ? `\nCommand ended on signal ${result.signal}\n` : ""}`,
  };
}

async function inspectTools({ repoRoot }, _optional = {}) {
  const tools = [];
  for (const name of ["depcruise", "tsx"]) {
    const binary = path.join(repoRoot, "node_modules/.bin", name);
    try {
      await access(binary, constants.X_OK);
      tools.push({ name, path: binary, available: true });
    } catch (error) {
      tools.push({ name, path: binary, available: false, reason: `Required local tool ${name} is unavailable (${error.code}). Run normal repository setup before capturing this evidence.` });
    }
  }
  return tools;
}

async function recordCommand({ spec, context }, _optional = {}) {
  const { runCommand, repoRoot, outputDir, env } = context;
  let result = { exitCode: null, stdout: "", stderr: spec.reason ?? "" };
  if (!spec.reason) {
    try {
      result = await runCommand({ command: spec.command, args: spec.args, cwd: repoRoot, env });
    } catch (error) {
      result = { exitCode: null, stdout: "", stderr: `Command could not start: ${error.message}\n` };
    }
  }
  const stdoutFile = `${spec.name}.stdout.txt`;
  const stderrFile = `${spec.name}.stderr.txt`;
  await writeFile(path.join(outputDir, stdoutFile), result.stdout);
  await writeFile(path.join(outputDir, stderrFile), result.stderr);
  return {
    record: {
      name: spec.name, command: spec.command, args: spec.args,
      ...(spec.reason ? { reason: spec.reason } : {}),
      exitCode: result.exitCode, status: spec.reason ? "unavailable" : result.exitCode === 0 ? "ok" : "failed",
      stdoutFile, stderrFile,
    },
    stdout: result.stdout,
  };
}

function unavailableMeasurements({ rows }, _optional = {}) {
  const unavailable = [];
  for (const name of ["coupling", "blast_radius", "circular_dependencies", "api_surface"]) {
    const row = rows.find((item) => item?.name === name);
    if (row?.available !== true) unavailable.push(`${name}: ${row?.reason || "required measurement missing"}`);
  }
  return unavailable;
}

async function validateMetricReport({ record, outputDir }, _optional = {}) {
  if (record.name !== "metrics" || record.status !== "ok") return record;
  try {
    const directory = path.join(outputDir, "metrics");
    const reports = (await readdir(directory)).filter((name) => name.endsWith("-code-metrics.json"));
    if (reports.length !== 1) throw new Error(`Expected one metrics report, found ${reports.length}.`);
    const reportFile = path.join("metrics", reports[0]);
    const rows = JSON.parse(await readFile(path.join(outputDir, reportFile), "utf8"));
    if (!Array.isArray(rows)) throw new Error("The metrics report must contain an array of metric rows.");
    const unavailable = unavailableMeasurements({ rows });
    return unavailable.length
      ? { ...record, reportFile, status: "unavailable", reason: `Required metrics report measurements are unavailable: ${unavailable.join("; ")}` }
      : { ...record, reportFile };
  } catch (error) {
    return { ...record, status: "unavailable", reason: `Required metrics report could not be read: ${error.message}` };
  }
}

async function captureSource({ phase, context }, _optional = {}) {
  const specs = [
    { key: "head", args: ["rev-parse", "HEAD"] },
    { key: "branch", args: ["rev-parse", "--abbrev-ref", "HEAD"] },
    { key: "status", args: ["status", "--porcelain=v1", "--untracked-files=normal", "--", ...SOURCE_PATHS] },
  ];
  const source = {};
  let available = true;
  for (const { key, args } of specs) {
    const result = await recordCommand({ spec: { name: `${phase}-${key}`, command: "git", args }, context });
    source[key] = key === "status" ? result.stdout : result.stdout.trim();
    available = available && result.record.status === "ok";
  }
  return { ...source, available };
}

function planCommands({ outputDir, tools }, _optional = {}) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const depcruise = byName.get("depcruise");
  const tsx = byName.get("tsx");
  const graphArgs = ["apps/website/src", "--no-config", "--ts-config", "tsconfig.json", "--do-not-follow", "node_modules", "--output-type", "json"];
  return [
    { name: "metrics", command: "python3", args: ["development/scripts/code-metrics.py", "--target", "apps/website/src", "--skip", SKIP_METRICS, "--out", path.join(outputDir, "metrics")], reason: depcruise.reason },
    { name: "architecture", command: tsx.path, args: ["development/scripts/check-architecture.ts", "--list"], reason: depcruise.reason ?? tsx.reason },
    { name: "graph-all", command: depcruise.path, args: [...graphArgs, "--ts-pre-compilation-deps"], reason: depcruise.reason },
    { name: "graph-runtime", command: depcruise.path, args: graphArgs, reason: depcruise.reason },
  ];
}

function sourceState({ before, after }, _optional = {}) {
  if (!before.available || !after.available) return "unavailable";
  if (before.head !== after.head || before.branch !== after.branch || before.status !== after.status) return "changed";
  return before.status ? "working-tree" : "clean";
}

async function createOutputDirectory({ outputDir }, _optional = {}) {
  await mkdir(path.dirname(outputDir), { recursive: true });
  try {
    await mkdir(outputDir);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Evidence directory already exists: ${outputDir}. Choose a new directory to preserve the previous capture.`);
    throw error;
  }
}

export async function captureTovuArchitectureEvidence({ repoRoot, outputDir }, { runCommand = runLocalCommand } = {}) {
  repoRoot = path.resolve(repoRoot);
  outputDir = path.resolve(outputDir);
  await createOutputDirectory({ outputDir });
  // The metrics/checker internals use npx. Require local binaries first and disable network
  // resolution as a second guard, so an evidence run never silently installs measurement tools.
  const env = {
    ...process.env, NPM_CONFIG_OFFLINE: "true", NPM_CONFIG_YES: "false",
    npm_config_offline: "true", npm_config_yes: "false",
    PATH: `${path.join(repoRoot, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`,
  };
  const context = { repoRoot, outputDir, runCommand, env };
  const before = await captureSource({ phase: "before", context });
  const tools = await inspectTools({ repoRoot });
  const commands = [];
  for (const spec of planCommands({ outputDir, tools })) {
    const { record } = await recordCommand({ spec, context });
    commands.push(await validateMetricReport({ record, outputDir }));
  }
  const after = await captureSource({ phase: "after", context });
  const state = sourceState({ before, after });
  const manifest = {
    schemaVersion: 1, capturedAt: new Date().toISOString(), target: "apps/website/src", repoRoot,
    source: { state, before, after }, tools, commands,
    exitCode: commands.some(({ status }) => status !== "ok") || ["changed", "unavailable"].includes(state) ? 1 : 0,
    caveats: [
      "Raw graphs follow the architecture checker's no-config cruises; they include tests. The checker's listing filters tests for production metrics.",
      "Metrics-runner graph configuration differs from the architecture checker's graphs; compare like-for-like measurements only.",
      "A stable dirty status is working-tree evidence only; before/after status cannot detect edits that leave the same porcelain status.",
      "Complexity, duplication, type safety, Knip and coverage are deliberately excluded from this structural capture.",
      "Required structural measurements are checked in the metrics JSON. Other skipped or unavailable metrics remain listed there with their reasons.",
    ],
  };
  await writeFile(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function main(_required, _optional = {}) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((arg) => arg.startsWith("--"))) throw new Error("Architecture capture expects at most one new output directory. Usage: node development/scripts/capture-architecture-evidence.mjs [new-output-directory]");
  const directory = args[0] ?? `ADS-memory/.local-artifacts/metrics/architecture-${Date.now()}-${randomUUID()}`;
  const outputDir = path.resolve(REPO_ROOT, directory);
  const result = await captureTovuArchitectureEvidence({ repoRoot: REPO_ROOT, outputDir });
  console.log(`Architecture evidence: ${outputDir}/manifest.json (source: ${result.source.state}; exit: ${result.exitCode})`);
  process.exitCode = result.exitCode;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main({}).catch((error) => {
    console.error(`Architecture evidence was not captured: ${error.message}`);
    process.exitCode = 1;
  });
}
