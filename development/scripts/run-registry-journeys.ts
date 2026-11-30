import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRegistryPattern, selectRegistryStages, type RegistryStage } from "../e2e/support/registry-journey-policy.js";
import { parsePackagedBundleIdentity, type PackagedBundleIdentity } from "../e2e/support/packaged-desktop-evidence.js";

interface LaunchRequest { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }
interface LaunchResult { status: number | null; signal: string | null; error?: Error }
export type LaunchRegistryStage = (required: LaunchRequest, optional?: {}) => LaunchResult;
interface StageResult { stage: string; passed: boolean; exitCode: number | null; signal: string | null; evidence: string; problem?: string; bundle?: PackagedBundleIdentity }

function launchPlaywright({ command, args, cwd, env }: LaunchRequest, _optional = {}): LaunchResult {
  return spawnSync(command, args, { cwd, env, stdio: "inherit" });
}

function registryStageEnv({ env, stage, output }: { env: NodeJS.ProcessEnv; stage: RegistryStage; output: string }, _optional = {}) {
  const clean = { ...env };
  // Drop inherited targets, paid agents and foreign sites. Only the explicit packaged stage
  // restores the public app target; source stages always measure the checkout.
  for (const key of Object.keys(clean)) {
    if (key.startsWith("TOVU_E2E_ISOLATED_") || ["TOVU_E2E_ASSISTANT_AGENT", "TOVU_E2E_PACKAGED_APP",
      "TOVU_DESKTOP_E2E_APP", "TOVU_E2E_DESKTOP_APP"].includes(key)) delete clean[key];
  }
  return { ...clean, ...(stage.id === "packaged-desktop" ? { TOVU_DESKTOP_E2E_APP: env.TOVU_E2E_DESKTOP_APP } : {}),
    TOVU_E2E_REAL_SERVICES: "0", PLAYWRIGHT_FORCE_ASYNC_LOADER: "1",
    TOVU_E2E_REGISTRY_STAGE: stage.id, TOVU_E2E_REGISTRY_EVIDENCE: output,
    TOVU_E2E_REGISTRY_ARTIFACTS: path.join(path.dirname(output), stage.id) };
}

function stageArguments({ stage }: { stage: RegistryStage }, _optional = {}): string[] {
  const files = stage.files.map((file) => `(?:^|[/\\\\])${escapeRegistryPattern({ value: path.posix.basename(file) })}$`);
  return ["node_modules/@playwright/test/cli.js", "test", `--config=${stage.config}`, "--retries=0", "--forbid-only",
    ...stage.projects.flatMap((project) => ["--project", project]), ...files,
    ...(stage.title ? ["--grep", `${escapeRegistryPattern({ value: stage.title })}$`] : [])];
}

function readStageEvidence({ output, stage }: { output: string; stage: RegistryStage }, _optional = {}): { problem?: string; bundle?: PackagedBundleIdentity } {
  try {
    const evidence = JSON.parse(readFileSync(output, "utf8")) as { stage?: string; passed?: boolean; bundle?: unknown };
    if (evidence?.stage !== stage.id || evidence.passed !== true) return { problem: "Journey evidence did not certify this stage; inspect its missing files and incomplete tests." };
    if (stage.id !== "packaged-desktop") return {};
    const bundle = parsePackagedBundleIdentity({ value: evidence.bundle });
    return bundle ? { bundle } : { problem: "Packaged journey evidence has no valid bundle identity; inspect global setup and the downloaded Tovu.app." };
  } catch {
    return { problem: "Playwright did not produce readable journey evidence for this stage; inspect its setup and reporter output." };
  }
}

function executeRegistryStage(
  { root, env, stage, outputDir }: { root: string; env: NodeJS.ProcessEnv; stage: RegistryStage; outputDir: string },
  { launch }: { launch: LaunchRegistryStage },
): StageResult {
  const evidence = `${stage.id}.json`;
  const output = path.join(outputDir, evidence);
  let result: LaunchResult;
  try {
    result = launch({ command: process.execPath, args: stageArguments({ stage }), cwd: root,
      env: registryStageEnv({ env, stage, output }) });
  } catch {
    return { stage: stage.id, passed: false, exitCode: null, signal: null, evidence,
      problem: "Playwright could not start this registry stage; no journey execution was certified." };
  }
  const details = result.error ? { problem: "Playwright could not start this registry stage; check the Node and Playwright installation." }
    : readStageEvidence({ output, stage });
  return { stage: stage.id, passed: result.status === 0 && !result.signal && !details.problem,
    exitCode: result.status, signal: result.signal, evidence, ...details };
}

export function runRegistryJourneys(
  { root, target, env }: { root: string; target: string; env: NodeJS.ProcessEnv },
  { launch = launchPlaywright }: { launch?: LaunchRegistryStage } = {},
) {
  const selected = selectRegistryStages({ target });
  if (target === "packaged-desktop" && !env.TOVU_E2E_DESKTOP_APP?.trim()) {
    throw new Error("Packaged registry: Set TOVU_E2E_DESKTOP_APP to the downloaded Tovu.app or its executable; source fallback is refused.");
  }
  // This is runtime output created below; only development is required in a fresh checkout.
  const base = path.join(root, "development", "test-results", "registry-gates");
  mkdirSync(base, { recursive: true });
  // A previous report must never certify a new invocation, including one that fails before setup.
  const outputDir = mkdtempSync(path.join(base, "run-"));
  const stages = selected.map((stage) => executeRegistryStage({ root, env, stage, outputDir }, { launch }));
  const summary = { passed: stages.every(({ passed }) => passed), revision: env.GITHUB_SHA ?? null,
    recordedAt: new Date().toISOString(), runtime: { node: process.version, platform: process.platform, arch: process.arch }, stages };
  writeFileSync(path.join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  return { ...summary, outputDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error("Registry journeys accept one target: all, web, desktop or packaged-desktop; Playwright filters are not accepted.");
  const result = runRegistryJourneys({ root: path.resolve(import.meta.dirname, "../.."),
    target: process.argv[2] ?? "all", env: process.env });
  console.log(`Registry journeys ${result.passed ? "passed" : "failed"}. Evidence: ${path.relative(process.cwd(), result.outputDir)}`);
  process.exitCode = result.passed ? 0 : 1;
}
