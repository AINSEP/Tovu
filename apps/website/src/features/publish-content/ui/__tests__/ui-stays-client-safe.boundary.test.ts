/**
 * @file Task 11 of the publish-content (Publish Content) feature — the architecture check the
 * owner-level ruling behind `features/publish-content/ui/` calls for: **nothing in this folder may
 * reach server code, and nothing in it may reach React.**
 *
 * Modeled on `../../__tests__/post-no-direct-registry-import.boundary.test.ts` (see that file for
 * why a test exists in ADDITION to `.dependency-cruiser.mjs`: `check:boundaries` is already red for
 * unrelated reasons and cannot signal one more violation, and it only covers `apps/website` anyway,
 * where this rule's real victim — the admin build — is not).
 *
 * ## Why each rule exists, concretely
 *
 * 1. **Reachability (`index.ts` closure stays inside `ui/`).** `apps/admin/tsconfig.json` includes
 *    exactly `ui/index.ts` and whatever its imports reach. `planner.ts` transitively imports
 *    `node:crypto` and `#src/...` subpath specifiers; admin has neither `@types/node` nor a `#src`
 *    path mapping. One `import type { … } from "../planner.js"` in a file `index.ts` reaches is
 *    enough to break `npx tsc --noEmit` in `apps/admin` — with an error pointing at a website file,
 *    which is a confusing morning for whoever hits it. The one permitted edge leaves the folder
 *    for the report contract, a dependency-free neutral DTO module shared with the HTTP boundary.
 *    It now lives in Jini Core (`@jini-ai/core/contracts/site/cms-publish-content`), so the edge is
 *    that exact specifier, type-only — admin resolves `@jini-ai/*` through its own node_modules.
 * 2. **No server value imports, anywhere under `ui/`.** Even a file outside the `index.ts` closure
 *    must not pull `node:*`, a repo, `planner.ts` or `baseline-repo.ts` in at runtime: the whole
 *    folder is shipped into a browser bundle by admin's Vite, and Vite resolves by directory, not by
 *    tsconfig `include`. The neutral report-contract leaf is the only exception.
 * 3. **No React, not even type-only, and no `.tsx`.** Admin dedupes React across five copies
 *    (`apps/admin/vite.config.ts` `resolve.dedupe`, because each `@jini-ai/*` package bundles its
 *    own); a React dependency declared under `apps/website` would sit outside that dedupe and hand a
 *    component one instance's hooks against another instance's null dispatcher. `apps/website/src`
 *    also contains zero `.tsx` files and the root tsconfig has no `"jsx"` setting, so a component
 *    here would force JSX config and React into the server package permanently.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const UI_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_FILE = path.join(UI_ROOT, "index.ts");
const REPORT_CONTRACT_SPECIFIER = "@jini-ai/core/contracts/site/cms-publish-content";
/** The published module behind the specifier; resolved from this test process (Node ESM). */
const REPORT_CONTRACT_FILE = fileURLToPath(import.meta.resolve(REPORT_CONTRACT_SPECIFIER));

/** K5 — the neutral mechanics live here now; this folder is only the host binding over it. The one bare
 *  package specifier allowed to leave `ui/` (see the closure test below for why it is client-safe). */
const NEUTRAL_UI_SPECIFIER = "@jini-ai/cms/publish/content/ui";
const NEUTRAL_UI_FILE = fileURLToPath(import.meta.resolve(NEUTRAL_UI_SPECIFIER));
const NEUTRAL_UI_ROOT = path.dirname(NEUTRAL_UI_FILE);
const SEPARATE_REPORT_ROW = path.join(NEUTRAL_UI_ROOT, "PublishContentReportRow");

const REACT_SPECIFIER_PATTERN = /^react(-dom)?(\/|$)/;

/** Value-import specifiers that would put server-only code into a browser bundle. Checked as
 *  prefixes/patterns rather than a resolved-path test so a specifier this repo cannot resolve from
 *  a test process (`#src/...`) is still caught. */
const SERVER_VALUE_IMPORT_PATTERNS: ReadonlyArray<{ readonly label: string; readonly test: (spec: string) => boolean }> = [
  { label: "a node: builtin", test: (s) => s.startsWith("node:") },
  { label: "a #src/… server subpath", test: (s) => s.startsWith("#src/") },
  { label: "better-sqlite3", test: (s) => s === "better-sqlite3" || s.startsWith("better-sqlite3/") },
  { label: "a @jini-ai/… package", test: (s) => s.startsWith("@jini-ai/") },
];
// A RELATIVE specifier leaving `ui/` (planner.ts, baseline-repo.ts, run-repo.ts, apply-loop.ts —
// every one of them server code) is caught by the resolved-path branch below instead, which does
// not need a pattern.

