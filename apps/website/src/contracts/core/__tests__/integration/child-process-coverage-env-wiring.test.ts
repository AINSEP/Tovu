import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * @file Pins that every test file known to spawn a real Node child process actually calls
 * `childProcessCoverageEnv` (`core/__tests__/helpers/child-process-coverage-env.ts`), not merely that the helper
 * itself works in isolation (that is `child-process-coverage-env.unit.test.ts`'s job).
 *
 * The gap this closes: a helper that exists but isn't wired into its call sites leaves every one
 * of those sites still leaking its child's V8 coverage profile into the runner's aggregation
 * directory — exactly the corruption the helper was written to stop — while the unit test for the
 * helper itself stays green throughout, because it never looks at the call sites at all. Each
 * entry below is parsed and every spawn environment is traced to a helper call, so swapping
 * the call back out for a bare `{ ...process.env }` (or a helper that's imported but never
 * invoked) fails this test even though every other suite in the file would stay green.
 *
 * Static text inspection, not a behavioral spawn-and-inspect probe: the property under test here
 * is "does this file's source route its spawn(s) through the shared redirect", which is a
 * property of the source text itself. A behavioral probe would mean re-running each of these
 * (already expensive, some minutes-long) integration files just to observe an env var, once per
 * file, on every test run -- the source-level check gives the same guarantee for a fraction of
 * the cost.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../../../..");

/** Non-CLI integration spawners and the original CLI list; CLI discovery below also covers future files. */
const NODE_CHILD_SPAWNING_FILES = [
  "apps/website/src/cli/__tests__/integration/export-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/theme-validate-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/theme-normalize-build-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/theme-migrate-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/introspect-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/init-command.integration.test.ts",
  "apps/website/src/cli/__tests__/integration/help-and-unknown-command.integration.test.ts",
  "apps/website/src/features/theme/__tests__/astro-real-bundler-conformance.test.ts",
  "apps/website/src/platform/db/__tests__/schema-postgres-drift.test.ts",
  "apps/website/src/cli/__tests__/integration/serve-command.integration.test.ts",
  "apps/website/src/server/inbound/assistant/__tests__/integration/daemon-boots.integration.test.ts",
  "apps/website/src/platform/site-dir/__tests__/integration/init-site-fault-injection.integration.test.ts",
  "apps/website/src/__tests__/integration/port-in-use.integration.test.ts",
];

const IMPORTS_HELPER = /from\s+["']#src\/contracts\/core\/__tests__\/helpers\/child-process-coverage-env["']/;
function uncoveredSpawns(source: string): string[] {
  const parsed = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
  const bindings = new Map<string, ts.Expression>();
  const functions = new Map<string, ts.FunctionDeclaration>();
  const spawns: ts.CallExpression[] = [];
  function collect(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) bindings.set(node.name.text, node.initializer);
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
    if (ts.isCallExpression(node) && ["spawn", "spawnSync", "execFile", "execFileSync"].includes(ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(parsed))) spawns.push(node);
    ts.forEachChild(node, collect);
  }
  collect(parsed);
  function protectedEnv(node: ts.Expression | undefined, seen = new Set<string>()): boolean {
    if (!node) return false;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "childProcessCoverageEnv") return true;
      const fn = functions.get(node.expression.text);
      if (fn && !seen.has(node.expression.text)) {
        seen.add(node.expression.text);
        return fn.body?.statements.some((stmt) => ts.isReturnStatement(stmt) && protectedEnv(stmt.expression, seen)) ?? false;
      }
    }
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
      seen.add(node.text);
      return protectedEnv(bindings.get(node.text), seen);
    }
    if (ts.isObjectLiteralExpression(node)) return node.properties.some((property) => ts.isSpreadAssignment(property) && protectedEnv(property.expression, new Set(seen)));
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return protectedEnv(node.expression, seen);
    return false;
  }
  assert.ok(spawns.length > 0, "the guard must find the actual child-process call");
  return spawns.filter((spawn) => {
    const options = spawn.arguments[2];
    if (!options || !ts.isObjectLiteralExpression(options)) return true;
    const env = options.properties.find((property): property is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && property.name.getText(parsed) === "env");
    // Shorthand { env } must trace the binding, just like an explicit { env: env }.
    if (env && ts.isShorthandPropertyAssignment(env)) return !protectedEnv(env.name);
    return !env || !protectedEnv(env.initializer);
  }).map((spawn) => spawn.getText(parsed));
}

