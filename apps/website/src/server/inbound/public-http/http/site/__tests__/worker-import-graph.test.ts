import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import ts from "typescript";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { importSpecifiers } from "../../../../../../__tests__/support/import-specifiers.js";

/**
 * @file Guards the cold-start cost of the theme render sandbox: each render spawns a fresh worker
 * (see `worker-sandbox.ts`), and that worker loads its entry file's whole import graph under a
 * 64 MB heap before it can render a byte. When the workers imported `render.ts`'s value imports
 * through feature barrels (`#src/features/post/index`, `#src/features/media/index`,
 * `#src/features/theme/index`), every render also loaded the DB kernels (kysely, drizzle-orm,
 * better-sqlite3, pg, pglite), the S3 blob client and the CMS/agentic packages: ~990 modules and
 * 3.5-5.4s per render at load 10 (5.8-33s under heavier load), past the 5s render budget.
 *
 * A wall-clock assertion would be flaky under machine load, so this checks the cause instead: the
 * modules a worker entry actually loads, booted the same way the sandbox boots it (tsx's CJS
 * register, then `require` of the absolute `.ts` path). The entry throws its own "must run inside a
 * worker_threads Worker" error because it is not inside a worker thread; that runs after every
 * static import has evaluated, so the whole graph is in `require.cache` (minus the entry itself,
 * which Node evicts because its evaluation threw).
 */

const require = createRequire(import.meta.url);
const SITE_DIR = path.join(import.meta.dirname, "..");

/**
 * Where each graph-loading child writes its own V8 profile. The child loads whole route graphs through
 * tsx's CJS hook and exercises none of it; letting its profile land in the runner's aggregation
 * directory merges a never-run CJS copy (esbuild's `__copyProps` getters and every export getter) into
 * the coverage of each route file it loaded, an artifact no behaviour test can ever cover.
 * See `childProcessCoverageEnv` for why the variable must be redirected rather than deleted.
 */
const GRAPH_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "worker-import-graph-coverage-"));
after(() => fs.rmSync(GRAPH_COVERAGE_DIR, { recursive: true, force: true }));

/** Conservatively inspect both Node export conditions, including source imports with .js suffixes.
 * Declaration candidates are denied: stopping at types could hide the executable's deferred imports.
 * Unresolved edges fail closed; the maintained TS resolver owns package/import-map semantics.
 */
function resolveProductionImports({ fromFile, specifier }: { fromFile: string; specifier: string }, _options = {}): string[] {
  if (isBuiltin(specifier)) return [];
  const files = new Set<string>();
  const host: ts.ModuleResolutionHost = { ...ts.sys, fileExists: file => !/\.d\.[cm]?ts$/.test(file) && ts.sys.fileExists(file) };
  for (const mode of [ts.ModuleKind.ESNext, ts.ModuleKind.CommonJS] as const) {
    const resolved = ts.resolveModuleName(specifier, fromFile, {
      moduleResolution: ts.ModuleResolutionKind.NodeNext, module: ts.ModuleKind.NodeNext, allowJs: true, resolveJsonModule: true,
    }, host, undefined, undefined, mode).resolvedModule;
    if (resolved) files.add(resolved.resolvedFileName);
  }
  assert.ok(files.size > 0, `cannot resolve production edge ${fromFile} -> ${specifier}`);
  return [...files];
}

/** Inspect all reachable production source, including deferred edges that Module._load never sees.
 * The visited set bounds cycles. O(n + e) scan for n source bytes and e import edges, plus resolution.
 */
function sourceRootBarrelImports({ entry }: { entry: string }, _options = {}): string[] {
  const pending = [entry];
  const visited = new Set<string>();
  const offenders: string[] = [];
  for (const file of pending) {
    if (visited.has(file)) continue;
    visited.add(file);
    const source = fs.readFileSync(file, "utf8");
    for (const specifier of importSpecifiers({ source }, { runtimeOnly: true, fileName: file })) {
      if (/^@jini-ai\/[^/]+$/.test(specifier)) {
        offenders.push(`${file} -> ${specifier}`);
        continue;
      }
      const resolved = resolveProductionImports({ fromFile: file, specifier });
      pending.push(...resolved.filter(file => /\.[cm]?[jt]sx?$/.test(file)));
    }
  }
  return offenders.sort();
}

