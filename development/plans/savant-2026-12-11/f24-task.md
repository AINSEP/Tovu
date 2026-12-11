Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: judge and apply an architect's design for Tovu feature #24 (faster tests: affected-only runs, slow-test fixes, CI cache)

Repo: AINSEP/Tovu. Fetch origin and base your work on origin/fix/jini-0715-wiring (main + Jini 0.7.15 installed); your cloud checkout may be stale. The coordinator (a Claude reviewer) reviews your diff before it is merged. Do not touch files outside this feature.

The feature brief given to the architect (Subquadratic Savant, which only read a code snapshot and could not run anything):

<brief>
#24 Faster tests in Tovu (items 2-4 of the owner's plan; item 1 parallel CI shards is done). 2) affected-only tests locally and on PRs/branch runs, full suite at release/nightly; 3) find and fix the slowest tests (identify patterns from the supplied configs/workflows: global setups, real servers, sleeps, Playwright, per-test DB copies); 4) skip unchanged packages with a build/test cache (GitHub Actions cache keyed on inputs). Supplied: workflows, package.json scripts, vitest configs, test helper scripts. Rules: tests run only in GitHub CI (never on the owner's Mac); keep CI minutes lean; vitest stays on v3; no Rstest. Deliver workflow/config/script changes with a short note on expected savings.
</brief>

The architect's answer (plan + diffs/new files):

<design>
1. PLAN

```
Where it lives / why this layer
- CI policy, not product code: .github/workflows/affected-tests.yml decides what runs;
  development/scripts/affected-tests.mjs only plans. Tests therefore never execute on the
  owner's Mac (owner rule); locally `npm run test:affected:plan` prints the plan.
- The slow-test fix is in development/playwright.journeys.config.ts, where a second isolated
  site (SQLite copy + web server) is created eagerly even for targeted non-media runs.
- Caching stays in GitHub Actions (actions/cache), keyed on lockfile/SDK inputs; no new npm
  dependency.

Data flow
- git diff against BASE_REF/merge-base -> classify each path into root/admin/chat/desktop ->
  for root, find tests colocated with the nearest ancestor of each changed source file
  (cap 80; shared/core -> full) -> GITHUB_OUTPUT -> workflow conditionally installs and runs
  -> gate summary.
- Playwright config: positional file filter -> media site created only when a media journey
  can be selected.

Files
- .github/workflows/affected-tests.yml (new): PR/branch affected-only workflow; caches
  Playwright browsers and packages/sdk/dist; runs only selected suites.
- development/scripts/affected-tests.mjs (new): pure planner; classifies paths, selects root
  test files, emits summary/JSON/GitHub outputs; never spawns tests.
- development/scripts/__tests__/affected-tests.unit.test.mjs (new): node:test coverage for
  classification, test discovery and full-suite fallback (this folder's runner is node:test).
- package.json: add `test:affected:plan` (prints the plan only).
- development/playwright.journeys.config.ts: create the media site/web server only when a
  media journey can run.

Risks
- Heuristic can miss a cross-feature test: shared/core paths and a >80-file nearest ancestor
  fall back to the full root suite.
- Cached sdk dist can go stale: key hashes sdk source, tsconfig, package.json and root lockfile.
- Media site omitted for a filtered run: only when a positional .journey/.pins/.visual filter
  exists and none names media; no filter keeps today's "run everything" behaviour.
- Postgres service starts even for an admin-only affected run (~5s) to keep one job; that is
  cheaper than duplicating checkout/install across four jobs.

Must NOT change
- nightly.yml/test-branch.yml full-suite semantics and sharding; package.json test globs;
  dependency/lockfile versions (no Rstest, no vitest change); Postgres fixtures; publish/export
  paths; the owner's no-local-tests rule.

Expected savings
- A one-feature PR runs that feature's test files instead of the ~18.5-minute root suite
  (route-coverage.yml's own measurement) plus unrelated admin/desktop suites.
- Playwright browser cache: ~30-60s per affected run; packages/sdk dist cache: ~10-20s.
- Journeys media-site fix: one isolated site + one `tovu serve` boot saved on targeted runs
  (the config's own comment measures a cold serve at over a minute).
```

