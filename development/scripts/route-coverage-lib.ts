/**
 * Shared lcov-parsing helpers for the `src/server/routes/**` coverage gates
 * (`check-route-coverage-floor.ts`, `check-route-coverage-diff.ts`).
 *
 * The tiered server test runs write `development/coverage/lcov.unit.info` and `lcov.integration.info`
 * for the diff gate. The floor merges the same two reports (`mergeRouteTiers`). Per the 2026-08-16 coverage audit's §3, node:test writes LCOV even when a test fails,
 * so the failure baseline can handle test results alongside the coverage gates.
 *
 * ## The trap this file works around
 *
 * Node's `--experimental-test-coverage` silently EXCLUDES from its report any file whose name
 * matches its own built-in test-file-discovery glob (patterns like `test-*.{js,cjs,mjs,ts}`) — even
 * when that file is application code, not a test, and even when `--test-coverage-include` is given
 * an explicit glob that matches it (verified 2026-08-16: an explicit include glob for the exact
 * directory still produced no row for the two files below). Passing an explicit
 * `--test-coverage-exclude` REPLACES that default silently rather than adding to it, which is why
 * `test:cov` in package.json now passes one (a sentinel pattern that matches nothing real in this
 * repo). Verified 2026-08-16: without that override, `src/server/routes/admin/assistant/
 * test-agent.ts` and `test-connection.ts` never appear in the lcov output AT ALL, regardless of how
 * well tested they are — the original 2026-08-16 audit's "no lcov record — never loaded" finding for
 * `test-connection.ts` specifically was measuring this Node behavior, not the file's real test
 * coverage (it has 8 passing tests hitting its exact registered route). Any FUTURE route file whose
 * name happens to start with `test-` would hit the same silent blind spot if this sentinel exclude
 * were ever removed from `test:cov`.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { analyzeSource } from "./coverage-all-files.js";
import {
  isIntegrationTestFile as isSharedIntegrationTestFile,
  loadLcov as loadSharedLcov,
  type FileCoverage,
  type SourceReaderPort,
} from "@jini-ai/devops/checks/coverage";

import { readCompletedTap } from "./check-test-baseline.js";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const LCOV_PATH = path.join(REPO_ROOT, "development/coverage/lcov.info");
/** Produced by `npm run test:cov:server:unit` — every `*.test.ts` file EXCEPT the integration tier
 *  below (see `isIntegrationTestFile`). Read by `check-route-coverage-diff.ts`'s unit tier. */
export const LCOV_UNIT_PATH = path.join(REPO_ROOT, "development/coverage/lcov.unit.info");
/** Produced by `npm run test:cov:server:integration` — only files matching `isIntegrationTestFile`.
 *  Read by `check-route-coverage-diff.ts`'s integration tier. */
export const LCOV_INTEGRATION_PATH = path.join(REPO_ROOT, "development/coverage/lcov.integration.info");

/** A complete LCOV is insufficient when a shard did not finish writing its tests. */
export function requireCompletedRouteTaps({ directory, tier }: {
  directory: string;
  tier: string;
}, { shardCount }: { shardCount?: string | undefined } = {}): void {
  const name = `test-results.${tier}.tap`;
  if (shardCount === undefined) {
    readCompletedTap({ tapPath: path.join(directory, name) });
    return;
  }
  const total = Number(shardCount);
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error(`Invalid route coverage shard count: ${shardCount}`);
  }
  for (let shard = 1; shard <= total; shard++) {
    readCompletedTap({ tapPath: path.join(directory, "shards", `route-coverage-${tier}-${shard}`, name) });
  }
}

/** True for files either gate should evaluate: real `src/server/routes/**` source, excluding test
 *  files (co-located `__tests__/` dirs, `*.test.ts`, `*.spec.ts`) and this repo's established
 *  type-only convention files (`deps.ts` / `execution-deps.ts` / `types.ts` — the 2026-08-16 audit
 *  read three of these and confirmed every export is `export type`, so they can never produce a
 *  measurable line/branch/func number; all 17 of the audit's "zero coverage, non-issue" files match
 *  this exact basename set). A future type-only file under a different name would not be recognized
 *  by this heuristic and would need adding here, or it will read as a false failure on the diff gate.
 */