interface ModuleEdge {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

function edgesInSource(source: string): readonly ModuleEdge[] {
  const parsed = ts.createSourceFile("fixture.ts", source, ts.ScriptTarget.Latest, true);
  const edges: ModuleEdge[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly = Boolean(clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 && bindings.elements.every(e => e.isTypeOnly)));
      edges.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.exportClause;
      const typeOnly = Boolean(node.isTypeOnly || (bindings && ts.isNamedExports(bindings) &&
        bindings.elements.length > 0 && bindings.elements.every(e => e.isTypeOnly)));
      edges.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      edges.push({ specifier: node.arguments[0].text, typeOnly: false });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      edges.push({ specifier: node.argument.literal.text, typeOnly: true });
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return edges;
}

function edgesOf(file: string): readonly ModuleEdge[] {
  return edgesInSource(fs.readFileSync(file, "utf8"));
}

/** Resolves a relative `.js` specifier back to the `.ts` file it was written against (both TS
 *  programs that compile this folder use `.js` extensions — the root's `moduleResolution: nodenext`
 *  requires them, admin's `bundler` tolerates them). Returns `null` for a bare specifier. */
function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const joined = path.resolve(path.dirname(fromFile), specifier);
  return joined.endsWith(".js") ? `${joined.slice(0, -".js".length)}.ts` : joined.endsWith(".ts") ? joined : `${joined}.ts`;
}

function collectUiFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectUiFiles(full, out);
    else if (full.endsWith(".ts") || full.endsWith(".tsx") || full.endsWith(".js")) out.push(full);
  }
}

const UI_FILES = (() => {
  const out: string[] = [];
  collectUiFiles(UI_ROOT, out);
  const installed: string[] = [];
  collectUiFiles(NEUTRAL_UI_ROOT, installed);
  return out.concat(installed.filter(file => (file.endsWith(".js") || file.endsWith(".d.ts")) &&
    file !== `${SEPARATE_REPORT_ROW}.js` && file !== `${SEPARATE_REPORT_ROW}.d.ts`));
})();

function relative(file: string): string {
  return path.relative(UI_ROOT, file);
}

test("the boundary test found the host sources and installed neutral entrypoints", () => {
  // Without this, every assertion below would vacuously pass on an empty list — the exact failure
  // mode a sibling agent shipped tonight.
  const hostFiles = UI_FILES.filter(file => file.startsWith(`${UI_ROOT}${path.sep}`));
  assert.ok(hostFiles.length >= 4, `expected features/publish-content/ui/ to hold source files, found ${hostFiles.length}`);
  assert.ok(UI_FILES.includes(INDEX_FILE), "features/publish-content/ui/index.ts must exist — it is the admin package's entrypoint");
  assert.ok(UI_FILES.includes(NEUTRAL_UI_FILE), "the installed neutral runtime entrypoint must be scanned");
  assert.ok(UI_FILES.includes(path.join(NEUTRAL_UI_ROOT, "index.d.ts")), "the installed neutral declarations must be scanned");
});

test("features/publish-content/ui/ contains no .tsx file", () => {
  const tsx = UI_FILES.filter((file) => file.endsWith(".tsx")).map(relative);
  assert.deepEqual(
    tsx,
    [],
    `features/publish-content/ui/ must stay pure TypeScript — React components belong in apps/admin. Found: ${tsx.join(", ")}`
  );
});