2. FILES

=== .github/workflows/affected-tests.yml (new) ===

```yaml
name: Affected tests

# Faster-tests item 2: on PRs and branch pushes run only the suites a change can affect.
# nightly.yml still runs the full suites, so nothing is lost. The planner never runs tests
# (owner rule: tests run only in GitHub CI); this workflow is the only executor.
#
# Expected savings: a one-feature PR runs that feature's test files instead of the
# ~18.5-minute root suite plus unrelated admin/desktop suites. Shared config changes still
# select everything. The Playwright and packages/sdk caches cut ~1 minute of repeated
# download/build on affected runs.
on:
  pull_request:
    branches: [main, general-work]
  push:
    branches: [main, general-work]

permissions: { contents: read }

concurrency:
  group: affected-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  plan:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    outputs:
      any: ${{ steps.plan.outputs.any }}
      root: ${{ steps.plan.outputs.root }}
      root_mode: ${{ steps.plan.outputs.root_mode }}
      root_files: ${{ steps.plan.outputs.root_files }}
      admin: ${{ steps.plan.outputs.admin }}
      chat: ${{ steps.plan.outputs.chat }}
      desktop: ${{ steps.plan.outputs.desktop }}
    steps:
      - uses: actions/checkout@v4
        with:
          # The planner diffs against the merge-base, which a depth-1 clone lacks.
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 24
          check-latest: true

      - name: Test the planner (node:test, no install needed)
        run: node --test development/scripts/__tests__/affected-tests.unit.test.mjs

      - name: Plan affected suites (no tests run)
        id: plan
        env:
          BASE_REF: ${{ github.event.pull_request.base.sha || (github.event.before != '0000000000000000000000000000000000000000' && github.event.before) || format('origin/{0}', github.event.repository.default_branch) }}
        run: node development/scripts/affected-tests.mjs --github

  affected:
    needs: plan
    if: needs.plan.outputs.any == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 60
    # Same Postgres fixture as nightly.yml: pg-fixture.ts is fail-closed without a server.
    # It starts even for admin-only runs (~5s); one job is cheaper than four duplicated setups.
    services:
      postgres:
        image: postgres:16
        env: { POSTGRES_USER: postgres, POSTGRES_PASSWORD: postgres, POSTGRES_DB: postgres }
        ports: ["5432:5432"]
        options: >-
          --health-cmd pg_isready
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 24
          check-latest: true
          cache: npm
          cache-dependency-path: |
            package-lock.json
            apps/admin/package-lock.json
            apps/site-chat/package-lock.json

      - name: Cache Playwright browsers
        id: playwright-cache
        if: needs.plan.outputs.root == 'true' || needs.plan.outputs.desktop == 'true'
        uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: ${{ runner.os }}-playwright-${{ hashFiles('package-lock.json') }}
          restore-keys: ${{ runner.os }}-playwright-

      - name: Cache built packages/sdk
        id: sdk-cache
        if: needs.plan.outputs.root == 'true' || needs.plan.outputs.admin == 'true' || needs.plan.outputs.chat == 'true'
        uses: actions/cache@v4
        with:
          path: packages/sdk/dist
          key: sdk-${{ runner.os }}-${{ hashFiles('packages/sdk/src/**', 'packages/sdk/tsconfig.json', 'packages/sdk/package.json', 'package-lock.json') }}

      - name: Install root dependencies (website-only)
        if: needs.plan.outputs.desktop != 'true'
        run: node development/scripts/install-without-desktop.mjs ci

      - name: Install root dependencies (all workspaces, desktop affected)
        if: needs.plan.outputs.desktop == 'true'
        run: npm ci

      - name: Build packages/sdk
        if: steps.sdk-cache.outputs.cache-hit != 'true' && (needs.plan.outputs.root == 'true' || needs.plan.outputs.admin == 'true' || needs.plan.outputs.chat == 'true')
        run: npm run build --workspace=packages/sdk

      - name: Install site-chat dependencies
        if: needs.plan.outputs.chat == 'true'
        run: npm ci --prefix apps/site-chat

      - name: Install admin dependencies
        if: needs.plan.outputs.admin == 'true'
        run: npm ci --prefix apps/admin

      - name: Headless Chromium for layout tests
        if: needs.plan.outputs.root == 'true' || needs.plan.outputs.desktop == 'true'
        run: npx --no-install playwright install --with-deps --only-shell chromium

      - name: Commerce test database
        if: needs.plan.outputs.root == 'true'
        run: psql postgresql://postgres:postgres@localhost:5432/postgres -c 'CREATE DATABASE commerce_test'

      - name: Video preview binaries
        if: needs.plan.outputs.root == 'true'
        run: |
          sudo apt-get update
          sudo apt-get install -y coreutils ffmpeg

      - name: Root tests (affected)
        id: gate-root
        if: needs.plan.outputs.root == 'true'
        continue-on-error: true
        timeout-minutes: 35
        env:
          PGHOST: localhost
          PGPORT: 5432
          PGUSER: postgres
          PGPASSWORD: postgres
          TEST_CONCURRENCY: 2
          COMMERCE_PG_URL: postgresql://postgres:postgres@localhost:5432/commerce_test
          TSX_TSCONFIG_PATH: apps/site-chat/tsconfig.json
          TEST_FILES: ${{ needs.plan.outputs.root_files }}
          ROOT_MODE: ${{ needs.plan.outputs.root_mode }}
        shell: bash
        run: |
          # PGlite can hit V8's fatal jit_page check on Node 24 (nodejs/node#67556).
          node() { command node --no-wasm-code-gc "$@"; }
          export -f node
          if [ "$ROOT_MODE" = full ]; then
            npm --script-shell=bash test
            exit
          fi
          read -r -a files <<< "$TEST_FILES"
          if (( ${#files[@]} == 0 )); then
            echo "No root test files matched this change; nothing to run."
            exit 0
          fi
          node --import tsx --import ./development/test-support/composed-bundle-env.ts \
            --test --experimental-test-module-mocks --test-concurrency=2 -- "${files[@]}"

      - name: Admin tests (affected)
        id: gate-admin
        if: needs.plan.outputs.admin == 'true'
        continue-on-error: true
        timeout-minutes: 25
        run: npm --prefix apps/admin test -- --maxWorkers=2

      - name: Site-chat tests (affected)
        id: gate-chat
        if: needs.plan.outputs.chat == 'true'
        continue-on-error: true
        timeout-minutes: 15
        run: npm --prefix apps/site-chat test

      - name: Desktop tests (affected)
        id: gate-desktop
        if: needs.plan.outputs.desktop == 'true'
        continue-on-error: true
        timeout-minutes: 30
        run: npm --workspace apps/desktop test

      - name: Gate summary (affected)
        if: always()
        run: |
          fail=0
          check () { # $1 = outcome, $2 = human label
            case "$1" in
              success) printf '  PASS  %s\n' "$2" ;;
              skipped) printf '  SKIP  %s  (did not run)\n' "$2"; fail=1 ;;
              *)       printf '  FAIL  %s\n' "$2"; fail=1 ;;
            esac
          }
          echo "--- affected gates ---"
          if [ "${{ needs.plan.outputs.root }}" = true ]; then check "${{ steps.gate-root.outcome }}" "root"; fi
          if [ "${{ needs.plan.outputs.admin }}" = true ]; then check "${{ steps.gate-admin.outcome }}" "admin"; fi
          if [ "${{ needs.plan.outputs.chat }}" = true ]; then check "${{ steps.gate-chat.outcome }}" "chat"; fi
          if [ "${{ needs.plan.outputs.desktop }}" = true ]; then check "${{ steps.gate-desktop.outcome }}" "desktop"; fi
          echo "---"
          if [ "$fail" -ne 0 ]; then
            echo "One or more affected suites failed. Scroll up: every failing suite has its own log." >&2
            exit 1
          fi
          echo "All affected suites passed."
```

