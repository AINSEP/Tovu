import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = "development/scripts/check-architecture.ts";
const SRC = "apps/website/src";

function writeSource({ root, file, source }: { root: string; file: string; source: string }, _optional = {}) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
}

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-architecture-witnesses-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "development/scripts"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, SCRIPT), path.join(root, SCRIPT));
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(root, "node_modules"), "dir");
  writeSource({ root, file: "package.json", source: '{"type":"module"}' });
  writeSource({ root, file: "tsconfig.json", source: JSON.stringify({ compilerOptions: {
    module: "NodeNext", moduleResolution: "NodeNext", verbatimModuleSyntax: true,
  } }) });
  const sources = {
    "server/app.ts": 'import { value } from "../features/sample/value.js"; export const app = value; export type App = { ready: boolean };',
    "features/sample/value.ts": 'import { app, type App } from "../../server/app.js"; export const value = () => app; export type Shape = App;',
    "features/sample/type.ts": 'import type { App } from "../../server/app.js"; export type Shape = App;',
    "features/sample/query.ts": 'export type Shape = import("../../server/app.js").App;',
    "features/sample/inline.ts": 'import { type App } from "../../server/app.js"; export type Shape = App;',
    "features/sample/dynamic.ts": 'export const read = () => import("../../server/app.js");',
    "features/one-way/value.ts": 'import { app } from "../../server/app.js"; export const read = () => app;',
    "features/test-only/__tests__/fixture.test.ts": 'import { app } from "../../../server/app.js"; export const read = () => app;',
    "index.ts": 'export { app } from "./server/app.js";',
    "cli/main.ts": 'export { app } from "../server/app.js";',
  };
  for (const [file, source] of Object.entries(sources)) writeSource({ root, file: `${SRC}/${file}`, source });
  return { root };
}

function check({ root }: { root: string }, { includeTests = false, update = true, details = true } = {}) {
  // Baselines exist only in this disposable fixture. Production guards are never updated here.
  return execFileSync(process.execPath, ["--import", "tsx", SCRIPT, ...(update ? ["--update"] : []), ...(details ? ["--list"] : []), ...(includeTests ? ["--include-tests"] : [])], {
    cwd: root, env: { ...process.env, TSX_TSCONFIG_PATH: path.join(root, "tsconfig.json") },
    encoding: "utf8", timeout: 30_000,
  });
}

function witnessLines({ output, title }: { output: string; title: string }, _optional = {}) {
  const heading = `--- ${title} ---`;
  const start = output.indexOf(heading);
  assert.ok(start >= 0, `missing witness section: ${title}`);
  return output.slice(start + heading.length).split("\n--- ")[0].split("\n")
    .map(line => line.trim()).filter(line => line.startsWith("["));
}

test("listing identifies every composition importer and classifies edges by emitted graph membership", (t) => {
  const { root } = fixture({ t });
  const output = check({ root });
  assert.deepEqual(witnessLines({ output, title: "composition back-edge witnesses" }), [
    `[runtime] ${SRC}/features/one-way/value.ts -> ${SRC}/server/app.ts`,
    `[runtime] ${SRC}/features/sample/dynamic.ts -> ${SRC}/server/app.ts`,
    `[runtime] ${SRC}/features/sample/inline.ts -> ${SRC}/server/app.ts`,
    `[erased] ${SRC}/features/sample/query.ts -> ${SRC}/server/app.ts`,
    `[erased] ${SRC}/features/sample/type.ts -> ${SRC}/server/app.ts`,
    `[runtime] ${SRC}/features/sample/value.ts -> ${SRC}/server/app.ts`,
  ]);
  assert.match(output, /6 → apps\/website\/src\/server\/app\.ts/);
  assert.match(output, /4 → apps\/website\/src\/server\/app\.ts/);
});

test("mutual-pair witnesses retain both runtime directions and omit erased and one-way edges", (t) => {
  const { root } = fixture({ t });
  assert.deepEqual(witnessLines({ output: check({ root }), title: "mutual module pair witnesses (runtime-only)" }), [
    `[features/sample <-> server] ${SRC}/features/sample/dynamic.ts -> ${SRC}/server/app.ts`,
    `[features/sample <-> server] ${SRC}/features/sample/inline.ts -> ${SRC}/server/app.ts`,
    `[features/sample <-> server] ${SRC}/features/sample/value.ts -> ${SRC}/server/app.ts`,
    `[features/sample <-> server] ${SRC}/server/app.ts -> ${SRC}/features/sample/value.ts`,
  ]);
});

test("including tests adds fixture witnesses but never turns outer composition callers into back-edges", (t) => {
  const { root } = fixture({ t });
  const lines = witnessLines({ output: check({ root }, { includeTests: true }), title: "composition back-edge witnesses" });
  assert.equal(lines.length, 7);
  assert.ok(lines.includes(`[runtime] ${SRC}/features/test-only/__tests__/fixture.test.ts -> ${SRC}/server/app.ts`));
  assert.ok(lines.every(line => !line.includes(`${SRC}/index.ts`) && !line.includes(`${SRC}/cli/main.ts`)));
});

test("a pair with only erased return imports has no runtime mutual-pair witnesses", (t) => {
  const { root } = fixture({ t });
  for (const file of ["dynamic.ts", "inline.ts", "value.ts"]) {
    writeSource({ root, file: `${SRC}/features/sample/${file}`, source: "export const value = 1;" });
  }
  const output = check({ root });
  assert.deepEqual(witnessLines({ output, title: "mutual module pair witnesses (runtime-only)" }), []);
  assert.deepEqual(witnessLines({ output, title: "composition back-edge witnesses" }), [
    `[runtime] ${SRC}/features/one-way/value.ts -> ${SRC}/server/app.ts`,
    `[erased] ${SRC}/features/sample/query.ts -> ${SRC}/server/app.ts`,
    `[erased] ${SRC}/features/sample/type.ts -> ${SRC}/server/app.ts`,
  ]);
});

test("a regressed check prints its importing witnesses before failing and preserves the baseline", (t) => {
  const { root } = fixture({ t });
  check({ root });
  const baselinePath = path.join(root, "development/scripts/check-architecture.baseline.json");
  const baseline = fs.readFileSync(baselinePath, "utf8");
  writeSource({ root, file: `${SRC}/features/sample/new.ts`, source: 'export const read = () => import("../../server/app.js");' });
  assert.throws(() => check({ root }, { update: false }), (error: unknown) => {
    const failure = error as { status: number; stdout: string; stderr: string };
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /check:architecture — FAILED/);
    const lines = witnessLines({ output: failure.stdout, title: "composition back-edge witnesses" });
    assert.ok(lines.includes(`[runtime] ${SRC}/features/sample/new.ts -> ${SRC}/server/app.ts`));
    assert.ok(witnessLines({ output: failure.stdout, title: "mutual module pair witnesses (runtime-only)" })
      .includes(`[features/sample <-> server] ${SRC}/features/sample/new.ts -> ${SRC}/server/app.ts`));
    return true;
  });
  assert.equal(fs.readFileSync(baselinePath, "utf8"), baseline);
});

test("witness detail is opt-in and does not change the serialized measurements", (t) => {
  const { root } = fixture({ t });
  check({ root });
  const baselinePath = path.join(root, "development/scripts/check-architecture.baseline.json");
  const baseline = fs.readFileSync(baselinePath, "utf8");
  const output = check({ root }, { details: false });
  assert.doesNotMatch(output, /composition back-edge witnesses|mutual module pair witnesses/);
  assert.match(output, /back-edges into composition root/);
  assert.equal(fs.readFileSync(baselinePath, "utf8"), baseline);
});
