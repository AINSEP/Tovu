import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const sourceEntry = path.resolve(import.meta.dirname, "../../main.ts");
const compiledEntry = path.resolve(import.meta.dirname, "../../../../../../dist/src/cli/main.js");
// Node resolves a bare loader specifier from the child working directory, which may be outside
// the checkout. Source-mode tests need this loader. The packaged CLI runs compiled JavaScript.
const tsxLoader = createRequire(import.meta.url).resolve("tsx");

export function cliLaunchArgs({ imports = [] }: { imports?: readonly string[] } = {}): string[] {
  // Source probes share module state with their preloads, and coverage must continue to map to source.
  if (imports.length > 0 || process.env.NODE_V8_COVERAGE) {
    return ["--import", tsxLoader, ...imports.flatMap((file) => ["--import", file]), sourceEntry];
  }
  // A single fresh build is shared by every normal CLI spawn in the test job.
  if (process.env.TEST_CLI_COMPILED !== "1" && process.env.TEST_SERVE_COMPILED !== "1") {
    return ["--import", tsxLoader, sourceEntry];
  }
  // Fail explicitly if the requested build is missing, so CI cannot silently regress to source spawns.
  if (!existsSync(compiledEntry)) throw new Error("Build the server before running the compiled CLI integration tests.");
  return [compiledEntry];
}
