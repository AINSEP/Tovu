/**
 * @file Direct tests for `dist-import-check.ts`. Real directories throughout: the check walks a real
 * built tree, so every fixture is a small fake `dist/` under a fresh `fs.mkdtempSync` directory.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

import { assertDistImportsDeclared, undeclaredDistImports } from "./dist-import-check.ts";

function fakeDist(files: Record<string, string>): { distDir: string; entry: string } {
  const distDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-dist-import-check-")));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(distDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(distDir, rel), body);
  }
  return { distDir, entry: path.join(distDir, "src", "cli", "main.js") };
}

const declared = new Set(["express", "@jini-ai/core"]);

test("a dev-only package imported by reachable code is reported with the file that imports it", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": `import "../boot.js";\n`,
    "src/boot.js": `import { load } from "js-yaml";\nimport express from "express";\n`,
  });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), ["js-yaml (src/boot.js)"]);
  assert.throws(() => assertDistImportsDeclared({ distDir, entry, declared }), {
    message: /1 package that is not a root `dependencies` entry[\s\S]*js-yaml \(src\/boot\.js\)/,
  });
});

test("several undeclared packages are all listed in the boot-failure message, counted in the plural", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": `import { load } from "js-yaml";\nimport chalk from "chalk";\n`,
  });
  assert.throws(() => assertDistImportsDeclared({ distDir, entry, declared }), {
    message: /imports 2 packages that are not root `dependencies` entries, so the packaged app would fail at boot[\s\S]*\n {2}js-yaml \(src\/cli\/main\.js\)\n {2}chalk \(src\/cli\/main\.js\)$/,
  });
});

test("builtins, declared packages, subpaths of declared packages and scoped packages pass", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": [
      `import fs from "node:fs";`,
      `import path from "path";`,
      `import express from "express/lib/router/index.js";`,
      `import { x } from "@jini-ai/core/dist/x.js";`,
    ].join("\n"),
  });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), []);
  assert.doesNotThrow(() => assertDistImportsDeclared({ distDir, entry, declared }));
});

test("follows #src/ subpath imports, re-exports and literal dynamic imports", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": `import { a } from "#src/features/a";\nexport * from "./b.js";\nconst c = await import("./c.js");\n`,
    "src/features/a.js": `import "dev-a";\n`,
    "src/cli/b.js": `export { y } from "dev-b";\n`,
    "src/cli/c.js": `const m = await import("dev-c");\n`,
  });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), [
    "dev-a (src/features/a.js)",
    "dev-b (src/cli/b.js)",
    "dev-c (src/cli/c.js)",
  ]);
});

test("follows compiled plugin adapters and checks their runtime packages", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": `import "#plugin-adapters/default-chart";`,
    "plugin-adapters/default-chart.js": `import "@jini-ai/core";\nimport "dev-adapter-helper";`,
  });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), [
    "dev-adapter-helper (plugin-adapters/default-chart.js)",
  ]);
  assert.doesNotThrow(() => assertDistImportsDeclared({ distDir, entry, declared: new Set([...declared, "dev-adapter-helper"]) }));
});

test("files unreachable from the entry are not checked; comments and a local `require` are not imports", () => {
  const { distDir, entry } = fakeDist({
    "src/cli/main.js": `// import "dev-commented";\n/* import x from "dev-block"; */\nconst require = (c) => c;\nrequire("backup");\nexport const ok = 1;\n`,
    "src/platform/db/drizzle.config.js": `import { defineConfig } from "drizzle-kit";\n`,
  });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), []);
});

test("a missing relative target is reported rather than silently skipped", () => {
  const { distDir, entry } = fakeDist({ "src/cli/main.js": `import "./gone.js";\n` });
  assert.deepEqual(undeclaredDistImports({ distDir, entry, declared }), ["./gone.js (src/cli/main.js: file not found)"]);
});

test("the compiled daemon supervisor pulls no package outside root `dependencies` (0.1.26: dev-only tsx resolve failed every build)", () => {
  // The real source, compiled on its own: its relative imports are absent here, so only bare packages count.
  const repo = path.resolve(import.meta.dirname, "../../..");
  const source = fs.readFileSync(path.join(repo, "apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts"), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { distDir } = fakeDist({ "src/server/runtime/lifecycle/daemon-supervisor.js": compiled });
  const rootDeps = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8")).dependencies));
  const entry = path.join(distDir, "src/server/runtime/lifecycle/daemon-supervisor.js");
  const packages = undeclaredDistImports({ distDir, entry, declared: rootDeps }).filter(problem => !problem.endsWith("file not found)"));
  assert.deepEqual(packages, []);
});

// desktop 0.1.27 CI: the shipped server's local-site launcher resolved "tsx/cli" (a devDependency)
// for its dev-only watch mode, so the packaging guard refused every build. Dev-only launchers hand
// that path in from development/scripts/dev.mjs instead; the shipped file must name no dev package.
test("the website's local-site launcher references no dev-only package the packaged app lacks", async () => {
  const { runtimeImportReferences } = await import("@jini-ai/devops/packaging/electron/typescript");
  const file = path.resolve(import.meta.dirname, "../../website/src/server/runtime/lifecycle/local-site-process.ts");
  const refs = runtimeImportReferences({ compiler: ts, file, source: fs.readFileSync(file, "utf8") });
  const bare = refs.filter(ref => !ref.typeOnly && !ref.specifier.startsWith(".") && !ref.specifier.startsWith("#") && !ref.specifier.startsWith("node:"));
  assert.deepEqual(bare.filter(ref => /^tsx(\/|$)/.test(ref.specifier)).map(ref => `${ref.specifier}:${ref.line}`), []);
});

// D0a/D0b (desktop extraction): the pure contracts the shell shares with the website live in
// `@tovu/contracts`, and its log helpers in `@jini-ai/observability`; the packaged app resolves both like
// any other dependency. A relative path into `website/src` for one of them would need the second staged
// copy of the website that D0c2 removes.
const MOVED_WEBSITE_MODULES = [
  "assistant/daemon-exit-codes",
  "assistant/assistant-subagents-policy",
  "contracts/core/hosted-sign-in-links",
  "contracts/core/host-signals",
  "contracts/core/assistant-native-fallbacks",
  "contracts/headless/index",
  "contracts/headless/assistant-subagents-policy",
  "platform/server-logs/redact-local-text",
  "platform/server-logs/console-tee",
  "server/runtime/lifecycle/assistant-daemon-connection",
];
const WEBSITE_CONTRACT_PATHS = new RegExp(`['"](?:\\.\\./)+website/src/(?:${MOVED_WEBSITE_MODULES.join("|")})[^'"]*['"]`);

function desktopSourceFiles({ root }: { root: string }): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|cts)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
    }
  };
  for (const sub of ["src", "scripts", "bin"]) if (fs.existsSync(path.join(root, sub))) walk(path.join(root, sub));
  return out;
}

test("no desktop source file imports the website's contracts or daemon exit codes by relative path", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const offenders = desktopSourceFiles({ root })
    .filter(file => WEBSITE_CONTRACT_PATHS.test(fs.readFileSync(file, "utf8")))
    .map(file => path.relative(root, file));
  assert.deepEqual(offenders, []);
});
