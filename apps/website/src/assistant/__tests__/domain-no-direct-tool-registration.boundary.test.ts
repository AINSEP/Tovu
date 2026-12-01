/** Tool registration stays in composition. Plugin consumers receive sibling services as ports.
 * Shared contracts and pure platform helpers remain ordinary imports; type-only sibling DTOs
 * cannot discover a service. Agent Plugins must not know assistant modules even through types.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const SRC_ROOT = path.join(REPO_ROOT, "apps", "website", "src");
const ASSISTANT_ROOT = path.join(REPO_ROOT, "apps", "website", "src", "assistant");

const GUARDED_TOP_LEVEL_DIRS = ["analytics", "features", "identity", "media", "navigation", "origin", "seo", "widgets"];

/** Per-file allowlist of the exact named symbols a file may value-import from
 *  `#src/assistant/index` — every other symbol (`registerToolContributor` above all) still fails
 *  the test for these files, same as for any non-exempt file. Each set is exactly what that file
 *  imports today; growing it back out to a real production need is a deliberate, reviewable edit
 *  here, not something a future rename or a copy-pasted import can slip past silently. */
const EXEMPT_FILE_SYMBOLS = new Map<string, Set<string>>([
  [path.join(SRC_ROOT, "features", "external-mcp", "tool-registrations.ts"),
    new Set(["notifyExternalMcpRosterChanged"])],
]);

const SKIP_DIR_NAMES = new Set(["node_modules", "dist", "build", "coverage", "__tests__"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);

interface ModuleEdge { specifier: string; names: string[] | null; typeOnly: boolean }

/** Split mixed clauses so a type specifier cannot hide a neighbouring value import. */
function namedEdges(elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>, typeOnly: boolean): Pick<ModuleEdge, "names" | "typeOnly">[] {
  return [true, false].flatMap(kind => {
    const names = elements.filter(item => (typeOnly || item.isTypeOnly) === kind).map(item => (item.propertyName ?? item.name).text);
    return names.length ? [{ names, typeOnly: kind }] : [];
  });
}

function importEdges(node: ts.ImportDeclaration): Pick<ModuleEdge, "names" | "typeOnly">[] {
  const clause = node.importClause;
  if (!clause?.namedBindings) return [{ names: null, typeOnly: clause?.isTypeOnly ?? false }];
  const bindings = clause.namedBindings;
  if (ts.isNamespaceImport(bindings)) return [{ names: null, typeOnly: clause.isTypeOnly }];
  const edges = namedEdges(bindings.elements, clause.isTypeOnly);
  // Empty named imports still evaluate the module unless the whole clause is type-only.
  if (clause.name || bindings.elements.length === 0) edges.push({ names: null, typeOnly: clause.isTypeOnly });
  return edges;
}

function exportEdges(node: ts.ExportDeclaration): Pick<ModuleEdge, "names" | "typeOnly">[] {
  const clause = node.exportClause;
  return clause && ts.isNamedExports(clause) && clause.elements.length > 0 ? namedEdges(clause.elements, node.isTypeOnly) : [{ names: null, typeOnly: node.isTypeOnly }];
}

/** Literal module edges in declarations, re-exports, import types and lazy loading. O(AST nodes). */
function moduleEdges(source: string): ModuleEdge[] {
  const ast = ts.createSourceFile("fixture.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edges: ModuleEdge[] = [];
  const add = (specifier: ts.Node | undefined, clauses: Pick<ModuleEdge, "names" | "typeOnly">[]) => {
    if (specifier && ts.isStringLiteralLike(specifier)) edges.push(...clauses.map(clause => ({ specifier: specifier.text, ...clause })));
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, importEdges(node));
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, exportEdges(node));
    else visitLazyEdge(node, add);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return edges;
}

function visitLazyEdge(node: ts.Node, add: (specifier: ts.Node | undefined, clauses: Pick<ModuleEdge, "names" | "typeOnly">[]) => void): void {
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    add(node.moduleReference.expression, [{ names: null, typeOnly: node.isTypeOnly }]);
  } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    add(node.argument.literal, [{ names: null, typeOnly: true }]);
  } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    ts.isIdentifier(node.expression) && node.expression.text === "require")) {
    add(node.arguments[0], [{ names: null, typeOnly: false }]);
  }
}

function runtimeEdges(source: string): Array<{ specifier: string; names: string[] | null }> {
  return moduleEdges(source).filter(edge => !edge.typeOnly).map(({ specifier, names }) => ({ specifier, names }));
}

function collectProductionFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectProductionFiles(full, out);
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
}