/** This repo's existing, established naming convention for the two test tiers (not invented here —
 *  see e.g. `src/server/__tests__/integration/boot-lifecycle-real-deps.integration.test.ts`): a test
 *  file is "integration" when its name ends `.integration.test.ts`, OR it lives under a
 *  `__tests__/integration/` directory (some integration suites are grouped that way without the
 *  filename suffix). Everything else ending `.test.ts` is "unit". Used both by the
 *  `test:cov:server:unit`/`test:cov:server:integration` npm scripts (which file list to hand
 *  `node --test`) and, implicitly, by which of `LCOV_UNIT_PATH`/`LCOV_INTEGRATION_PATH` a given
 *  test's coverage ends up in. */
export function isIntegrationTestFile(relPath: string): boolean {
  return isSharedIntegrationTestFile({ file: relPath, suffixes: [".integration.test.ts"], directories: ["__tests__/integration"] });
}

/** Repo-relative directory prefixes (trailing `/` kept, so a prefix can never accidentally match a
 *  sibling like `.../routes-legacy/`) whose `.ts` files this module treats as measurable route
 *  source. A single named list rather than inline `startsWith` calls chained by `||`, so the next
 *  subtree move only has to add or edit one entry here instead of every call site independently
 *  falling out of sync (see `check-route-coverage-diff.ts`'s `changedRouteFiles`, which reuses this
 *  same list for its git pathspec rather than keeping its own copy).
 *
 *  History, oldest first:
 *  - Phase 1 step 6 (src/server/ inbound/runtime split, 2026-08-28): admin routes moved from
 *    `src/server/routes/admin/**` to `src/server/inbound/admin-http/routes/**`. Both prefixes were
 *    recognized during the transition.
 *  - 2026-09-02: both prefixes repointed from `src/...` to `apps/website/src/...` — the apps/website
 *    restructure moved the tree but not these strings, so this function matched nothing and both
 *    route-coverage gates measured zero files. See `dead-path-sweep.test.ts`; this particular
 *    instance was invisible to that sweep because both literals end in `/` (its
 *    `trailing-separator` skip rule).
 *  - 2026-09-03: `src/server/routes/**` finished emptying out (down to the type-only `types.ts`,
 *    already excluded below) — the site/members/oauth/forms/etc. routes it used to hold moved into
 *    `src/server/inbound/public-http/routes/**`, a THIRD prefix that was never added here. Unlike
 *    the two instances above, this was not a broken/stale literal `dead-path-sweep.test.ts` could
 *    ever have flagged — the string was simply never written, so there was nothing dead to resolve.
 *    24 public-http route files sat unmeasured by both gates until this entry was added. */
export const MEASURABLE_ROUTE_PREFIXES: readonly string[] = [
  "apps/website/src/server/routes/",
  "apps/website/src/server/inbound/admin-http/routes/",
  "apps/website/src/server/inbound/public-http/routes/",
];

// Add new type-only naming conventions here so both gates verify their source.
const TYPE_ONLY_ROUTE_BASENAMES = new Set(["deps.ts", "execution-deps.ts", "types.ts", "credentials-deps.ts"]);

export type CoverageSourceReader = (required: { file: string }) => string;

/** Bind the existing AST classifier to this checkout's convention files. A basename is only a
 * hint: dependency adapters can contain executable code, and must stay in the denominator.
 * Missing source throws rather than silently exempting a file. O(source bytes) for convention files.
 */
export function hasRuntimeCoverageSource({ file }: { file: string }, {
  readSource = ({ file: sourceFile }) => readFileSync(path.resolve(REPO_ROOT, sourceFile), "utf8"),
}: { readSource?: CoverageSourceReader } = {}): boolean {
  if (!TYPE_ONLY_ROUTE_BASENAMES.has(path.basename(file))) return true;
  return !analyzeSource({ file, text: readSource({ file }) }).typeOnly;
}

/** True for files either gate should evaluate: source under the route prefixes above, excluding test
 *  files (co-located `__tests__/` dirs, `*.test.ts`, `*.spec.ts`) and files proven type-only under this repo's established
 *  convention basenames (`deps.ts` / `execution-deps.ts` / `types.ts` — the 2026-08-16 audit
 *  read three of these and confirmed every export is `export type`, so they can never produce a
 *  measurable line/branch/func number; all 17 of the audit's "zero coverage, non-issue" files match
 *  this exact basename set). Dependency adapters with runtime code stay measurable. A future type-only file under a different name would not be recognized
 *  by this heuristic and would need adding here, or it will read as a false failure on the diff gate.
 */
