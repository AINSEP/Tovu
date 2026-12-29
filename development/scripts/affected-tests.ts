/** Print a test plan only. The executors live in test-branch.yml. */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { discoverTests, scanModule, type Alias, type ModuleScan } from "./coverage-changed-discovery.js";

const repo = path.resolve(import.meta.dirname, "../..");
// Only include files that npm test would run, including its explicit .mjs exceptions.
const { scripts } = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as { scripts: { test: string } };
export const rootGlobs = [...scripts.test.matchAll(/"([^"]+\.test\.(?:ts|mjs))"/g)].map((match) => match[1]);
const testFile = /\.(?:test|spec)\.(?:tsx?|mjs)$/;
const docs = /^(?:README\.md|development\/(?:docs|plans|reports)\/.+\.md)$/;
const source = /^apps\/(?:website\/src\/features|admin\/src|site-chat\/src|desktop\/src)\/.+\.tsx?$/;
const shared = /(?:^|\/)(?:__tests__|test-support|__fixtures__|shared|core)\/|(?:^|[./-])(?:config|setup|globalSetup|globalTeardown|test-setup|jini-version|bundled-catalog|d)\.tsx?$/i;

const ROOT_SHARDS = 32;
const ADMIN_SHARDS = 8;

function shards(count: number) {
  return Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);
}

function full(reason: string) {
  return { full: true, reason, root: [], admin: [], rootShards: shards(ROOT_SHARDS), adminShards: shards(ADMIN_SHARDS), desktop: true, journeys: true, routeCoverage: true };
}

function empty() {
  return {
    full: false, reason: "No affected tests", root: [] as string[], admin: [] as string[],
    rootShards: shards(0), adminShards: shards(0), desktop: false, journeys: false, routeCoverage: false,
  };
}

function suite(file: string) {
  if (/^apps\/admin\/src\/.+\.(?:test|spec)\.tsx?$/.test(file)) return "admin";
  if (/^apps\/desktop\/src\/.+\.test\.tsx?$/.test(file)) return "desktop";
  if (rootGlobs.some((glob) => path.posix.matchesGlob(file, glob))) return "root";
  return undefined;
}

/** The coverage tool ranks nearby tests too. Require an actual importing test before narrowing. */
export function buildPlan(changed: string[], inventory: string[], read: (file: string) => string) {
  const files = changed.filter((file) => !docs.test(file));
  if (!files.length) return empty();
  const tracked = new Set(inventory);
  const tests = new Set<string>();
  const sources: string[] = [];
  for (const file of files) {
    if (!tracked.has(file)) return full("Deleted or renamed file");
    if (testFile.test(file) && suite(file)) tests.add(file);
    else if (source.test(file) && !shared.test(file)) sources.push(file);
    else return full("Shared input or unknown path");
  }
  if (sources.length > 80) return full("Large change");
  if (sources.length) {
    const graph = selectImporters(sources, inventory, read);
    if (!graph) return full("Uncertain or broad dependencies");
    for (const test of graph) tests.add(test);
  }

  const plan = { ...empty(), reason: "Changed, nearby and importing tests" };
  for (const file of [...tests].sort()) {
    const runner = suite(file);
    if (!runner || /[\r\n*?[\]\\]/.test(file)) return full("Test needs its normal suite runner");
    if (runner === "desktop") plan.desktop = true; // Desktop has two different loader passes.
    else plan[runner].push(file);
  }
  // Leave room for JSON indentation under Linux's per-environment-variable limit.
  if (Buffer.byteLength(JSON.stringify(plan, null, 2)) > 100_000) return full("Large test selection");
  // Keep larger targeted plans close to the file counts of the full-suite shards.
  plan.rootShards = shards(Math.min(ROOT_SHARDS, Math.ceil(plan.root.length / 48)));
  plan.adminShards = shards(Math.min(ADMIN_SHARDS, Math.ceil(plan.admin.length / 64)));
  // Keep the route gate on changes to its own scripts even when the rest of the plan is targeted.
  plan.routeCoverage = files.some(file => file.startsWith("development/scripts/"));
  // Browser smoke tests exercise the live app across HTTP, outside the import graph.
  plan.journeys = sources.some((file) => !file.startsWith("apps/desktop/"));
  return plan;
}

export function isServerTest(file: string) {
  return file.startsWith("apps/website/src/server/") && file.endsWith(".test.ts");
}

/** Route coverage owns server test verdicts and needs both complete tiers for its gates. */
export function partitionBranchTests(plan: ReturnType<typeof buildPlan>) {
  const root = plan.root.filter(file => !isServerTest(file));
  return {
    ...plan,
    root,
    routeCoverage: plan.routeCoverage || root.length < plan.root.length,
    compiledCli: plan.full || root.some(file => file.startsWith("apps/website/src/cli/__tests__/integration/")),
    rootShards: plan.full ? plan.rootShards : shards(Math.min(ROOT_SHARDS, Math.ceil(root.length / 48))),
  };
}

function selectImporters(sources: string[], inventory: string[], read: (file: string) => string) {
  const modules = new Map<string, ModuleScan>();
  for (const file of inventory) {
    if (!/^(apps|packages|content|development\/(scripts|eslint-rules|test-support|e2e|evals))\/.*\.[cm]?[jt]sx?$/.test(file)) continue;
    modules.set(file, scanModule({ file, source: read(file) }));
  }
  const { paths } = JSON.parse(read("apps/admin/tsconfig.json")).compilerOptions;
  const aliases: Alias[] = Object.entries<string[]>(paths).map(([pattern, targets]) => ({
    pattern, targets: targets.map((target) => path.posix.join("apps/admin", target)),
  }));
  const graph = discoverTests({ changed: sources, modules }, { aliases });
  if (sources.some((file) => !graph.importingByFile.get(file)?.some(suite))) return;
  // byFile includes every candidate, even those beyond the coverage report's display cap.
  return [...graph.byFile.values()].flat().filter(suite);
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

export function planChanges(base: string, github = false) {
  if (!base) return full("Full run requested");
  try {
    const commit = git("rev-parse", "--verify", "--end-of-options", base + "^{commit}").trim();
    const ancestor = git("merge-base", commit, "HEAD").trim();
    // Include local edits in previews. In CI compare commits, ignoring install outputs.
    const diff = git("diff", "--no-renames", "--name-only", "-z", ancestor, ...(github ? ["HEAD"] : []), "--");
    const added = github ? "" : git("ls-files", "--others", "--exclude-standard", "-z");
    const inventory = (git("ls-files", "--cached", "-z") + added).split("\0").filter(Boolean);
    const changed = (diff + added).split("\0").filter(Boolean);
    if (changed.some((file) => !existsSync(path.join(repo, file)))) return full("Deleted or renamed file");
    return buildPlan(changed, inventory, (file) => readFileSync(path.join(repo, file), "utf8"));
  } catch (error) {
    console.warn("Could not determine affected tests.", error);
    return full("Comparison or dependency scan failed");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { base: { type: "string" }, github: { type: "boolean" } } });
  const plan = partitionBranchTests(planChanges(values.base ?? process.env.BASE_REF ?? "origin/main", values.github));
  if (values.github) {
    if (!process.env.GITHUB_OUTPUT) throw new Error("Run without --github to print the plan.");
    appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(plan)}\n`);
  }
  console.log(JSON.stringify(plan, null, 2));
}