function collectExistingProductionFiles({ roots }: { roots: readonly string[] }, _options = {}): string[] {
  const files: string[] = [];
  for (const dir of roots) {
    if (fs.existsSync(dir)) collectProductionFiles(dir, files);
  }
  return files;
}

/** True when `child` is `parent` itself or lives beneath it. */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolvesToAssistant(fromFile: string, specifier: string): boolean {
  if (specifier === "#src/assistant" || specifier.startsWith("#src/assistant/")) return true;
  if (!specifier.startsWith(".")) return false;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  return isInside(ASSISTANT_ROOT, resolved);
}

/** Use the same classifier for real files and deliberately forbidden fixtures: a clean tree alone
 * cannot prove that the per-file allowlist rejects a newly introduced service dependency. */
function assistantDependencyOffenders({ file, source }: { file: string; source: string }, _options = {}): string[] {
  const allowedSymbols = EXEMPT_FILE_SYMBOLS.get(file);
  const offenders: string[] = [];
  for (const { specifier, names: valueNames } of runtimeEdges(source)) {
    if (!resolvesToAssistant(file, specifier)) continue;
    if (allowedSymbols) {
      if (valueNames !== null && valueNames.every((name) => allowedSymbols.has(name))) continue;
      const disallowed = valueNames?.filter((name) => !allowedSymbols.has(name)) ?? null;
      // A named clause reaching here failed every(), so its disallowed list cannot be empty.
      offenders.push(
        `${path.relative(REPO_ROOT, file)} value-imports "${specifier}"` +
          (disallowed
            ? ` — symbol(s) not in this file's allowlist: ${disallowed.join(", ")}`
            : " — clause shape not verifiable per-symbol"),
      );
      continue;
    }
    offenders.push(`${path.relative(REPO_ROOT, file)} value-imports "${specifier}"`);
  }
  return offenders;
}

test("no production file under src/{analytics,features,identity,media,navigation,origin,seo,widgets}/ value-imports from src/assistant/ (type-only ToolContributor imports are fine)", () => {
  const files = collectExistingProductionFiles({ roots: GUARDED_TOP_LEVEL_DIRS.map(dirName => path.join(SRC_ROOT, dirName)) });
  assert.ok(
    files.length > 200,
    `sanity check: expected hundreds of production files across ${GUARDED_TOP_LEVEL_DIRS.join(", ")}, found ${files.length} — a collector that silently walked nothing would make this test pass by scanning zero files`,
  );

  const offenders: string[] = [];
  for (const file of files) {
    offenders.push(...assistantDependencyOffenders({ file, source: fs.readFileSync(file, "utf8") }));
  }

  assert.deepEqual(
    offenders.sort(),
    [],
    `Domain/feature modules must not call assistant's tool-contribution registry directly — only server/tool-catalog-manifest.ts may. Offending edges:\n  ${offenders.join("\n  ")}`,
  );
});

test("the assistant allowlist permits only the named symbol in its exact owning file", () => {
  const file = path.join(SRC_ROOT, "features", "external-mcp", "tool-registrations.ts");
  assert.deepEqual(assistantDependencyOffenders({ file, source: `
    import { notifyExternalMcpRosterChanged as notify, type ToolContributor } from "#src/assistant/index";
    import { service } from "#src/platform/service";
  ` }), []);
  assert.deepEqual(assistantDependencyOffenders({ file, source: `
    import { notifyExternalMcpRosterChanged, registerToolContributor as register } from "#src/assistant/index";
  ` }), ['apps/website/src/features/external-mcp/tool-registrations.ts value-imports "#src/assistant/index" — symbol(s) not in this file\'s allowlist: registerToolContributor']);
  assert.deepEqual(assistantDependencyOffenders({
    file: path.join(SRC_ROOT, "features", "external-mcp", "other.ts"),
    source: 'import { notifyExternalMcpRosterChanged } from "#src/assistant/index";',
  }), ['apps/website/src/features/external-mcp/other.ts value-imports "#src/assistant/index"']);
});

test("an allowed named import cannot hide a default, namespace or side-effect dependency", () => {
  const file = path.join(SRC_ROOT, "features", "external-mcp", "tool-registrations.ts");
  for (const source of [
    'import registry, { notifyExternalMcpRosterChanged } from "#src/assistant/index";',
    'import * as registry from "#src/assistant/index";',
    'import "#src/assistant/index";',
    'import {} from "#src/assistant/index";',
    'export * as registry from "#src/assistant/index";',
  ]) {
    assert.deepEqual(assistantDependencyOffenders({ file, source }),
      ['apps/website/src/features/external-mcp/tool-registrations.ts value-imports "#src/assistant/index" — clause shape not verifiable per-symbol'], source);
  }
});