test("the wiring guard rejects commented or unused helper calls and checks every spawn", () => {
  assert.equal(uncoveredSpawns(`// childProcessCoverageEnv(dir)
    spawn(process.execPath, [], { env: process.env });`).length, 1);
  assert.equal(uncoveredSpawns(`const unused = childProcessCoverageEnv(dir);
    spawn(process.execPath, [], { env: process.env });`).length, 1);
  assert.equal(uncoveredSpawns(`spawn(process.execPath, [], { env: childProcessCoverageEnv(dir) });
    spawn(process.execPath, [], { env: process.env });`).length, 1);
  assert.deepEqual(uncoveredSpawns(`const childEnv = { ...childProcessCoverageEnv(dir), PORT: "4321" };
    spawn(process.execPath, [], { env: childEnv });`), []);
  assert.deepEqual(uncoveredSpawns(`const env: NodeJS.ProcessEnv = { ...childProcessCoverageEnv(dir) };
    delete env.TOVU_EXPORT_DIR;
    spawnSync(process.execPath, [], { env });`), []);
  assert.equal(uncoveredSpawns(`const unused = childProcessCoverageEnv(dir);
    const env = process.env;
    spawnSync(process.execPath, [], { env });`).length, 1);
  assert.equal(uncoveredSpawns(`const env = childProcessCoverageEnv(dir);
    spawnSync(process.execPath, [], { env });
    spawnSync(process.execPath, [], { env: process.env });`).length, 1);
});

test("the wiring guard follows function returns through aliases, casts and parentheses", () => {
  assert.deepEqual(uncoveredSpawns(`
    export default function () {}
    const { unrelated } = settings;
    function environment() {
      const port = "4321";
      return ({ ...childProcessCoverageEnv(dir), PORT: port } as NodeJS.ProcessEnv);
    }
    const env = (environment());
    childProcess.execFile(process.execPath, [], { env });
  `), []);
});

test("the wiring guard follows nested wrappers and checks every spread independently", () => {
  assert.deepEqual(uncoveredSpawns(`
    function inner() { return childProcessCoverageEnv(dir); }
    function outer() { return inner(); }
    const env = { PORT: "4321", ...process.env, ...{ ...outer() } };
    execFileSync(process.execPath, [], { env });
  `), []);
});

for (const { name, setup, spawn } of [
  { name: "missing options", setup: "", spawn: "spawn(process.execPath, [])" },
  { name: "opaque options", setup: "const options = {};", spawn: "spawn(process.execPath, [], options)" },
  { name: "missing env", setup: "", spawn: "spawn(process.execPath, [], { cwd: dir })" },
  { name: "opaque options spread", setup: "", spawn: "spawn(process.execPath, [], { ...defaults })" },
  { name: "uninitialised binding", setup: "let env;", spawn: "spawn(process.execPath, [], { env })" },
  { name: "unknown binding", setup: "", spawn: "spawn(process.execPath, [], { env: unknownEnv })" },
  { name: "literal env value", setup: "", spawn: "spawn(process.execPath, [], { env: null })" },
  { name: "ordinary property only", setup: "const env = { PORT: '4321' };", spawn: "spawn(process.execPath, [], { env })" },
  { name: "unknown factory", setup: "", spawn: "execFile(process.execPath, [], { env: unreviewedEnv() })" },
  { name: "opaque method call", setup: "", spawn: "execFileSync(process.execPath, [], { env: factory.environment() })" },
  { name: "empty wrapper", setup: "function environment() {}", spawn: "spawn(process.execPath, [], { env: environment() })" },
  { name: "bare return", setup: "function environment() { return; }", spawn: "spawn(process.execPath, [], { env: environment() })" },
  { name: "declaration without implementation", setup: "declare function environment(): NodeJS.ProcessEnv;", spawn: "spawn(process.execPath, [], { env: environment() })" },
  { name: "recursive wrapper", setup: "function environment() { return environment(); }", spawn: "spawn(process.execPath, [], { env: environment() })" },
  { name: "cyclic aliases", setup: "const first = second; const second = first;", spawn: "spawnSync(process.execPath, [], { env: first })" },
  { name: "cast of unprotected env", setup: "", spawn: "spawn(process.execPath, [], { env: (process.env as NodeJS.ProcessEnv) })" },
]) {
  test(`the wiring guard reports the exact unprotected spawn: ${name}`, () => {
    assert.deepEqual(uncoveredSpawns(`${setup}\n${spawn};`), [spawn]);
  });
}

