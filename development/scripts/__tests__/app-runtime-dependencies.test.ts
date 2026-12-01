/** Guard browser consumers against imports hidden by another package's node_modules. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isBuiltin } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createTypeScriptImportReader } from "@jini-ai/devops/packaging/electron/typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const importReader = createTypeScriptImportReader({ compiler: ts });

type Manifest = {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
type RootManifest = Manifest & { workspaces?: string[]; imports?: Record<string, unknown> };

/** Read only source inputs, excluding test helpers and erased declaration files. O(entries). */
function runtimeSources({ directory }: { directory: string }, _options = {}): string[] {
  return readdirSync(directory, { recursive: true }).filter(file =>
    /\.[cm]?[jt]sx?$/.test(file) &&
    !/(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|fixtures)(?:\/|$)|\.(?:test|spec|typecheck|d)\.[cm]?[jt]sx?$/.test(file)
  ).map(file => path.join(directory, file));
}

/** Classify bare imports using this consumer's manifest and tsconfig paths, never installation state.
 * O(imports × aliases); no I/O. Dev dependencies deliberately cannot satisfy runtime imports. */
function undeclaredImports({ specifiers, manifest, aliases = [] }: {
  specifiers: string[]; manifest: Manifest; aliases?: string[];
}, _options = {}): string[] {
  const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }));
  return specifiers.filter(specifier => {
    if (/^[./]/.test(specifier) || isBuiltin(specifier)) return false;
    if (aliases.some(alias => alias.endsWith("/*")
      ? specifier.startsWith(alias.slice(0, -1)) : specifier === alias)) return false;
    const bare = specifier.split("?")[0];
    const name = bare.split("/").slice(0, bare.startsWith("@") ? 2 : 1).join("/");
    return !declared.has(name);
  });
}

/** Both live checks and hostile fixtures must use the same diagnostic formatter. */
function runtimeImportProblems({ files, manifest, aliases = [] }: {
  files: readonly string[]; manifest: Manifest; aliases?: string[];
}, _options = {}): string[] {
  return files.flatMap(file => undeclaredImports({
    specifiers: importReader.imports({ file, source: readFileSync(file, "utf8") }), manifest, aliases,
  }).map(specifier => `${path.relative(repoRoot, file)}: ${specifier}`));
}

function appRuntimeProblems({ directory }: { directory: string }, _options = {}): string[] {
  const manifest: Manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const config = JSON.parse(readFileSync(path.join(directory, "tsconfig.json"), "utf8"));
  return runtimeImportProblems({ files: runtimeSources({ directory: path.join(directory, "src") }),
    manifest, aliases: Object.keys(config.compilerOptions.paths ?? {}) });
}

function workspaceNames({ root, patterns = [] }: { root: string; patterns?: string[] }, _options = {}): string[] {
  return patterns.flatMap(pattern => readdirSync(path.join(root, path.dirname(pattern)), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => path.join(root, path.dirname(pattern), entry.name, "package.json")))
    .flatMap(file => { try { return [JSON.parse(readFileSync(file, "utf8")).name as string]; } catch { return []; } });
}

function rootAliases({ root, manifest }: { root: string; manifest: RootManifest }, _options = {}): string[] {
  return [...workspaceNames({ root, patterns: manifest.workspaces }), ...Object.keys(manifest.imports ?? {})];
}

function buildConfig({ configPath }: { configPath: string }, _options = {}): ts.ParsedCommandLine {
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")); },
  });
  assert.ok(config, "root tsconfig.json compiles no files");
  assert.ok(config.fileNames.length > 0, "root tsconfig.json compiles no files");
  return config;
}

test("class guard detects static, re-exported and dynamic packages without executing source", () => {
  const source = `
    import { plugin } from '@vendor/plugin/host';
    export { other } from 'other/subpath';
    const load = () => import('dev-only/production');
    import type { Contract } from 'contract';
    type Query = import('type-query-only').Contract;
    // import('comment-is-not-a-dependency');
    const text = "import('string-is-not-a-dependency')";
  `;
  // Reuse the desktop guard's parser: erased types cannot cause a runtime missing-module error.
  const specifiers = importReader.imports({ file: "fixture.tsx", source });
  assert.deepEqual(undeclaredImports({ specifiers, manifest: {
    peerDependencies: { other: "1" },
    devDependencies: { "dev-only": "1" },
  } }), ["@vendor/plugin/host", "dev-only/production"]);
});

test("class guard allows builtins and configured paths, but no namespace-wide exemptions", () => {
  assert.deepEqual(undeclaredImports({
    specifiers: ["node:fs", "path", "./local", "/absolute", "@/lib/api", "@tovu/headless",
      "@tovu/undeclared", "@vendor/library/style.css?inline", "plain?raw"],
    aliases: ["@/*", "@tovu/headless"],
    manifest: { dependencies: { "@vendor/library": "1", plain: "1" } },
  }), ["@tovu/undeclared"]);
});