test("module edges retain original names and separate mixed value and type clauses", () => {
  assert.deepEqual(moduleEdges(`
    import { type ToolContributor as Dto, registerToolContributor as register } from "#src/assistant/index";
    export { type ToolContributor as Dto, notifyExternalMcpRosterChanged as notify } from "#src/assistant/index";
    type Contract = import("#src/assistant/index").ToolContributor;
    import type * as Registry from "#src/assistant/index";
    import registry = Local.Registry;
    require(variableName);
    import(variableName);
  `), [
    { specifier: "#src/assistant/index", names: ["ToolContributor"], typeOnly: true },
    { specifier: "#src/assistant/index", names: ["registerToolContributor"], typeOnly: false },
    { specifier: "#src/assistant/index", names: ["ToolContributor"], typeOnly: true },
    { specifier: "#src/assistant/index", names: ["notifyExternalMcpRosterChanged"], typeOnly: false },
    { specifier: "#src/assistant/index", names: null, typeOnly: true },
    { specifier: "#src/assistant/index", names: null, typeOnly: true },
  ]);
});

test("assistant ownership normalizes relative paths without capturing similarly named siblings", () => {
  const file = path.join(SRC_ROOT, "features", "fixture.ts");
  for (const specifier of ["#src/assistant", "#src/assistant/index", "../assistant", "../assistant/nested/../index"]) {
    assert.equal(resolvesToAssistant(file, specifier), true, specifier);
  }
  for (const specifier of ["#src/assistant-extra/index", "../assistant-extra/index", "../assistant/../platform/index", "node:fs"]) {
    assert.equal(resolvesToAssistant(file, specifier), false, specifier);
  }
});

test("the production collector includes nested TypeScript and TSX and skips generated, test and absent roots", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inputs = ["entry.ts", "nested/component.tsx", "nested/README.md",
    "__tests__/fixture.ts", "node_modules/dependency.ts", "dist/output.ts", "build/output.ts", "coverage/output.ts"];
  for (const relative of inputs) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export {};");
  }
  const files = collectExistingProductionFiles({ roots: [root, path.join(root, "absent")] });
  assert.deepEqual(files.map(file => path.relative(root, file)).sort(), ["entry.ts", "nested/component.tsx"]);
});


test("plugin sign-in defaults and token persistence receive assistant effects from the host", () => {
  for (const name of ["apply-connect-defaults.ts", "access-token-tool.ts"]) {
    const file = path.join(SRC_ROOT, "features", "agent-plugins", name);
    assert.deepEqual(assistantDependencyOffenders({ file, source: fs.readFileSync(file, "utf8") }), [], name);
  }
});

test("the boundary sees each runtime syntax and exempts only type-only edges", () => {
  for (const source of [
    'import { registerToolContributor } from "#src/assistant/index";',
    'export { registerToolContributor as register } from "#src/assistant/index";',
    'export * from "#src/assistant";',
    'await import("#src/assistant/index");',
    'require("#src/assistant");',
    'import registry = require("#src/assistant/index");',
    'import "#src/assistant";',
    'import * as registry from "../assistant/index";',
  ]) {
    const edges = runtimeEdges(source);
    assert.equal(edges.length, 1, source);
    assert.equal(resolvesToAssistant(path.join(SRC_ROOT, "features", "fixture.ts"), edges[0].specifier), true, source);
  }
  assert.deepEqual(runtimeEdges(`
    // await import("#src/assistant/index")
    const text = 'require("#src/assistant")';
    import type { ToolContributor } from "#src/assistant/index";
    export type { ToolContributor } from "#src/assistant/index";
    import { type ToolContributor } from "#src/assistant/index";
  `), []);
  assert.deepEqual(runtimeEdges('import { type ToolContributor, registerToolContributor as register } from "#src/assistant/index";'),
    [{ specifier: "#src/assistant/index", names: ["registerToolContributor"] }]);
});

/** Normalize both supported local spellings before comparing ownership, including `..` segments. */
function localModule(fromFile: string, specifier: string): string | undefined {
  if (specifier.startsWith("#src/")) return path.resolve(SRC_ROOT, specifier.slice(5));
  return specifier.startsWith(".") ? path.resolve(path.dirname(fromFile), specifier) : undefined;
}

function pluginDependencyOffenders(file: string, source: string): ModuleEdge[] {
  const ownRoot = path.join(SRC_ROOT, "features", "agent-plugins");
  const isAgentPlugin = isInside(ownRoot, file);
  const featureRoot = isAgentPlugin ? ownRoot : path.join(SRC_ROOT, "features", "plugin-runtime");
  return moduleEdges(source).filter(edge => {
    const target = localModule(file, edge.specifier);
    if (!target) return false;
    if (isInside(ASSISTANT_ROOT, target)) return isAgentPlugin || !edge.typeOnly;
    return !edge.typeOnly && isInside(path.join(SRC_ROOT, "features"), target) && !isInside(featureRoot, target);
  });
}

