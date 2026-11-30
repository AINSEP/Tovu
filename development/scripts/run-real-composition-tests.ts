import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { COMPOSITION_DOMAINS, selectCompositionFiles, type CompositionDomain } from "./real-composition-registry.js";

export type ExecuteTests = (required: { command: string; args: string[]; cwd: string }, optional?: Record<string, never>) => Promise<{
  exitCode: number | null; signal: NodeJS.Signals | null;
}>;

interface CompositionResult {
  domain: CompositionDomain;
  status: "running" | "passed" | "failed";
  files: string[];
  startedAt: string;
  finishedAt?: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  tests: number;
  error?: string;
}

function executeNodeTests({ command, args, cwd }: Parameters<ExecuteTests>[0], _optional = {}): ReturnType<ExecuteTests> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, stdio: "inherit", env: { ...process.env, TSX_TSCONFIG_PATH: "apps/site-chat/tsconfig.json" },
    });
    child.once("error", reject);
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
  });
}

/** A zero exit alone can describe an empty, skipped or incomplete run; require final TAP totals. */
function readTapEvidence({ tapFile }: { tapFile: string }, _optional = {}): { tests: number; complete: boolean } {
  const tap = fs.existsSync(tapFile) ? fs.readFileSync(tapFile, "utf8") : "";
  const totals = new Map<string, number>([...tap.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)]
    .map(match => [match[1], Number(match[2])] as const));
  const tests = totals.get("tests") ?? 0;
  return { tests, complete: tests > 0 && totals.get("pass") === tests &&
    ["fail", "cancelled", "skipped", "todo"].every(key => totals.get(key) === 0) };
}

/** Keep a fresh manifest even on interruption; only a completed child with full TAP can pass. */
export async function runCompositionDomain(
  { repoRoot, domain }: { repoRoot: string; domain: CompositionDomain },
  { execute = executeNodeTests }: { execute?: ExecuteTests } = {},
): Promise<CompositionResult> {
  if (!COMPOSITION_DOMAINS.includes(domain)) throw new Error(`Unknown composition domain: ${domain}. Choose ${COMPOSITION_DOMAINS.join(", ")} or all.`);
  const outputDir = path.join(repoRoot, "test-results/real-composition", domain);
  const tapFile = path.join(outputDir, "tests.tap");
  const manifest = path.join(outputDir, "result.json");
  fs.mkdirSync(outputDir, { recursive: true });
  fs.rmSync(tapFile, { force: true });
  const result: CompositionResult = { domain, status: "running", files: [], startedAt: new Date().toISOString(), exitCode: null, signal: null, tests: 0 };
  fs.writeFileSync(manifest, JSON.stringify(result, null, 2) + "\n");
  let stage = "registry validation";
  try {
    result.files = selectCompositionFiles({ repoRoot, domain });
    fs.writeFileSync(manifest, JSON.stringify(result, null, 2) + "\n");
    const args = ["--import", "tsx", "--import", "./development/test-support/composed-bundle-env.ts", "--test",
      "--test-concurrency=1", "--test-timeout=1200000", "--test-reporter=tap", `--test-reporter-destination=${tapFile}`,
      "--test-reporter=spec", "--test-reporter-destination=stdout", ...result.files];
    stage = "Node launch";
    Object.assign(result, await execute({ command: process.execPath, args, cwd: repoRoot }));
    stage = "TAP reading";
    const evidence = readTapEvidence({ tapFile });
    result.tests = evidence.tests;
    result.status = result.exitCode === 0 && result.signal === null && evidence.complete ? "passed" : "failed";
    if (result.status === "failed") result.error = "Composition tests failed or TAP is incomplete; inspect tests.tap and the cloud process log.";
  } catch (error) {
    result.status = "failed";
    const detail = error instanceof Error ? error.message.replaceAll(repoRoot, ".") : "no error details were supplied";
    result.error = `Website composition ${stage} failed (${domain}): ${detail}`;
  }
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(manifest, JSON.stringify(result, null, 2) + "\n");
  return result;
}

async function main({ args }: { args: string[] }, _optional = {}): Promise<void> {
  const [domain, option, ...extra] = args;
  if (!domain || (option !== undefined && option !== "--list") || extra.length > 0) {
    throw new Error("Usage: node --import tsx development/scripts/run-real-composition-tests.ts <domain|all> [--list]");
  }
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  if (option === "--list") { console.log(selectCompositionFiles({ repoRoot, domain }).join("\n")); return; }
  const domains = domain === "all" ? COMPOSITION_DOMAINS : [domain as CompositionDomain];
  for (const selected of domains) {
    console.log(`Running website composition domain: ${selected}`);
    const result = await runCompositionDomain({ repoRoot, domain: selected });
    console.log(`${selected}: ${result.status}; ${result.tests} tests; test-results/real-composition/${selected}/result.json`);
    if (result.error) console.error(result.error);
    if (result.status !== "passed") process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main({ args: process.argv.slice(2) }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