for (const app of ["admin", "site-chat"]) {
  test(`${app} source imports declare dependencies in their own package`, () => {
    const directory = path.join(repoRoot, "apps", app);
    const problems = appRuntimeProblems({ directory });
    assert.deepEqual(problems, [], "declare imports in dependencies/peerDependencies; hoisting is not a contract");
  });
}

test("every file the server build compiles imports only root dependencies or workspaces", () => {
  // The server build (`tsc -p tsconfig.json`) ships all of its output in dist/, which the desktop
  // payload stages whole; a dev-only import there (seal-aad-invariant -> typescript) fails the
  // staged-closure audit even when nothing reaches it from the entry.
  const manifest: RootManifest = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const config = buildConfig({ configPath: path.join(repoRoot, "tsconfig.json") });
  const problems = runtimeImportProblems({ files: config.fileNames, manifest,
    aliases: rootAliases({ root: repoRoot, manifest }) });
  assert.deepEqual(problems, [], "move dev-only checks out of the server build, or declare the runtime dependency");
});

/** Files the server build (`tsc -p tsconfig.json`) compiles into dist/, repo-relative. O(files). */
function serverBuildFiles(_required = {}, _optional = {}): string[] {
  const config = buildConfig({ configPath: path.join(repoRoot, "tsconfig.json") });
  return config.fileNames.map(file => path.relative(repoRoot, file));
}

test("repo-scanning check scripts run from source and never ship in the server build", () => {
  // Bug 552 (2026-11-02): the build-time checks the root `check:*` scripts run with tsx
  // (secret-scan-guard, default-credential-exposure) were compiled into dist/src, so the desktop
  // payload shipped repo scanners that read git history and the admin source tree.
  const scripts: Record<string, string> = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")).scripts;
  const checks = Object.entries(scripts).filter(([name]) => name.startsWith("check:"))
    .flatMap(([, command]) => command.match(/apps\/website\/src\/[^\s"']+\.ts/g) ?? []);
  assert.ok(checks.length > 0, "no check:* script runs a website source file; update this test's scan");
  const built = new Set(serverBuildFiles());
  assert.deepEqual(checks.filter(file => built.has(file)), [],
    "exclude these check scripts from tsconfig.json (tsconfig.tests.json still type-checks them)");
});

test("runtime guard diagnoses hostile imports while ignoring tests and declarations", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "runtime-import-guard-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(path.join(directory, "src/__tests__"), { recursive: true });
  writeFileSync(path.join(directory, "package.json"), '{"dependencies":{"declared":"1"},"devDependencies":{"dev-only":"1"}}');
  writeFileSync(path.join(directory, "tsconfig.json"), '{"compilerOptions":{}}');
  const file = path.join(directory, "src/entry.ts");
  writeFileSync(file, "import 'declared/sub'; import 'dev-only'; export {x} from '@local/thing';");
  writeFileSync(path.join(directory, "src/__tests__/ignored.ts"), "import 'ignored-test';");
  writeFileSync(path.join(directory, "src/ignored.d.ts"), "import 'ignored-declaration';");
  writeFileSync(path.join(directory, "src/ignored.test.ts"), "import 'ignored-test';");
  const relative = path.relative(repoRoot, file);
  assert.deepEqual(appRuntimeProblems({ directory }), [`${relative}: dev-only`, `${relative}: @local/thing`]);
  writeFileSync(path.join(directory, "tsconfig.json"), '{"compilerOptions":{"paths":{"@local/*":["src/*"]}}}');
  assert.deepEqual(appRuntimeProblems({ directory }), [`${relative}: dev-only`]);
  assert.deepEqual(runtimeImportProblems({ files: [file], manifest: {} }),
    [`${relative}: declared/sub`, `${relative}: dev-only`, `${relative}: @local/thing`]);
});

test("workspace discovery ignores missing manifests and non-directories", t => {
  const root = mkdtempSync(path.join(tmpdir(), "runtime-workspaces-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "packages/valid"), { recursive: true });
  mkdirSync(path.join(root, "packages/no-manifest"));
  writeFileSync(path.join(root, "packages/valid/package.json"), '{"name":"@fixture/runtime"}');
  writeFileSync(path.join(root, "packages/README.md"), 'not a workspace');
  assert.deepEqual(workspaceNames({ root, patterns: ["packages/*"] }), ["@fixture/runtime"]);
  assert.deepEqual(workspaceNames({ root }), []);
  assert.deepEqual(rootAliases({ root, manifest: { workspaces: ["packages/*"], imports: { "#local": "./local.js" } } }),
    ["@fixture/runtime", "#local"]);
  assert.deepEqual(rootAliases({ root, manifest: {} }), []);
});

test("build configuration fails explicitly when its file is missing", t => {
  const root = mkdtempSync(path.join(tmpdir(), "runtime-tsconfig-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, "tsconfig.json");
  assert.throws(() => buildConfig({ configPath }), {
    name: "Error", message: `Cannot read file '${configPath}'.`,
  });
});
