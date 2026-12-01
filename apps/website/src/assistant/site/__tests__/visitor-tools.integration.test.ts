import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { listPublishedPosts } from "#src/features/post/index";
import { anonymousMemberAccess } from "./member-access.fixture.js";
import { createSiteCapabilityRegistry } from "../capability-registry.js";
import { EMPTY_VISITOR_TOOL_POLICY, parseVisitorToolPolicy } from "../../../contracts/site-assistant/visitor-tools.js";
import type { VisitorExecutionPorts } from "../visitor-executor.js";

function fixture() {
  let id = 0;
  const rows = [
    { slug: "public", status: "published", kind: "post", deletedAt: null, memberAccessJson: '{"visibility":"public"}' },
    { slug: "draft", status: "draft", kind: "page", deletedAt: null },
    { slug: "trash", status: "published", kind: "page", deletedAt: "2026-10-22" },
    ...["members", "paid", "private", "tiers"].map(visibility => ({ slug: visibility, status: "published", kind: "page", deletedAt: null,
      memberAccessJson: JSON.stringify({ visibility, tierIds: ["gold"] }) })),
  ].map(row => ({ ...row, id: row.slug, workspaceId: "w", title: row.slug, bodyJson: { text: row.slug }, updatedAt: "2026-10-22", version: 1 }));
  const deps = { workspaceId: "w", postRepo: { list: async () => rows } as never, listPublishedPosts, memberAccess: anonymousMemberAccess() };
  const ports: VisitorExecutionPorts = { initialPolicy: EMPTY_VISITOR_TOOL_POLICY, readPolicy: async () => EMPTY_VISITOR_TOOL_POLICY,
    budgets: { charge: async () => true }, ip: "ip", workspaceId: "w", runId: "turn", clock: { nowMs: () => 0, nowIso: () => "1970-01-01T00:00:00.000Z" },
    ids: { newId: () => `parity-${++id}` }, sink: { append: async () => {} }, reportError: ({ error }) => assert.fail(String(error)) };
  return { deps, ports };
}

for (const name of ["search_published_entries", "get_published_entry", "list_categories"]) {
  test(`${name}: managed executor preserves public/draft/trash/membership behavior`, async () => {
    const f = fixture();
    for (const slug of ["public", "draft", "trash", "members", "paid", "private", "tiers", "absent"]) {
      // Each is an independent turn; the parity test must not trip its own four-call budget.
      const legacy = createSiteCapabilityRegistry(f.deps);
      const managed = createSiteCapabilityRegistry(f.deps, { visitorExecution: f.ports });
      const invocation = { name, caller: "anonymous-visitor" as const, input: { slug, query: slug } };
      const result = await managed.invoke(invocation);
      assert.deepEqual(result, await legacy.invoke(invocation));
      assert.equal(result.kind, "ok");
      const json = JSON.stringify(result);
      if (slug !== "public") assert.doesNotMatch(json, new RegExp(`"(?:slug|title)":"${slug}"`));
      if (name === "list_categories") assert.deepEqual(result, { kind: "ok", result: [], directive: undefined });
    }
  });
}

test("site_guide receives only effective capability names, and empty/invalid policy has no schemas", async () => {
  const f = fixture();
  const policy = parseVisitorToolPolicy({ value: { version: 1, tools: { list_categories: { mode: "off" }, navigate_to_entry: { mode: "ask" } } } });
  const registry = createSiteCapabilityRegistry(f.deps, { visitorExecution: { ...f.ports, initialPolicy: policy, readPolicy: async () => policy },
    siteGuide: { inputSchema: {}, run: async ({ availableTools }) => ({ availableTools }) } });
  const names = registry.schemas.map(schema => schema.name);
  assert.deepEqual(names, ["search_published_entries", "get_published_entry", "site_guide"]);
  assert.ok(!names.includes("list_categories"));
  assert.ok(!names.includes("navigate_to_entry"));
  for (const schema of registry.schemas) {
    assert.deepEqual(Object.keys(schema).sort(), ["description", "name", "parameters"]);
  }
  assert.equal(registry.schemas.find(schema => schema.name === "site_guide")?.description,
    "Read-only overview or explain(topic) of the capabilities granted to this visitor. Administrator topics and private site facts are unavailable.");
  assert.deepEqual(await registry.invoke({ name: "site_guide", input: { operation: "overview" }, caller: "anonymous-visitor" }),
    { kind: "ok", result: { availableTools: names }, directive: undefined });
  const invalid = createSiteCapabilityRegistry(f.deps, { visitorExecution: { ...f.ports, initialPolicy: null, readPolicy: async () => null } });
  assert.deepEqual(invalid.schemas, []);
  assert.deepEqual(await invalid.invoke({ name: "list_categories", input: {}, caller: "anonymous-visitor" }), { kind: "refused", reason: "I can't help with that request here." });
});