=== development/scripts/affected-tests.mjs (new) ===

```js
#!/usr/bin/env node
/**
 * @file Plans which test suites a change can affect. It NEVER runs tests: the owner's rule is
 * that tests run only in GitHub CI, so locally this only prints a plan. Shared or unrecognised
 * paths select every suite; a feature path selects tests colocated with its nearest ancestor.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const ALL_SCOPES = ["root", "admin", "chat", "desktop"];
const IGNORED_DIRS = new Set(["node_modules", "dist", "coverage", ".git", "test-results", "playwright-report"]);
const TEST_FILE = /\.test\.(?:ts|mjs)$/;
const MAX_ROOT_FILES = 80;

/** Paths whose change can reach any suite. O(1). */
export function isSharedPath(file) {
  return file === "package.json" || file === "package-lock.json"
    || /^tsconfig.*\.json$/.test(file)
    || file.startsWith("packages/contracts/") || file.startsWith("packages/sdk/")
    || file.startsWith("development/test-support/");
}

/** Scope names for one changed path. Unknown paths select nothing, not everything. O(scopes). */
export function classify(file) {
  if (isSharedPath(file)) return ALL_SCOPES;
  if (file.startsWith("apps/website/")) return ["root", "admin"]; // admin aliases website code
  if (file.startsWith("apps/admin/")) return ["admin"];
  if (file.startsWith("apps/site-chat/")) return ["root", "chat"]; // root globs include site-chat tests
  if (file.startsWith("apps/desktop/")) return ["desktop"];
  if (file.startsWith("development/scripts/") || file === "development/tsconfig.scripts.json") return ["root"];
  if (file.startsWith("content/")) return ["root"];
  if (/^packages\/[^/]+\/src\//.test(file)) return ALL_SCOPES; // workspace package source is shared
  // e2e and workflow changes stay on their existing dispatch workflows; they select no suite here.
  return [];
}

/** Test files under one repo-relative directory, bounded so a broad ancestor becomes "full". */
export function collectTestsUnder(dir, { repoRoot = REPO_ROOT, limit = MAX_ROOT_FILES } = {}) {
  const found = [];
  const walk = (current) => {
    if (found.length > limit) return;
    let entries;
    try { entries = readdirSync(path.join(repoRoot, current), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const relative = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(relative);
      } else if (TEST_FILE.test(entry.name)) {
        found.push(relative);
      }
      if (found.length > limit) return;
    }
  };
  walk(dir);
  return found.sort();
}

/** Tests at `dir` or its nearest ancestor; null means "too broad, run everything". */
export function nearestTests(dir, { repoRoot = REPO_ROOT, limit = MAX_ROOT_FILES } = {}) {
  let current = dir;
  while (current && current !== "." && current !== path.dirname(current)) {
    const found = collectTestsUnder(current, { repoRoot, limit });
    if (found.length > 0) return found.length > limit ? null : found;
    current = path.dirname(current);
  }
  return null;
}

/** Paths covered by the root `npm test` globs. O(1). */
export function isRootTestRelevant(file) {
  return file.startsWith("apps/website/") || file.startsWith("content/")
    || file.startsWith("apps/site-chat/src/") || file.startsWith("development/scripts/")
    || file.startsWith("development/eslint-rules/") || /^packages\/[^/]+\/src\//.test(file);
}

/** Root suite selection: none, an explicit file list, or the full suite. */
export function selectRootTests(changedFiles, { repoRoot = REPO_ROOT } = {}) {
  const relevant = changedFiles.filter(isRootTestRelevant);
  if (relevant.length === 0) return { mode: "none", files: [] };
  if (relevant.some(isSharedPath)) return { mode: "full", files: [] };
  const files = new Set();
  for (const file of relevant) {
    if (TEST_FILE.test(file)) { files.add(file); continue; }
    const found = nearestTests(path.dirname(file), { repoRoot });
    // No colocated tests anywhere up to the repo root: run everything rather than guess.
    if (!found) return { mode: "full", files: [] };
    for (const testFile of found) files.add(testFile);
  }
  return files.size > 0 ? { mode: "files", files: [...files].sort() } : { mode: "full", files: [] };
}

/** All suites, used when the base ref cannot be resolved. */
export function allPlan() {
  return { any: true, root: true, rootMode: "full", rootFiles: [], admin: true, chat: true, desktop: true };
}

/** One plan from the changed paths. */
export function buildPlan(changedFiles) {
  const scopes = new Set();
  for (const file of changedFiles) for (const scope of classify(file)) scopes.add(scope);
  const root = selectRootTests(changedFiles);
  const plan = {
    root: root.mode !== "none", rootMode: root.mode, rootFiles: root.files,
    admin: scopes.has("admin"), chat: scopes.has("chat"), desktop: scopes.has("desktop"),
  };
  plan.any = plan.root || plan.admin || plan.chat || plan.desktop;
  return plan;
}

/** CLI options; BASE_REF is what CI sets from the event. */
export function parseArgs(argv, env = process.env) {
  const options = { base: env.BASE_REF ?? "", format: "summary", github: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--base") options.base = argv[++index] ?? "";
    else if (arg === "--format") options.format = argv[++index] ?? "summary";
    else if (arg === "--github") options.github = true;
    else throw new Error(`Unknown option ${arg}. Use --base <ref>, --format summary|json, or --github.`);
  }
  return options;
}

/** Changed paths between `base`'s merge-base and HEAD. Throws with a fetch hint on failure. */
export function changedFiles(base, { cwd = REPO_ROOT } = {}) {
  if (!base) throw new Error("No base ref. Pass --base <ref> or set BASE_REF; CI sets it from the event.");
  try {
    const mergeBase = execFileSync("git", ["merge-base", base, "HEAD"], { cwd, encoding: "utf8" }).trim();
    return execFileSync("git", ["diff", "--name-only", "--no-renames", mergeBase, "HEAD"], { cwd, encoding: "utf8" })
      .split("\n").filter(Boolean);
  } catch {
    throw new Error(`Could not compare against ${base}. Fetch it (git fetch origin ${base}) or pass --base <ref>.`);
  }
}

/** Human-readable plan. */
export function renderSummary(plan, files) {
  const lines = [`Changed files: ${files.length}`];
  for (const scope of ["root", "admin", "chat", "desktop"]) lines.push(`${scope}: ${plan[scope] ? "run" : "skip"}`);
  if (plan.root) lines.push(`root selection: ${plan.rootMode}${plan.rootFiles.length ? ` (${plan.rootFiles.length} test files)` : ""}`);
  if (!plan.any) lines.push("No affected suite. Nothing runs here; nightly.yml still covers everything.");
  return lines.join("\n");
}

/** GITHUB_OUTPUT writer. Root files are space-separated: repo paths contain no spaces, and the
 * workflow reads them into a bash array instead of evaluating them as shell text. */
export function writeGithubOutput(plan, { env = process.env } = {}) {
  if (!env.GITHUB_OUTPUT) throw new Error("--github needs GITHUB_OUTPUT. Run without --github to print the plan.");
  const lines = [
    `any=${plan.any}`, `root=${plan.root}`, `root_mode=${plan.rootMode}`,
    `root_files=${plan.rootFiles.join(" ")}`, `admin=${plan.admin}`,
    `chat=${plan.chat}`, `desktop=${plan.desktop}`,
  ];
  appendFileSync(env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  let files = [];
  let plan;
  try {
    files = changedFiles(options.base);
    plan = buildPlan(files);
  } catch (error) {
    // A missing base must not silently select nothing on a new branch; run everything instead.
    console.error(`::warning::${error.message} Selecting every suite so nothing is missed.`);
    plan = allPlan();
  }
  if (options.github) writeGithubOutput(plan);
  if (options.format === "json") console.log(JSON.stringify({ files, ...plan }, null, 2));
  else console.log(renderSummary(plan, files));
}
```

