/**
 * Save the V8 profiles that can contribute to the route floor, including their source maps.
 * Usage: node --import tsx development/scripts/route-coverage-v8.mts compact <rawDir> <outputDir>
 * The coverage floor launches this module again as the only child of a fresh Node test runner.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

interface SourceMapEntry {
  data?: { sources?: string[] } | null;
}

interface V8Profile {
  result: { url: string; functions: unknown[] }[];
  "source-map-cache"?: Record<string, SourceMapEntry>;
}

function profileNames(dir: string): string[] {
  return readdirSync(dir).filter((name) => /^coverage-\d+-\d{13}-\d+\.json$/.test(name)).sort();
}

function compactProfile(profile: V8Profile, measuresUrl: (url: string) => boolean): V8Profile {
  const maps = profile["source-map-cache"] ?? {};
  const result = profile.result.filter(({ url }) =>
    measuresUrl(url) || maps[url]?.data?.sources?.some(measuresUrl)
  );
  const usedMaps = Object.fromEntries(result.filter(({ url }) => maps[url]).map(({ url }) => [url, maps[url]]));
  return { result, "source-map-cache": usedMaps };
}

export async function compactRouteCoverage(
  { input, output, repoRoot }: { input: string; output: string; repoRoot: string },
  _options = {},
): Promise<void> {
  const { isMeasurableRouteFile } = await import("./route-coverage-lib.js");
  const measuresUrl = (url: string) =>
    url.startsWith("file:") && isMeasurableRouteFile(path.relative(repoRoot, fileURLToPath(url)));
  mkdirSync(output, { recursive: true });
  let written = 0;
  for (const name of profileNames(input)) {
    const raw = JSON.parse(readFileSync(path.join(input, name), "utf8")) as V8Profile;
    const profile = compactProfile(raw, measuresUrl);
    if (profile.result.length === 0) continue;
    writeFileSync(path.join(output, name), JSON.stringify(profile));
    written++;
  }
  if (written === 0) throw new Error(`No route V8 coverage in ${input}`);
}

export function renderRouteCoverageUnion(
  { inputs, report, repoRoot }: { inputs: readonly string[]; report: string; repoRoot: string },
  _options = {},
): void {
  const env: NodeJS.ProcessEnv = { ...process.env, ROUTE_V8_INPUTS: JSON.stringify(inputs) };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  execFileSync(process.execPath, [
    "--import", import.meta.resolve("tsx"), "--test", "--experimental-test-coverage",
    // Same sentinel as the tier runs. Node's default otherwise drops real routes named test-*.ts.
    "--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**",
    "--test-reporter=lcov", `--test-reporter-destination=${report}`, fileURLToPath(import.meta.url),
  ], { cwd: repoRoot, env, stdio: "inherit" });
}

function stageProfiles(inputs: string[], output: string): void {
  let index = 0;
  for (const dir of inputs) {
    const files = profileNames(dir);
    if (files.length === 0) throw new Error(`No V8 coverage in ${dir}`);
    for (const name of files) {
      // Profile basenames can collide across runners. Give each a unique Node-recognized name.
      copyFileSync(path.join(dir, name), path.join(output, `coverage-${++index}-1000000000000-0.json`));
    }
  }
}

async function main(): Promise<void> {
  const [command, input, compactOutput] = process.argv.slice(2);
  if (command === "compact" && input && compactOutput) {
    const { REPO_ROOT } = await import("./route-coverage-lib.js");
    await compactRouteCoverage({ input, output: compactOutput, repoRoot: REPO_ROOT });
    return;
  }

  // Node sets this child process's coverage directory before it runs the staging script. It
  // collects these profiles and merges their ranges before assigning LCOV branch/function IDs.
  const { NODE_V8_COVERAGE, ROUTE_V8_INPUTS } = process.env;
  if (!NODE_V8_COVERAGE || !ROUTE_V8_INPUTS) {
    throw new Error("Expected 'compact <rawDir> <outputDir>' or a Node coverage runner with ROUTE_V8_INPUTS");
  }
  stageProfiles(JSON.parse(ROUTE_V8_INPUTS) as string[], NODE_V8_COVERAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
