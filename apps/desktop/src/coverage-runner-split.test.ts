/**
 * @file Guard the test split shared by `npm test` and the coverage gate through `TEST_PASSES`.
 * The split is not cosmetic: probe P4 showed tsx corrupts lcov counters on main-process tests.
 *
 * It also holds the checks on the REAL `coverage-floors.json` that need no coverage run: the source
 * inventory (every desktop source file in exactly one area or excluded with a why) runs here in
 * seconds, so a file that lands outside every area fails `npm test`, not only the slow gate.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TEST_PASSES, inventoryFailures } from "./coverage-floors.ts";
import { sourceInventory } from "../scripts/check-coverage.ts";

const PACKAGE_JSON = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const DESKTOP_ROOT = path.dirname(PACKAGE_JSON);

test("npm test builds the deployed preloads before either test pass on a clean checkout", () => {
  const manifest = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  // The speech VM checks the shipped CommonJS bundle, not a substitute transpilation. Build
  // just the preloads, without the renderer, before reading it; never skip on a missing dist.
  assert.equal(manifest.scripts.pretest, "npm run build:preload");
});

test("desktop declares the DOM dependency its real renderer hook tests need", () => {
  const manifest = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  // A hoisted admin install can hide this omission locally. Desktop Gates installs only root
  // and desktop, so resolving a DOM package somewhere on this machine is insufficient proof.
  assert.equal(manifest.devDependencies.jsdom, "^29.1.1");
});

test("npm test and the coverage gate take their test passes from coverage-floors.ts", () => {
  const manifest = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  assert.equal(manifest.scripts.test, "node scripts/test.ts");
  for (const runner of ["test.ts", "check-coverage.ts"]) {
    const source = readFileSync(path.join(DESKTOP_ROOT, "scripts", runner), "utf8");
    assert.match(source, /import\s*\{[^}]*\bTEST_PASSES\b[^}]*\}\s*from\s*['"]\.\.\/src\/coverage-floors\.ts['"]/);
  }
});

test("the npm runner shards both passes, forwards extra arguments only to tsx, and reports either failure", () => {
  // Run the real entrypoint without launching either full suite. Capture its child calls in order.
  const fakeSpawn = `data:text/javascript,${encodeURIComponent(`
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const statuses = JSON.parse(process.env.TOVU_TEST_PASS_STATUSES);
    childProcess.spawnSync = (command, args) => {
      console.log(JSON.stringify({ command, args }));
      return { status: statuses.shift() };
    };
    syncBuiltinESMExports();
  `)}`;
  const extra = "--test-name-pattern=renderer-only";
  const cases = [
    { statuses: [0, 0], expectedExit: 0 },
    { statuses: [1, 0], expectedExit: 1, shard: "1/4" },
    { statuses: [0, 1], expectedExit: 1, shard: "3/4" },
  ];
  for (const { statuses, expectedExit, shard } of cases) {
    const env = { ...process.env, TOVU_TEST_PASS_STATUSES: JSON.stringify(statuses) };
    if (shard) Object.assign(env, { TEST_SHARD: shard });
    else Reflect.deleteProperty(env, "TEST_SHARD");
    const child = spawnSync(process.execPath, ["--import", fakeSpawn, "scripts/test.ts", extra], {
      cwd: DESKTOP_ROOT,
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    const expected = TEST_PASSES.map(pass => ({
      command: process.execPath,
      args: [...pass.nodeArgs, "--test", ...(shard ? [`--test-shard=${shard}`] : []), ...pass.globs,
        ...(pass.id === "tsx" ? [extra] : [])],
    }));
    assert.ifError(child.error);
    assert.equal(child.status, expectedExit, child.stderr);
    assert.deepEqual(child.stdout.trim().split("\n").map((line) => JSON.parse(line)), expected);
  }
});

test("every suite and coverage pass using module mocks enables Node's module-mock flag", () => {
  const checked: string[] = [];
  for (const pass of TEST_PASSES) {
    const mockTests = globSync([...pass.globs], { cwd: DESKTOP_ROOT }).filter((file) =>
      /\bmock\.module\s*\(/.test(readFileSync(path.join(DESKTOP_ROOT, file), "utf8")),
    );
    for (const file of mockTests) {
      assert.ok(pass.nodeArgs.includes("--experimental-test-module-mocks"), `${pass.id} must enable module mocks for ${file}`);
      checked.push(file);
    }
  }
  assert.ok(checked.length > 0, "the shared passes must include the module-mocking preload tests");
});

test("no bare-node test loads source through tsx in-process, which would write a second coverage image", () => {
  // preload-staleness.test.ts and preload.test.ts called tsx's register() inside the node pass, so the
  // contracts preload.mts imports (sections.ts, workspace-chat.ts, ...) loaded once natively and once
  // through esbuild in the same run. Node appended the second, differently-offset image to the same
  // lcov record and the gate warned "loaded a second way" (open-bugs 11-02). The node pass maps the
  // contracts' `.js` specifiers itself (scripts/resolve-ts-ext.ts), so no node test needs tsx.
  const nodePass = TEST_PASSES.find((pass) => pass.id === "node")!;
  const nodeTests = globSync([...nodePass.globs], { cwd: DESKTOP_ROOT });
  assert.ok(nodeTests.includes("src/preload/preload-staleness.test.ts"), "the scan must reach the preload tests");
  const offenders = nodeTests.filter((file) =>
    /\bfrom\s+["']tsx(?:\/[^"']*)?["']|\bimport\(\s*["']tsx(?:\/[^"']*)?["']\s*\)/.test(readFileSync(path.join(DESKTOP_ROOT, file), "utf8")),
  );
  assert.deepEqual(offenders, []);
});

test("every real desktop source file is in exactly one coverage area, or excluded with a why", () => {
  const config = JSON.parse(readFileSync(path.join(DESKTOP_ROOT, "coverage-floors.json"), "utf8"));
  const files = sourceInventory({ root: DESKTOP_ROOT });
  // Anchors that the scan really walked src, the renderer components and the preloads: an empty or
  // misdirected scan would otherwise pass with no failures.
  for (const anchor of ["src/coverage-floors.ts", "src/renderer/App.tsx", "src/preload/preload.mts", "src/speech/preload-speech.cts"]) {
    assert.ok(files.includes(anchor), `the inventory must include ${anchor}`);
  }
  assert.deepEqual(inventoryFailures({ files, areas: config.areas }, { excluded: config.excluded ?? [] }), []);
});

test("the real per-file branch policy is well formed, and every debt entry sits under the floor", () => {
  const { perFileBranch } = JSON.parse(readFileSync(path.join(DESKTOP_ROOT, "coverage-floors.json"), "utf8"));
  assert.equal(typeof perFileBranch.floor, "number");
  assert.equal(typeof perFileBranch.enforced, "boolean");
  // A debt entry at or above the floor exempts nothing; one over 100 or under 0 is a typo.
  for (const [file, floor] of Object.entries(perFileBranch.debt ?? {})) {
    assert.ok(typeof floor === "number" && floor >= 0 && floor < perFileBranch.floor, `${file}: debt ${String(floor)} must be a number in [0, ${perFileBranch.floor})`);
  }
});