=== development/scripts/__tests__/affected-tests.unit.test.mjs (new) ===

```js
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildPlan, classify, collectTestsUnder, selectRootTests } from "../affected-tests.mjs";

const makeRepo = () => {
  const root = mkdtempSync(path.join(tmpdir(), "affected-tests-"));
  const write = (file) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "");
  };
  write("apps/website/src/features/foo/__tests__/foo.test.ts");
  write("apps/website/src/features/bar/__tests__/bar.test.ts");
  write("apps/website/src/features/foo/node_modules/pkg/ignored.test.ts");
  write("apps/website/src/platform/db/__tests__/db.test.ts");
  return root;
};

test("shared config selects every suite", () => {
  assert.deepEqual(classify("package-lock.json"), ["root", "admin", "chat", "desktop"]);
});

test("admin UI changes select only admin", () => {
  assert.deepEqual(classify("apps/admin/src/App.tsx"), ["admin"]);
});

test("website changes also select admin because admin aliases website code", () => {
  assert.deepEqual(classify("apps/website/src/features/foo/bar.ts"), ["root", "admin"]);
});

test("collectTestsUnder ignores node_modules and finds nested tests", () => {
  const repoRoot = makeRepo();
  try {
    assert.deepEqual(collectTestsUnder("apps/website/src/features/foo", { repoRoot }), [
      "apps/website/src/features/foo/__tests__/foo.test.ts",
    ]);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); }
});

test("a feature change selects its nearest colocated tests only", () => {
  const repoRoot = makeRepo();
  try {
    assert.deepEqual(selectRootTests(["apps/website/src/features/foo/bar.ts"], { repoRoot }), {
      mode: "files", files: ["apps/website/src/features/foo/__tests__/foo.test.ts"],
    });
  } finally { rmSync(repoRoot, { recursive: true, force: true }); }
});

test("a shared path forces the full root suite", () => {
  const repoRoot = makeRepo();
  try {
    assert.deepEqual(selectRootTests(["packages/sdk/src/index.ts"], { repoRoot }), { mode: "full", files: [] });
  } finally { rmSync(repoRoot, { recursive: true, force: true }); }
});

test("buildPlan marks any selected suite", () => {
  const plan = buildPlan(["apps/admin/src/App.tsx"]);
  assert.equal(plan.any, true);
  assert.equal(plan.admin, true);
  assert.equal(plan.root, false);
});
```

