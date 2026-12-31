import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const sourceEntry = path.resolve(import.meta.dirname, "../../main.ts");
const compiledEntry = path.resolve(import.meta.dirname, "../../../../../../dist/src/cli/main.js");
/**
 * Resolved to an absolute path (not the bare specifier "tsx") so every spawn below still finds
 * the loader when a test spawns the CLI with a `cwd` outside this repo — `node --import tsx`
 * resolves a bare specifier relative to the CHILD's cwd, which fails (`ERR_MODULE_NOT_FOUND`)
 * once cwd has no `node_modules/tsx` above it. This only matters for this dev/test-mode
 * invocation; the real distributed `tovu` binary is plain compiled JS with no loader at all.
 *
 * `adopt-command.integration.test.ts` used to say: see `serve-command.integration.test.ts`'s
 * identical constant for why the loader is resolved to an absolute path rather than spawned as
 * the bare specifier "tsx". Both now share this one.
 */
const tsxLoader = createRequire(import.meta.url).resolve("tsx");

let testEntry: string | undefined;

// Emit once per test process. A private sibling of dist resolves the same dependencies and
// checkout content without reading stale output or colliding with another test's build.
function buildTestCli(): string {
  const root = path.resolve(import.meta.dirname, "../../../../../..");
  const output = mkdtempSync(path.join(root, ".cli-test-"));
  process.once("exit", () => rmSync(output, { recursive: true, force: true }));
  const require = createRequire(import.meta.url);
  const compiler = path.join(path.dirname(require.resolve("tsrs/package.json")), "bin/tsrs");
  // This is an emit only. The website and its tests have separate tsrs type checks.
  execFileSync(process.execPath, [compiler, "-p", "tsconfig.json", "--noCheck", "--outDir", output], { cwd: root });
  const { deriveDistImports } = require(path.join(root, "development/scripts/emit-dist-package-json.mjs"));
  const { imports } = require(path.join(root, "package.json"));
  const { compilerOptions } = require(path.join(root, "tsconfig.json"));
  writeFileSync(path.join(output, "package.json"), JSON.stringify({
    type: "module", imports: deriveDistImports(imports, compilerOptions.rootDir),
  }));
  // The migration journal is opened relative to its importing module.
  const journal = "src/platform/db/drizzle";
  cpSync(path.join(root, "apps/website", journal), path.join(output, journal), { recursive: true });
  return path.join(output, "src/cli/main.js");
}

export function cliLaunchArgs({ imports = [] }: { imports?: readonly string[] } = {}): string[] {
  // Source probes share module state with their preloads, and coverage must continue to map to source.
  if (imports.length > 0 || process.env.NODE_V8_COVERAGE) {
    return ["--import", tsxLoader, ...imports.flatMap((file) => ["--import", file]), sourceEntry];
  }
  // A fresh server build lets cloud runs exercise the packaged entry without compiling TS on every spawn.
  // The normal source suite remains independent of generated output, which may be absent or stale.
  if (process.env.TEST_CLI_COMPILED !== "1" && process.env.TEST_SERVE_COMPILED !== "1") {
    testEntry ??= buildTestCli();
    return [testEntry];
  }
  // An explicitly requested artifact must be exercised, even if a build step was missed.
  // Failing here keeps CI from silently falling back to source spawns.
  if (!existsSync(compiledEntry)) throw new Error("Build the server before running the compiled CLI integration tests.");
  return [compiledEntry];
}