export function isMeasurableRouteFile({ relPath }: { relPath: string }, optional: { readSource?: CoverageSourceReader } = {}): boolean {
  const normalized = relPath.split(path.sep).join("/");
  const isRoutePath = MEASURABLE_ROUTE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
  if (!isRoutePath) return false;
  if (normalized.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.ts$/.test(normalized)) return false;
  return hasRuntimeCoverageSource({ file: normalized }, optional);
}

/** Reads one LCOV artifact; a missing file names the command that produces it. */
const lcovReader: SourceReaderPort = {
  readText: ({ path: lcovPath }) => {
    if (!existsSync(lcovPath)) {
      throw new Error(
        `${lcovPath} does not exist. Run \`npm run test:cov\` first — these gates only parse its output, they do not run tests themselves.`
      );
    }
    return readFileSync(lcovPath, "utf8");
  },
};

/** Parses every `SF:`/`end_of_record` block in the lcov file into a `FileCoverage` row, with no
 *  filtering — callers that want only route files should use `loadRouteCoverage()` below. */
export function loadLcov(lcovPath: string = LCOV_PATH): FileCoverage[] {
  return loadSharedLcov({ lcovPath, repoRoot: REPO_ROOT, reader: lcovReader });
}

export function loadRouteCoverage({ lcovPath = LCOV_PATH }: { lcovPath?: string } = {}, _optional = {}): FileCoverage[] {
  return loadLcov(lcovPath).filter((record) => isMeasurableRouteFile({ relPath: record.file }));
}

export function loadCompletedRouteCoverage({ lcovPath }: { lcovPath: string }, _options = {}): FileCoverage[] {
  const text = readFileSync(lcovPath, "utf8");
  if (!text.trimEnd().endsWith("\nend_of_record")) {
    throw new Error(`${lcovPath} is empty or unfinished (expected an LCOV end_of_record)`);
  }
  const reader: SourceReaderPort = { readText: () => text };
  const files = loadSharedLcov({ lcovPath, repoRoot: REPO_ROOT, reader });
  const routes = files.filter(({ file }) => isMeasurableRouteFile({ relPath: file }));
  if (!routes.some(({ lf }) => lf > 0)) throw new Error(`${lcovPath} contains no measurable route coverage`);
  return routes;
}

type Axis = { found: "brf" | "fnf"; hit: "brh" | "fnh" };

/** The row whose own counters show the larger share of this axis run; a tie takes the longer list. */
function betterRun(a: FileCoverage, b: FileCoverage, { found, hit }: Axis): FileCoverage {
  const share = (row: FileCoverage) => (row[found] === 0 ? 0 : row[hit] / row[found]);
  return share(b) - share(a) > 0 || (share(b) === share(a) && b[found] > a[found]) ? b : a;
}

function mergeRouteRows(a: FileCoverage, b: FileCoverage): FileCoverage {
  const lines = new Map(a.entries?.line);
  for (const [line, count] of b.entries?.line ?? []) lines.set(line, Math.max(lines.get(line) ?? 0, count));
  const branches = betterRun(a, b, { found: "brf", hit: "brh" });
  const funcs = betterRun(a, b, { found: "fnf", hit: "fnh" });
  return {
    file: a.file,
    lf: lines.size,
    lh: [...lines.values()].filter((count) => count > 0).length,
    brf: branches.brf,
    brh: branches.brh,
    fnf: funcs.fnf,
    fnh: funcs.fnh,
    entries: { line: lines, branch: new Map(), funcs: undefined },
  };
}

/**
 * One row per route file from the unit and integration reports, for the floor.
 *
 * Lines are unioned by number: a line either run executed is covered. Merging the runs inside Node
 * instead loses covered ranges (one run of both tiers read 89% lines where the two reports together
 * show 99%). Node lists a different set of branches and functions in each run, so those two cannot be
 * unioned; each file takes the figures of whichever run covered more of it, never a sum of both.
 */
export function mergeRouteTiers({ tiers }: { tiers: readonly (readonly FileCoverage[])[] }, _options = {}): FileCoverage[] {
  const byFile = new Map<string, FileCoverage>();
  for (const row of tiers.flat()) {
    const previous = byFile.get(row.file);
    byFile.set(row.file, previous ? mergeRouteRows(previous, row) : row);
  }
  return [...byFile.values()];
}