=== package.json (diff) ===

```diff
@@
     "check:idle-motion": "node --import tsx development/scripts/check-idle-motion.ts",
     "test:idle-cpu": "node development/scripts/measure-idle-cpu.mjs",
+    "test:affected:plan": "node development/scripts/affected-tests.mjs --format summary",
     "test:soak:server": "playwright test --config=development/playwright.memory-soak.config.ts --project=server",
     "test:soak:desktop": "playwright test --config=development/playwright.memory-soak.config.ts --project=desktop",
```

=== development/playwright.journeys.config.ts (diff) ===

```diff
@@
 const REAL_SERVICES = process.env.TOVU_E2E_REAL_SERVICES === "1";
 // Parallel test-queue lanes each set their own port base and output folder so runs never collide.
 const PORT_BASE = Number(process.env.TOVU_JOURNEY_PORT_BASE ?? 9100);
 const LANE = process.env.TOVU_JOURNEY_LANE ? `-${process.env.TOVU_JOURNEY_LANE}` : "";
+// Media runs against its own isolated site (its own SQLite copy and web server), so create it
+// only when this invocation can select a media journey. A positional file filter naming only
+// other journeys used to pay for that second boot anyway. No filter means "everything".
+const fileArgs = process.argv.slice(2).filter((arg) => !arg.startsWith("-") && /\.(?:journey|pins|visual)\.ts$/.test(arg));
+const wantsMediaSite = fileArgs.length === 0 || fileArgs.some((arg) => /media\.journey/.test(arg));
 export default Promise.all([
   createIsolatedJourneySite(
     { suite: "journeys" }, { ports: { api: PORT_BASE + 1, admin: PORT_BASE + 2, daemon: PORT_BASE + 3 },
       ...(CODEX_JOURNEY ? { database: "sqlite", runtime: "local-cli" } as const : {}) },
   ),
-  createIsolatedJourneySite({ suite: "journeys-media" }, { database: "sqlite" }),
+  wantsMediaSite ? createIsolatedJourneySite({ suite: "journeys-media" }, { database: "sqlite" }) : undefined,
 ]).then(([site, mediaSite]) => defineConfig({
@@
     ["list"],
     ["html", { outputFolder: path.join(REPO_ROOT, "development/playwright-report/journeys"), open: "never" }],
-    ["./e2e/support/journey-site-cleanup-reporter.ts", { sites: [site, mediaSite] }],
+    ["./e2e/support/journey-site-cleanup-reporter.ts", { sites: mediaSite ? [site, mediaSite] : [site] }],
@@
-    {
+    ...(mediaSite ? [{
       name: "chromium-media", testMatch: /(?:^|\/)media\.journey\.ts$/,
       metadata: { isolatedJourneySite: mediaSite },
       use: { baseURL: mediaSite.adminURL, storageState: mediaSite.storageState },
       // Keep the established media screenshot paths when selecting a separate project.
       snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-chromium-{platform}{ext}",
-    },
+    }] : []),
@@
   webServer: [
     ...isolatedJourneyWebServers({ site }, { buildSiteChat: !site.packaged }),
-    ...isolatedJourneyWebServers({ site: mediaSite }),
+    ...(mediaSite ? isolatedJourneyWebServers({ site: mediaSite }) : []),
   ],
 }));
```