const NESTED_PLUGIN_ANCHORS = ["agent-plugins/admin-surfaces/surfaces.ts", "plugin-runtime/built-ins/word-count/index.ts"];

test("plugin production services cross feature boundaries only through injected ports", () => {
  const files: string[] = [];
  for (const name of ["agent-plugins", "plugin-runtime"]) collectProductionFiles(path.join(SRC_ROOT, "features", name), files);
  // Both subtrees, top level and nested, must be in the scan (a raw file-count floor went stale as
  // services moved into Jini, and never proved plugin-runtime was walked at all).
  const scanned = new Set(files.map(file => path.relative(path.join(SRC_ROOT, "features"), file)));
  for (const anchor of ["agent-plugins/enable-access.ts", "plugin-runtime/install.ts", ...NESTED_PLUGIN_ANCHORS]) {
    assert.ok(scanned.has(anchor), `expected the plugin scan to include ${anchor}; found ${files.length} files`);
  }
  const offenders = files.flatMap(file => pluginDependencyOffenders(file, fs.readFileSync(file, "utf8"))
    .map(edge => `${path.relative(SRC_ROOT, file)} -> ${edge.specifier}${edge.typeOnly ? " (type)" : " (value)"}`));
  assert.deepEqual(offenders.sort(), [], `Plugin services must be injected by composition:\n${offenders.join("\n")}`);
});

test("plugin boundary rejects every runtime spelling, including mixed types and re-exports", () => {
  const file = path.join(SRC_ROOT, "features", "agent-plugins", "nested", "fixture.ts");
  for (const source of [
    'import { service } from "#src/features/settings/index";',
    'import { type Dto, service } from "../../settings/index.js";',
    'import * as service from "#src/features/plugin-runtime/install";',
    'import "#src/features/external-mcp/contracts";',
    'import {} from "#src/features/settings/index";',
    'export { type Dto, service } from "#src/features/settings/index";',
    'export * from "../../settings/index.js";',
    'export * as service from "#src/features/settings/index";',
    'export {} from "#src/features/settings/index";',
    'await import("#src/features/settings/index");',
    'await import(`#src/features/settings/index`);',
    'require("../../settings/index.js");',
    'import service = require("#src/features/settings/index");',
    'import { service } from "#src/assistant/index";',
    'export { service } from "../../../assistant/index.js";',
  ]) assert.equal(pluginDependencyOffenders(file, source).length, 1, source);
});

test("Agent Plugins reject assistant types while plugin-runtime permits type-only contracts", () => {
  for (const source of [
    'import type { Dto } from "#src/assistant/index";',
    'import { type Dto } from "../../assistant/index.js";',
    'export type { Dto } from "#src/assistant/index";',
    'export { type Dto } from "#src/assistant/index";',
    'export type * from "#src/assistant/index";',
    'import type service = require("#src/assistant/index");',
    'type Dto = import("#src/assistant/index").Dto;',
  ]) {
    assert.equal(pluginDependencyOffenders(path.join(SRC_ROOT, "features", "agent-plugins", "fixture.ts"), source).length, 1, source);
    assert.deepEqual(pluginDependencyOffenders(path.join(SRC_ROOT, "features", "plugin-runtime", "fixture.ts"), source), [], source);
  }
});

test("plugin boundary preserves owned modules, shared contracts, pure platform helpers and dependencies", () => {
  for (const name of ["agent-plugins", "plugin-runtime"]) {
    const file = path.join(SRC_ROOT, "features", name, "service-ports.ts");
    const source = `
      import { owned } from "./owned.js";
      export * from "#src/features/${name}/owned";
      import { contract } from "#src/contracts/core/contract";
      import { port } from "../../contracts/headless/index.js";
      import { markdown } from "#src/platform/markdown/frontmatter";
      import { toSlug } from "@jini-ai/cms/html/site/slug";
      import { OAuthError } from "../../platform/oauth/errors.js";
      import { owner } from "@jini-ai/core";
      import fs from "node:fs";
      import type { Dto } from "../external-mcp/contracts.js";
      import { type PostRecord } from "../post/post.js";
      // require("#src/features/settings/index")
      const text = 'import("#src/assistant/index")';
    `;
    assert.deepEqual(pluginDependencyOffenders(file, source), [], name);
  }
});