/** Type declarations and local exports create no runtime dependency edge. */
function runtimeModule({ statement }: { statement: ts.Statement }, _optional = {}): string | null {
  let specifier: ts.Expression | undefined;
  if (ts.isImportDeclaration(statement)) {
    if (statement.importClause?.isTypeOnly) return null;
    specifier = statement.moduleSpecifier;
  } else if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return null;
    specifier = statement.moduleSpecifier;
  }
  if (!specifier) return null;
  // Valid TypeScript runtime imports and re-exports always name a literal module.
  assert.ok(ts.isStringLiteral(specifier));
  return specifier.text;
}

/** Keep the architecture check honest with fixture graphs that contain forbidden runtime edges. */
async function publicExecutionImports({ src, files }: { src: string; files: readonly string[] }, {
  readSource = ({ file }: { file: string }) => readFile(file, "utf8"),
} = {}) {
  const queue = [...files];
  const visited = new Set<string>();
  while (queue.length) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    assert.doesNotMatch(file, /\/server\/|\/admin\/|tool-registrations|byok-tool|agent-daemon|\/plugins\//);
    const ast = ts.createSourceFile(file, await readSource({ file }), ts.ScriptTarget.Latest, true);
    for (const statement of ast.statements) {
      const module = runtimeModule({ statement });
      if (module === null) continue;
      assert.doesNotMatch(module, /agent-plugins|credential|sandbox|child_process/);
      if (module.startsWith(".")) queue.push(resolve(dirname(file), module.replace(/\.js$/, ".ts")));
      if (module.startsWith("#src/")) queue.push(resolve(src, module.slice(5) + ".ts"));
    }
  }
  return visited;
}

test("public execution import graph cannot reach admin composition, registry contributions or plugin loaders", async () => {
  const src = fileURLToPath(new URL("../../../", import.meta.url));
  const visited = await publicExecutionImports({ src,
    files: [resolve(src, "assistant/site/capability-registry.ts"), resolve(src, "assistant/site/visitor-executor.ts")] });
  assert.ok(visited.has(resolve(src, "assistant/site/public-content.ts")), "must trace public content access, not only the entry files");
});

test("the import guard follows runtime re-exports and cycles while ignoring type-only and local exports", async () => {
  const src = fileURLToPath(new URL("../../../", import.meta.url));
  const entry = resolve(src, "assistant/site/fixture-entry.ts"), content = resolve(src, "assistant/site/fixture-content.ts");
  const reexport = resolve(src, "assistant/site/fixture-reexport.ts");
  const sources = new Map([
    [entry, `import './fixture-content.js';
      export * from '#src/assistant/site/fixture-reexport';
      import 'safe-package';
      import type { Private } from '#src/server/private';
      export type { Child } from 'child_process';
      const local = 1; export { local };`],
    [content, "export * from './fixture-entry.js';"],
    [reexport, "export const version = 1;"],
  ]);
  const reads: string[] = [];
  const visited = await publicExecutionImports({ src, files: [entry] }, { readSource: async ({ file }) => {
    const source = sources.get(file);
    assert.ok(typeof source === "string", `unexpected runtime dependency: ${file}`);
    reads.push(file);
    return source;
  } });
  assert.deepEqual([...visited].sort(), [entry, content, reexport].sort());
  assert.deepEqual(reads, [entry, reexport, content], "runtime re-exports are followed and a cycle does not reread its entry");
});

test("the import guard rejects forbidden runtime imports, re-exports and private paths", async () => {
  const src = fileURLToPath(new URL("../../../", import.meta.url));
  const entry = resolve(src, "assistant/site/fixture-entry.ts");
  for (const module of ["agent-plugins", "credential", "sandbox", "child_process"]) {
    for (const source of [`import '${module}';`, `export { value } from '${module}';`]) {
      await assert.rejects(publicExecutionImports({ src, files: [entry] }, { readSource: async ({ file }) => {
        assert.equal(file, entry);
        return source;
      } }), { name: "AssertionError", code: "ERR_ASSERTION", actual: module });
    }
  }
  for (const path of ["server/private.ts", "admin/private.ts", "assistant/tool-registrations.ts", "assistant/byok-tool.ts",
    "assistant/agent-daemon.ts", "plugins/private.ts"]) {
    const file = resolve(src, path);
    await assert.rejects(publicExecutionImports({ src, files: [file] }),
      { name: "AssertionError", code: "ERR_ASSERTION", actual: file });
  }
});