3. OPEN QUESTIONS

- I assumed `actions/checkout` with `fetch-depth: 0` makes the PR base commit (or push `before`) reachable for `git merge-base`; if not, the planner warns and selects every suite rather than silently running nothing.
- I assumed repository test paths contain no spaces. `root_files` is space-separated and read with `read -r -a`; a path with a space would need a different encoding.
- I assumed the root suite is `node:test` (per the supplied package.json) and the admin suite is the supplied vitest setup. I did not change any dependency version or runner, and I added no Rstest.
- I assumed `packages/sdk/dist` is the SDK build output (the supplied workflows build exactly that path) and that hashing `packages/sdk/src/**`, its tsconfig, package.json and the root lockfile is enough to invalidate the cache.
- I assumed the journeys helper's site creation plus its `tovu serve` web server is the expensive part; the helper itself is not supplied, so the savings estimate comes from the config's own "cold serve is over a minute" comment.
- I assumed e2e/workflow-only changes should stay on the existing `test-branch.yml` dispatch for this slice. Later slices: wire `development/e2e/**` to the journeys suite; profile and fix per-test DB copies (`apps/website/src/platform/db/migration/pg-fixture.ts`) and server reuse; narrow admin vitest's `server.deps.inline` once the exact CSS-importing package is proven.</design>