test("no file under features/publish-content/ui/ imports React, not even type-only", () => {
  const offenders: string[] = [];
  for (const file of UI_FILES) {
    for (const edge of edgesOf(file)) {
      if (REACT_SPECIFIER_PATTERN.test(edge.specifier)) offenders.push(`${relative(file)} -> ${edge.specifier}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "features/publish-content/ui/ must never depend on React: apps/admin dedupes React across five copies " +
      "(vite.config.ts resolve.dedupe) and a copy declared under apps/website would sit outside that dedupe. " +
      `Found: ${offenders.join(", ")}`
  );
});

test("no file under features/publish-content/ui/ takes a VALUE import on server code", () => {
  const offenders: string[] = [];
  for (const file of UI_FILES) {
    for (const edge of edgesOf(file)) {
      if (edge.typeOnly) continue;
      const resolved = resolveRelative(file, edge.specifier);
      if (resolved !== null) {
        const root = file.startsWith(`${UI_ROOT}${path.sep}`) ? UI_ROOT : NEUTRAL_UI_ROOT;
        if (!resolved.startsWith(`${root}${path.sep}`)) {
          offenders.push(`${relative(file)} -> ${edge.specifier} (a module outside features/publish-content/ui/)`);
        }
        continue;
      }
      if (edge.specifier === NEUTRAL_UI_SPECIFIER) continue;
      const hit = SERVER_VALUE_IMPORT_PATTERNS.find((rule) => rule.test(edge.specifier));
      if (hit) offenders.push(`${relative(file)} -> ${edge.specifier} (${hit.label})`);
      else offenders.push(`${relative(file)} -> ${edge.specifier} (an unvetted bare package)`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "features/publish-content/ui/ is bundled into the admin SPA by Vite, which resolves by directory rather than " +
      `by tsconfig include — a value edge out of this folder ships server code to a browser. Found: ${offenders.join(", ")}`
  );
});

test("everything reachable from index.ts stays in ui/ or the one neutral report-contract leaf", () => {
  const visited = new Set<string>();
  const escapes: string[] = [];
  const queue = [INDEX_FILE];

  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const edge of edgesOf(file)) {
      if (edge.specifier === REPORT_CONTRACT_SPECIFIER && edge.typeOnly) continue;
      if (edge.specifier === NEUTRAL_UI_SPECIFIER) continue;
      const resolved = resolveRelative(file, edge.specifier);
      if (
        resolved === null ||
        !resolved.startsWith(`${UI_ROOT}${path.sep}`)
      ) {
        escapes.push(`${relative(file)} -> ${edge.specifier}`);
        continue;
      }
      queue.push(resolved);
    }
  }

  assert.deepEqual(
    escapes,
    [],
    "apps/admin's tsconfig includes ui/index.ts and whatever it reaches. The neutral report DTO is " +
      `the only allowed leaf outside ui/. Found: ${escapes.join(", ")}`
  );
  assert.ok(visited.size >= 3, `expected index.ts to reach this folder's modules, walked only ${visited.size}`);
});

test("the shared report contract is a dependency-free client-safe leaf, not a planner mirror", () => {
  assert.ok(fs.existsSync(REPORT_CONTRACT_FILE));
  assert.deepEqual(edgesOf(REPORT_CONTRACT_FILE), [], "the neutral DTO must not import server or UI implementation code");
  assert.ok(fs.existsSync(NEUTRAL_UI_FILE), "the neutral @jini-ai/cms/publish/content/ui subpath must be built");
  assert.equal(
    fs.existsSync(path.join(UI_ROOT, "planner-contract-check.ts")),
    false,
    "the hand-maintained planner/UI assignability checker must stay deleted"
  );
});

test("the client boundary sees side-effect, re-export and dynamic imports while ignoring comments", () => {
  for (const source of [
    'import "../planner.js";', 'export * from "../planner.js";', 'await import("../planner.js");',
  ]) {
    assert.deepEqual(edgesInSource(source), [{ specifier: "../planner.js", typeOnly: false }]);
    assert.equal(resolveRelative(INDEX_FILE, "../planner.js"), path.resolve(UI_ROOT, "../planner.ts"));
  }
  assert.deepEqual(edgesInSource('import "node:fs";'), [{ specifier: "node:fs", typeOnly: false }]);
  assert.deepEqual(edgesInSource('import type { X } from "../report-contract.js";'),
    [{ specifier: "../report-contract.js", typeOnly: true }]);
  assert.deepEqual(edgesInSource('type Element = import("react").ReactElement;'),
    [{ specifier: "react", typeOnly: true }]);
  assert.deepEqual(edgesInSource('// import "node:fs";'), []);
});

test("the neutral publish-content-ui closure the host binding imports is itself client-safe", () => {
  // The host's `ui/` closure may leave the folder only through NEUTRAL_UI_SPECIFIER, so what THAT module
  // reaches is part of the admin bundle: it must stay inside its own folder, with no bare package
  // (no React, no node:*, no server code) — its report-contract import is type-only and erased in dist.
  const visited = new Set<string>();
  const escapes: string[] = [];
  const queue = [NEUTRAL_UI_FILE];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const edge of edgesOf(file)) {
      const target = path.resolve(path.dirname(file), edge.specifier);
      if (!edge.specifier.startsWith(".") || !target.startsWith(`${NEUTRAL_UI_ROOT}${path.sep}`)) {
        escapes.push(`${path.basename(file)} -> ${edge.specifier}`);
      } else queue.push(target);
    }
  }
  assert.deepEqual(escapes, [], "the neutral module may not depend on anything outside its folder at runtime");
  assert.ok(visited.size >= 6, `expected the neutral index to reach its modules, walked only ${visited.size}`);
});

test("the client boundary distinguishes erased named imports from mixed and default value imports", () => {
  const cases = [
    ['import { type A, type B } from "../server.js";', true],
    ['import { type A, B } from "../server.js";', false],
    ['import { A, type B } from "../server.js";', false],
    ['import Default, { type A } from "../server.js";', false],
    ['import Default from "../server.js";', false],
    ['import * as server from "../server.js";', false],
    ['import {} from "../server.js";', false],
    ['import type * as Server from "../server.js";', true],
  ] as const;
  for (const [source, typeOnly] of cases) {
    assert.deepEqual(edgesInSource(source), [{ specifier: "../server.js", typeOnly }], source);
  }
});

test("the client boundary distinguishes erased re-exports from mixed and namespace value exports", () => {
  const cases = [
    ['export { type A, type B } from "../server.js";', true],
    ['export { type A, B } from "../server.js";', false],
    ['export { A, type B } from "../server.js";', false],
    ['export type { A } from "../server.js";', true],
    ['export type * from "../server.js";', true],
    ['export * as server from "../server.js";', false],
    ['export {} from "../server.js";', false],
  ] as const;
  for (const [source, typeOnly] of cases) {
    assert.deepEqual(edgesInSource(source), [{ specifier: "../server.js", typeOnly }], source);
  }
  assert.deepEqual(edgesInSource("const local = 1; export { local }; export type Local = number;"), []);
});

test("the client boundary sees nested literal dynamic imports and import types without reading strings as code", () => {
  const source = [
    "export async function load() { return import(`node:fs`); }",
    'type Element = import("react").ReactElement;',
    'const example = "import(\'node:os\')";',
    '/* export * from "../planner.js"; */',
  ].join("\n");
  assert.deepEqual(edgesInSource(source), [
    { specifier: "node:fs", typeOnly: false },
    { specifier: "react", typeOnly: true },
  ]);
});

test("the client boundary resolves TypeScript and extensionless edges and leaves bare imports unresolved", () => {
  assert.equal(resolveRelative(INDEX_FILE, "./criteria.ts"), path.join(UI_ROOT, "criteria.ts"));
  assert.equal(resolveRelative(INDEX_FILE, "./nested/../criteria"), path.join(UI_ROOT, "criteria.ts"));
  assert.equal(resolveRelative(INDEX_FILE, "../planner"), path.resolve(UI_ROOT, "../planner.ts"));
  for (const specifier of ["node:fs", "react", "#src/platform/db", NEUTRAL_UI_SPECIFIER]) {
    assert.equal(resolveRelative(INDEX_FILE, specifier), null, specifier);
  }
});

test("the client boundary recognizes each forbidden server package without matching similar names", () => {
  const cases = [
    ["node:crypto", ["a node: builtin"]],
    ["#src/platform/db", ["a #src/… server subpath"]],
    ["better-sqlite3", ["better-sqlite3"]],
    ["better-sqlite3/lib/database", ["better-sqlite3"]],
    ["@jini-ai/cms/publish/content/planner", ["a @jini-ai/… package"]],
    ["node-like", []],
    ["#src-like/platform", []],
    ["better-sqlite3-browser", []],
    ["@jini-ai-like/cms", []],
  ] as const;
  for (const [specifier, expected] of cases) {
    assert.deepEqual(SERVER_VALUE_IMPORT_PATTERNS.filter(rule => rule.test(specifier)).map(rule => rule.label), expected, specifier);
  }
});

test("the client boundary recognizes React entrypoints and subpaths without banning similarly named packages", () => {
  for (const specifier of ["react", "react/jsx-runtime", "react-dom", "react-dom/client"]) {
    assert.equal(REACT_SPECIFIER_PATTERN.test(specifier), true, specifier);
  }
  for (const specifier of ["preact", "reactive", "react-domestic", "@example/react"]) {
    assert.equal(REACT_SPECIFIER_PATTERN.test(specifier), false, specifier);
  }
});

test("the client boundary discovers nested source files and skips test directories and non-code files", t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "publish-ui-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const names = ["index.ts", "types.d.ts", "nested/view.tsx", "nested/runtime.js", "notes.txt", "package.json", "__tests__/ignored.ts", "nested/__tests__/ignored.js"];
  for (const name of names) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  const files: string[] = [];
  collectUiFiles(root, files);
  assert.deepEqual(files.sort(), ["index.ts", "types.d.ts", "nested/view.tsx", "nested/runtime.js"].map(name => path.join(root, name)).sort());
  assert.equal(relative(path.join(UI_ROOT, "nested", "view.tsx")), path.join("nested", "view.tsx"));
});
