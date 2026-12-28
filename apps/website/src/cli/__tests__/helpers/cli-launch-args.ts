import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const sourceEntry = path.resolve(import.meta.dirname, "../../main.ts");
const compiledEntry = path.resolve(import.meta.dirname, "../../../../../../dist/src/cli/main.js");
/**
 * Resolved to an absolute path so every spawn below still finds the loader when a test spawns
 * the CLI with a `cwd` outside this repo. `node --import tsx` resolves a bare specifier relative
 * to the child's cwd, which fails (`ERR_MODULE_NOT_FOUND`) once cwd has no `node_modules/tsx`
 * above it. This only matters for this dev/test-mode invocation. The distributed executable is
 * plain compiled JS with no loader at all.
 */
const tsxLoader = createRequire(import.meta.url).resolve("tsx");

export function cliLaunchArgs({ imports = [] }: { imports?: readonly string[] } = {}): string[] {
  // Source probes share module state with their preloads, and coverage must continue to map to source.
  if (imports.length > 0 || process.env.NODE_V8_COVERAGE) {
    return ["--import", tsxLoader, ...imports.flatMap((file) => ["--import", file]), sourceEntry];
  }
  // A fresh server build lets cloud runs exercise the packaged entry without compiling TS on every spawn.
  // The normal source suite remains independent of generated output, which may be absent or stale.
  if (process.env.TEST_CLI_COMPILED !== "1" && process.env.TEST_SERVE_COMPILED !== "1") {
    return ["--import", tsxLoader, sourceEntry];
  }
  // An explicitly requested artifact must be exercised, even if a build step was missed.
  // Failing here keeps CI from silently falling back to source spawns.
  if (!existsSync(compiledEntry)) throw new Error("Build the server before running the compiled CLI integration tests.");
  return [compiledEntry];
}