Do this:
1. JUDGE first, against the real code (read the files it touches and their callers): is each part correct, does it fit existing patterns, does it duplicate an existing helper, is it over-engineered, are paths/APIs real (check node_modules/@jini-ai/*/dist for Jini APIs)? Write a verdict per file: APPLY / APPLY-WITH-CHANGES / REJECT, one line why.
2. APPLY the good parts. Treat the diffs as a draft: adapt them to the real code rather than forcing them. Fix anything wrong. Keep the change minimal; no re-export shims; plain-language user messages; short why-comments.
3. Tests: keep/adjust the architect's tests so they would fail without the change. Do NOT run full test suites (CI runs them). You may run oxlint, the typecheck, and the single new/changed test files.
4. If the feature needs something from Jini that is not published, do not patch node_modules: list it.

Final message: (1) verdict table; (2) files changed; (3) what is left of the feature (next slices); (4) Jini asks; (5) risks the coordinator should check in review.

Note: Owner rules: tests run only in GitHub CI, never on the owner's Mac; keep Actions minutes lean; vitest stays on v3; no Rstest. Affected-only must fall back to the full suite whenever the dependency graph can't decide (lockfile, config, shared setup or Jini version change), and release/nightly always run everything. Do not weaken or delete tests to make them faster; a slow-test fix must keep what the test proves. When done, commit and push your branch to origin as codex/test-speed-24 (no PR).