/** Packages a template render never needs; any one of them means a barrel import leaked the server graph in. */
const FORBIDDEN_IN_WORKER = [
  "/node_modules/kysely/",
  "/node_modules/drizzle-orm/",
  "/node_modules/better-sqlite3/",
  "/node_modules/@electric-sql/pglite/",
  "/node_modules/pg/",
  "/node_modules/aws4fetch/",
  "/Jini/packages/db/",
  // Even verified-origin is unnecessary once render-time rules use pure leaves.
  "/Jini/packages/http-kit/",
  // The same packages as installed from npm (a deployed build has no `/Jini/packages/` checkout).
  "/node_modules/@jini-ai/db/",
  "/node_modules/@jini-ai/http-kit/",
];

// Pure handle leaves are render dependencies; the agent core/root barrels are not.
const FORBIDDEN_AGENTIC_BARRELS = /\/(?:packages\/agentic|node_modules\/@jini-ai\/agentic)\/(?:src|dist)\/(?:core\/)?index\.[jt]s$/;

/** Match both source-checkout and installed-package graphs, including submission/descriptor validation.
 * Render-time attribute rules live in the shared field registry, not the submission validator. */
const FORBIDDEN_FORM_SERVICES = /\/(?:packages\/cms|node_modules\/@jini-ai\/cms)\/(?:src|dist)\/forms\/(?:write-service\.|submit-service\.|repo[./]|forms\.|descriptor-rules\.)/;

/** Cloud 2026-10-28: 161 Handlebars / 119 Liquid, before removing forms/descriptor-rules above.
 * Added render dependencies: theme font-links/public-page-security-headers and their resource
 * contract (0e3cd2128), site-timezone date-label (70fdeb1a9), form field-length-caps (d6d0618b0),
 * and CMS plugin-export/consent-category/server-fragment (9ed0d7d5d). They produce or validate
 * rendered HTML; retain a small margin for them while banning non-rendering forms code explicitly.
 */
// raised by 10 for the render.ts split into feature files (no new code); owner 2026-11-16
// +1 (merge-a 2026-11-16): Jini core's text barrel now carries format-byte-size.js (6f8dc8c24, "one byte-size
// label in core/text"), which the Handlebars worker loads through that barrel; no Tovu module was added.
// The CSS-value allowlists now share one @jini-ai/cms/html/style-values leaf (R5b), including
// safeTextAlign/safeAspectRatio and the four allowlists previously split into a local platform file.
// +1 (href-standard 2026-11-17): the theme tier's `safeHref` copy (inside already-loaded `render-contract.ts`) was replaced by
// Jini's one href standard, `@jini-ai/cms/navigation/href` (a dependency-free leaf, one file); the barrel is not an option here.
// +1 (R5a): the managed document template now lives in CMS presentation/document-shell.
// +4 (W3 CRP-11 2026-11-25): post-body, template-render-data, entry-lists and blocks moved to
// `@jini-ai/cms/public-http/http/site/render/*` behind injected ports; each host file stays as the real
// binding of host renderers/copy/money, so each now loads as host binding + one Jini leaf. No new
// rendering behaviour and no non-rendering package (the database/blob/agent pins above still hold).
// +2 (merge-24 CRP sheets, 7ae6ddb4a1): `render/content-html.ts` and `render/page-body.ts` became host
// bindings over `@jini-ai/cms/public-http/http/site/render/{content-html,page-body}` (one Jini leaf each),
// the same host-binding + leaf shape as the +4 above. `render/components/marketing.ts` moved to the Jini
// `render/components/marketing` leaf at the same time (net 0). Diffed against merge-23: no other module changed.
// +1 (merge-1202 run4, Jini 0.7.5 0dc9dac04): `@jini-ai/cms/posts/slug` imports `trimCharsEnd` from the
// dependency-free leaf `@jini-ai/core/primitives/trim-chars` (one file, no imports) instead of the primitives
// barrel that cost +25 on next.2. No database, blob or agent module was added (the pins above still hold).
const WORKER_MODULE_BUDGETS = {
  "handlebars-worker.ts": 186,
  "liquid-worker.ts": 143,
} as const;

/** Loads one entry in a bounded child, preserving errors so incomplete graphs cannot pass.
 * Runtime edges include cached imports and transitive re-exports. Exits after flushing the graph
 * so feature timers cannot retain the child. O(m + e) bookkeeping for m modules and e load edges.
 */
