import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { listServerTestFiles } from "./list-server-test-files.js";

const directory = "development/coverage";

function coverageArguments({ tier }: { tier: "unit" | "integration" }, _options = {}): string[] {
  const lcov = `${directory}/lcov.${tier}.info`;
  const tap = `${directory}/test-results.${tier}.tap`;
  mkdirSync(directory, { recursive: true });
  for (const path of [lcov, tap]) rmSync(path, { force: true });
  return [
    "--experimental-test-coverage", "--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**",
    "--test-reporter=lcov", `--test-reporter-destination=${lcov}`,
    "--test-reporter=tap", `--test-reporter-destination=${tap}`,
    "--test-reporter=dot", "--test-reporter-destination=stdout",
  ];
}

function run({ tier }: { tier: "unit" | "integration" }, _options = {}): number {
  const files = listServerTestFiles(tier);
  if (!files.length) throw new Error(`No route tests in the ${tier} tier`);
  const { TEST_CONCURRENCY, TEST_SHARD, ROUTE_V8_COVERAGE } = process.env;
  const args = [...process.execArgv, "--import", "./development/test-support/composed-bundle-env.ts",
    "--test", "--experimental-test-module-mocks", ...coverageArguments({ tier })];
  if (TEST_CONCURRENCY) args.push(`--test-concurrency=${TEST_CONCURRENCY}`);
  if (TEST_SHARD) args.push(`--test-shard=${TEST_SHARD}`);
  // Applying the raw output directory here keeps npm and the discovery process out of the report.
  const env = { ...process.env };
  if (ROUTE_V8_COVERAGE) env.NODE_V8_COVERAGE = ROUTE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [...args, "--", ...files], { env, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const tier = process.argv[2];
if (tier !== "unit" && tier !== "integration") throw new Error("Expected route coverage tier: unit or integration");
process.exitCode = run({ tier });
