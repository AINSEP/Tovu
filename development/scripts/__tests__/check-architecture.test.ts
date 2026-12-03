import assert from "node:assert/strict";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = "development/scripts/check-architecture.ts";
const SNAPSHOT = "development/scripts/check-architecture.baseline.json";
const SAMPLE = "apps/website/src/features/sample/value.ts";
const NEIGHBOR = "apps/website/src/features/neighbor/types.ts";
const TYPE_IMPORT = 'export type NewEdge = import("../neighbor/types.js").Neighbor;\n';

function architectureFixture(
  { t, feature }: { t: TestContext; feature: string },
  { verbatimModuleSyntax }: { verbatimModuleSyntax?: boolean } = {},
): { root: string; run: (flags?: string[]) => SpawnSyncReturns<string>; commitSnapshot: () => void } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "architecture-edges-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of [SCRIPT, "development/scripts/lib/debt-base.mjs"]) {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, file), destination);
  }
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(root, "node_modules"), "dir");
  fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  const tsConfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsConfig, JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", verbatimModuleSyntax } }));
  const files = {
    [SAMPLE]: feature + "\nexport const value = 1;\n",
    [NEIGHBOR]: "export type Neighbor = { ready: boolean };",
    // Already exposed by composition: adding the type edge cannot trip the API-surface budget.
    "apps/website/src/server/runtime/composition/app.ts":
      'import { value } from "../../../features/sample/value.js"; export const app = value; export type App = { ready: boolean };\n' +
      'export type KnownNeighbor = import("../../../features/neighbor/types.js").Neighbor;\n',
  };
  for (const [file, content] of Object.entries(files)) {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  const git = (args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git(["init", "-q"]);
  const commitSnapshot = (): void => {
    git(["add", SNAPSHOT]);
    git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "snapshot"]);
  };
  const run = (flags: string[] = []): SpawnSyncReturns<string> => spawnSync(
    process.execPath, ["--import", "tsx", path.join(root, SCRIPT), ...flags], {
      cwd: root, env: { ...process.env, TSX_TSCONFIG_PATH: tsConfig, TOVU_DEBT_BASE_REF: "HEAD" },
      encoding: "utf8", timeout: 30_000,
    },
  );
  return { root, run, commitSnapshot };
}

// A value edge from composition to a feature, and a configurable return edge.
for (const { name, feature, runtimeEdges, verbatimModuleSyntax } of [
  {
    name: "type-only import",
    feature: 'import type { App } from "../../server/runtime/composition/app.js"; export type Shape = App;',
    runtimeEdges: 0,
  },
  {
    name: "inline named type import with verbatim module syntax",
    feature: 'import { type App } from "../../server/runtime/composition/app.js"; export type Shape = App;',
    runtimeEdges: 1,
    verbatimModuleSyntax: true,
  },
  {
    name: "inline type-import query",
    feature: 'export type Shape = import("../../server/runtime/composition/app.js").App;',
    runtimeEdges: 0,
  },
  {
    name: "mixed value and type import",
    feature: 'import { app, type App } from "../../server/runtime/composition/app.js"; export const read = () => app; export type Shape = App;',
    runtimeEdges: 1,
  },
  {
    name: "dynamic value import",
    feature: 'export const read = () => import("../../server/runtime/composition/app.js");',
    runtimeEdges: 1,
  },
]) {
  test("runtime metrics exclude erased edges and retain values: " + name, (t) => {
    const { root, run, commitSnapshot } = architectureFixture({ t, feature }, { verbatimModuleSyntax });
    const { status, stderr, stdout } = run(["--update", "--list"]);
    assert.equal(status, 0, stderr);
    commitSnapshot();
    const metrics = JSON.parse(fs.readFileSync(path.join(root, SNAPSHOT), "utf8"));
    assert.equal(metrics.meta.fileCount, 3, "the fixture must resolve the source files and known neighbor");
    assert.equal(metrics.backEdgesIntoServer, 1, "type edges remain in the all-import graph");
    assert.equal(metrics.backEdgesIntoServerRuntimeOnly, runtimeEdges, name + ": runtime back-edges must follow emitted imports");
    assert.equal(metrics.moduleCycles.mutualCycleCount, runtimeEdges, name + ": mutual cycles must follow emitted imports");
    assert.equal(metrics.moduleCycles.largestScc, runtimeEdges * 2, name + ": the emitted cycle must contain both modules");
    assert.match(stdout, /back-edges into src\/server\/\*\*, by target file \(all-import\)/);
    assert.match(stdout, /1 → apps\/website\/src\/server\/runtime\/composition\/app\.ts/);
    assert.deepEqual(metrics.crossFeatureEdges, []);
    fs.appendFileSync(path.join(root, SAMPLE), TYPE_IMPORT);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /NEW cross-feature edge: .*features\/sample\/value\.ts -> .*features\/neighbor\/types\.ts/);
  });
}

test("architecture records type-only edge removals and rejects reintroduction through snapshot edits", (t) => {
  const { root, run, commitSnapshot } = architectureFixture({ t, feature: TYPE_IMPORT });
  assert.equal(run(["--update"]).status, 0);
  commitSnapshot();
  const snapshot = path.join(root, SNAPSHOT);
  const original = fs.readFileSync(snapshot, "utf8");
  const edge = SAMPLE + " -> " + NEIGHBOR;
  assert.deepEqual(JSON.parse(original).crossFeatureEdges, [edge]);

  fs.writeFileSync(path.join(root, SAMPLE), "export const value = 1;\n");
  const removed = run();
  assert.equal(removed.status, 1);
  assert.match(removed.stderr, /STALE cross-feature edge/);
  assert.equal(run(["--update"]).status, 0);
  const pruned = run();
  assert.equal(pruned.status, 0, pruned.stderr);
  commitSnapshot();

  fs.appendFileSync(path.join(root, SAMPLE), TYPE_IMPORT);
  fs.writeFileSync(snapshot, original);
  const reintroduced = run();
  assert.equal(reintroduced.status, 1);
  assert.match(reintroduced.stderr, /NEW cross-feature edge.*trusted base/);
  assert.equal(reintroduced.stderr.includes(edge), true);
});