function loadWorkerGraph(workerFile: string): { entryError: string; modules: string[]; rootBarrelImports: string[] } {
  const script = `
    require(${JSON.stringify(require.resolve("tsx/cjs/api"))}).register();
    // Observe actual runtime edges, including transitive re-exports and cached imports.
    const Module = require("node:module");
    const load = Module._load;
    const rootBarrelImports = [];
    Module._load = function(specifier, parent, ...args) {
      if (/^@jini-ai\\/[^/]+$/.test(specifier)) {
        rootBarrelImports.push(parent.filename + " -> " + specifier);
      }
      return load.call(this, specifier, parent, ...args);
    };
    let entryError = "";
    try { require(${JSON.stringify(path.resolve(SITE_DIR, workerFile))}); } catch (error) { entryError = String(error.message); }
    process.stdout.write(JSON.stringify({ entryError, modules: Object.keys(require.cache), rootBarrelImports }), () => process.exit(0));
  `;
  const out = execFileSync(process.execPath, ["-e", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, env: childProcessCoverageEnv(GRAPH_COVERAGE_DIR) });
  return JSON.parse(out) as { entryError: string; modules: string[]; rootBarrelImports: string[] };
}

for (const workerFile of ["handlebars-worker.ts", "liquid-worker.ts"] as const) {
  test(`${workerFile} source graph contains no @jini-ai package roots, including deferred imports`, () => {
    const offenders = sourceRootBarrelImports({ entry: path.resolve(SITE_DIR, workerFile) });
    assert.deepEqual(offenders, [], `${workerFile} names @jini-ai root barrels; use narrow export subpaths:\n${offenders.join("\n")}`);
  });

  test(`${workerFile} loads no database, blob-store or agent packages`, () => {
    const { entryError, modules, rootBarrelImports } = loadWorkerGraph(workerFile);
    // Any other error means an import failed part-way and the graph below would be incomplete.
    assert.equal(entryError, `${workerFile} must run inside a worker_threads Worker`);
    assert.deepEqual(rootBarrelImports, [],
      `${workerFile} loaded @jini-ai root barrels; use narrow export subpaths:\n${rootBarrelImports.join("\n")}`);
    assert.deepEqual(modules.filter((module) => FORBIDDEN_AGENTIC_BARRELS.test(module)), [],
      `${workerFile} loaded the agentic core/root barrel`);
    const leaked = FORBIDDEN_IN_WORKER.filter((needle) => modules.some((m) => m.includes(needle)));
    assert.deepEqual(leaked, [], `${workerFile} pulled in ${leaked.join(", ")} (${modules.length} modules loaded)`);
    const formServices = modules.filter((module) => FORBIDDEN_FORM_SERVICES.test(module));
    assert.deepEqual(formServices, [], `${workerFile} pulled in forms services: ${formServices.join(", ")}`);
    // tsx and its esbuild transpiler are development-loader overhead, absent from deployed JS workers.
    // A linked Jini checkout (`npm run link:jini`) carries its own node_modules, so a dependency both repos
    // install (parse5, entities) is loaded from two physical copies. A registry install has one; count each
    // dependency file once, by its path under the last node_modules, so the budget measures the real graph.
    const renderingModules = [...new Set(modules
      .filter((module) => !/\/node_modules\/(?:tsx|esbuild)\//.test(module))
      .map((module) => module.slice(Math.max(0, module.lastIndexOf("/node_modules/")))))];
    const budget = WORKER_MODULE_BUDGETS[workerFile];
    assert.ok(renderingModules.length <= budget,
      `${workerFile} loaded ${renderingModules.length} rendering modules (budget ${budget})`);
  });
}

for (const [statement, rootImport] of [
  ['import "./leaf.js";', 'import "@jini-ai/core";'],
  ['export * from "./leaf.js";', 'export * from "@jini-ai/core";'],
  ['function deferred() { return require("./leaf.js"); }', 'function deferred() { return require("@jini-ai/core"); }'],
  ['function deferred() { return import("./leaf.js"); }', 'function deferred() { return import("@jini-ai/core"); }'],
]) {
  test(`source graph follows unexecuted production edges: ${statement}`, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worker-import-graph-")));
    try {
      const entry = path.join(root, "entry.ts");
      const leaf = path.join(root, "leaf.ts");
      fs.writeFileSync(entry, `import type { X } from "@jini-ai/core"; ${statement}`);
      fs.writeFileSync(leaf, `import "./entry.js"; ${rootImport}`);
      assert.deepEqual(sourceRootBarrelImports({ entry }), [`${leaf} -> @jini-ai/core`]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("source graph follows executable imports inside TSX instead of treating JSX text as code", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worker-tsx-import-")));
  try {
    const entry = path.join(root, "entry.tsx");
    const leaf = path.join(root, "leaf.js");
    fs.writeFileSync(entry, `const note = <p>Don't call require("jsx-text")</p>;
      const panel = <div>{import("./leaf.js")}</div>;`);
    fs.writeFileSync(leaf, 'import "@jini-ai/core";');
    assert.deepEqual(sourceRootBarrelImports({ entry }), [`${leaf} -> @jini-ai/core`]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const statement of ['import "conditional-leaf";', 'export * from "conditional-leaf";', 'function deferred() { return import("conditional-leaf"); }']) {
  test(`source graph inspects conditional ESM executables behind declarations: ${statement}`, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worker-conditional-import-")));
    try {
      const entry = path.join(root, "entry.ts");
      const pkg = path.join(root, "node_modules/conditional-leaf");
      const esm = path.join(pkg, "esm.mjs");
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(entry, statement);
      fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "conditional-leaf", exports: {
        types: "./index.d.ts", import: "./esm.mjs", require: "./cjs.cjs",
      } }));
      fs.writeFileSync(path.join(pkg, "index.d.ts"), "export {}; ");
      fs.writeFileSync(esm, 'import "@jini-ai/core";');
      fs.writeFileSync(path.join(pkg, "cjs.cjs"), "module.exports = {}; ");
      assert.deepEqual(sourceRootBarrelImports({ entry }), [`${esm} -> @jini-ai/core`]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("source graph refuses executable edges that resolve only to declarations", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worker-declaration-import-")));
  try {
    const entry = path.join(root, "entry.ts");
    const pkg = path.join(root, "node_modules/declaration-only");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(entry, 'function deferred() { return import("declaration-only"); }');
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "declaration-only", types: "./index.d.ts" }));
    fs.writeFileSync(path.join(pkg, "index.d.ts"), "export {}; ");
    assert.throws(() => sourceRootBarrelImports({ entry }), /cannot resolve production edge/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("public page requests do not load feature-wide barrels or assistant tools", () => {
  const { entryError, modules, rootBarrelImports } = loadWorkerGraph("../../routes/site/pages.ts");
  assert.equal(entryError, "");
  assert.deepEqual(rootBarrelImports.filter((edge) => edge.includes("/apps/website/src/")), [],
    `public page requests loaded @jini-ai root barrels:\n${rootBarrelImports.join("\n")}`);
  const heavyBarrels = modules.filter((module) => /\/apps\/website\/src\/(?:assistant|features\/(?:post|members|media|theme|presentation|comments))\/index\.ts$/.test(module));
  assert.deepEqual(heavyBarrels, [], `public page requests loaded feature barrels:\n${heavyBarrels.join("\n")}`);
  assert.deepEqual(modules.filter(module => module.endsWith("/server/inbound/shared/admin-failure.ts")), []);
});

for (const entry of [
  "../../routes/site/products.ts", "../../routes/site/media-rendition.ts",
  "../../routes/site/member-pages.ts", "../../routes/content/posts/get-by-slug.ts",
  "../../middleware/site-consent.ts", "../../middleware/theme-preview-switcher.ts",
  "../../routes/site/seo-documents.ts", "../../middleware/theme-static-assets.ts",
  "../../middleware/theme-preview-refresh.ts", "../../routes/plugin-contributions.ts",
]) {
  test(`${entry} keeps public reads separate from feature-wide write/tool barrels`, () => {
    const { entryError, modules } = loadWorkerGraph(entry);
    assert.equal(entryError, "");
    const heavyBarrels = modules.filter((module) => /\/apps\/website\/src\/(?:assistant|features\/(?:post|members|media|theme|presentation))\/index\.ts$/.test(module));
    assert.deepEqual(heavyBarrels, [], `${entry} loaded feature barrels:\n${heavyBarrels.join("\n")}`);
    assert.deepEqual(modules.filter((module) => module.endsWith("/contracts/core/index.ts")), [],
      `${entry} loaded the entire core contract barrel`);
  });
}

test("visitor publication uses narrow package entries on public HTML responses", () => {
  const { entryError, modules, rootBarrelImports } = loadWorkerGraph("../../middleware/published-webmcp.ts");
  assert.equal(entryError, "");
  const hostRoots = rootBarrelImports.filter((edge) => edge.includes("/apps/website/src/"));
  assert.deepEqual(hostRoots, [], `visitor publication loaded @jini-ai root barrels:\n${hostRoots.join("\n")}`);
  assert.deepEqual(modules.filter(module => module.endsWith("/server/inbound/shared/admin-failure.ts")), []);
});