test("the wiring guard refuses a file with no actual child-process call", () => {
  assert.throws(() => uncoveredSpawns("const unused = childProcessCoverageEnv(dir);"), {
    name: "AssertionError", message: "the guard must find the actual child-process call",
  });
});

/** Keep CLI discovery independently exercisable so a new call shape cannot silently evade it. */
function spawnsNodeProcess({ source, fileName }: { source: string; fileName: string }, _optional = {}): boolean {
  const parsed = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  let found = false;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) &&
        ["spawn", "spawnSync", "execFile", "execFileSync"].includes(ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(parsed)) &&
        node.arguments[0]?.getText(parsed) === "process.execPath") found = true;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return found;
}

for (const { name, source, expected } of [
  { name: "bare spawn", source: "spawn(process.execPath, [], {});", expected: true },
  { name: "namespaced spawnSync", source: "childProcess.spawnSync(process.execPath, [], {});", expected: true },
  { name: "bare execFile", source: "execFile(process.execPath, [], {});", expected: true },
  { name: "nested execFileSync", source: "function run() { childProcess.execFileSync(process.execPath, [], {}); }", expected: true },
  { name: "different executable", source: "spawn('git', [], {});", expected: false },
  { name: "missing executable", source: "spawn();", expected: false },
  { name: "unrelated call", source: "log(process.execPath);", expected: false },
  { name: "commented and quoted calls", source: "// spawn(process.execPath, [])\nconst example = 'execFile(process.execPath, [])';", expected: false },
]) {
  test(`CLI spawner discovery classifies ${name}`, () => {
    assert.equal(spawnsNodeProcess({ source, fileName: "fixture.test.ts" }), expected);
    assert.equal(spawnsNodeProcess({ source, fileName: "fixture.test.ts" }, {}), expected);
  });
}

/** Inject directory contents and reads so discovery's filtering is independent of the checkout. */
function discoverCliSpawners({ directory, names, readText }: {
  directory: string; names: string[]; readText: (file: string) => string;
}, _optional = {}): string[] {
  return names.filter(name => name.endsWith(".test.ts"))
    .map(name => path.join(directory, name))
    .filter(fileName => spawnsNodeProcess({ source: readText(fileName), fileName }));
}

test("CLI spawner discovery reads only tests and retains only Node spawners in directory order", () => {
  const sources = new Map([
    ["fixtures/z.test.ts", "spawnSync(process.execPath, [], {});"],
    ["fixtures/git.test.ts", "spawn('git', [], {});"],
    ["fixtures/a.test.ts", "execFile(process.execPath, [], {});"],
  ]);
  const reads: string[] = [];
  const result = discoverCliSpawners({
    directory: "fixtures", names: ["z.test.ts", "README.md", "git.test.ts", "a.test.ts"],
    readText: file => {
      reads.push(file);
      const source = sources.get(file);
      assert.ok(source !== undefined, `unexpected fixture read: ${file}`);
      return source;
    },
  }, {});
  assert.deepEqual(result, ["fixtures/z.test.ts", "fixtures/a.test.ts"]);
  assert.deepEqual(reads, ["fixtures/z.test.ts", "fixtures/git.test.ts", "fixtures/a.test.ts"]);
});

// Discover new CLI integration spawners automatically; retain the explicit non-CLI guards above.
const cliIntegrationDir = "apps/website/src/cli/__tests__/integration";
const discoveredCliSpawners = discoverCliSpawners({
  directory: cliIntegrationDir,
  names: fs.readdirSync(path.join(REPO_ROOT, cliIntegrationDir)),
  readText: file => fs.readFileSync(path.join(REPO_ROOT, file), "utf8"),
});

test("CLI spawner discovery includes the previously omitted adopt and serve lifecycle entry points", () => {
  assert.ok(discoveredCliSpawners.includes(`${cliIntegrationDir}/adopt-command.integration.test.ts`));
  assert.ok(discoveredCliSpawners.includes(`${cliIntegrationDir}/serve-command-boot-lifecycle.integration.test.ts`));
});

for (const relativePath of new Set([...NODE_CHILD_SPAWNING_FILES, ...discoveredCliSpawners])) {
  test(`${relativePath}: every child spawn feeds childProcessCoverageEnv into its environment`, () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
    assert.match(source, IMPORTS_HELPER, `${relativePath} must import the real coverage helper`);
    assert.deepEqual(uncoveredSpawns(source), [], `${relativePath} has a spawn whose environment bypasses the coverage helper`);
  });
}
