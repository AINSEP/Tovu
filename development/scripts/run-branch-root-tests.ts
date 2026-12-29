/** Run the root suite outside src/server, whose verdicts come from route coverage in branch CI. */
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { isServerTest, rootGlobs } from "./affected-tests.js";

const { FULL, FILES, TEST_CONCURRENCY, TEST_SHARD } = process.env;
const files = FULL === "true"
  ? [...new Set(rootGlobs.flatMap(pattern => globSync(pattern)))].filter(file => !isServerTest(file))
  : JSON.parse(FILES ?? "[]") as string[];

if (!files.length || files.some(isServerTest)) throw new Error("Expected only non-server root test files");
const args = [...process.execArgv, "--import", "./development/test-support/composed-bundle-env.ts",
  "--test", "--experimental-test-module-mocks"];
if (TEST_CONCURRENCY) args.push(`--test-concurrency=${TEST_CONCURRENCY}`);
if (TEST_SHARD) args.push(`--test-shard=${TEST_SHARD}`);
const result = spawnSync(process.execPath, [...args, "--", ...files], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
