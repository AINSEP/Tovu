import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import path from "node:path";
import * as morph from "ts-morph";

// Exercise the real CLI entry points. Only filesystem/process boundaries are faked;
// lexing, classification, graph traversal, formatting and TS reference resolution stay real.
// Node's CommonJS mock bridge adds named exports to the default export; give it writable copies.
test("write-path CLI resolves table mutations, bare/property callers and unresolved ports", async (t) => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const project = new morph.Project({ useInMemoryFileSystem: true,
    compilerOptions: { module: morph.ModuleKind.NodeNext, moduleResolution: morph.ModuleResolutionKind.NodeNext } });
  project.createSourceFile(path.join(root, "src/platform/db/schema.sqlite.ts"),
    "function sqliteTable(name: string) { return { name }; } export const posts = sqliteTable('posts');");
  project.createSourceFile(path.join(root, "src/writes.ts"), [
    "import { posts } from './platform/db/schema.sqlite.js';",
    "declare const db: any; declare function executeCommand(value: unknown): void;",
    "export interface DraftPort { save(): void; getDraft(): void; }",
    "export interface MissingRepo { save(): void; getDraft(): void; }",
    "export class Drafts implements DraftPort { save() { db.insert(posts); } getDraft() {} }",
    "export function write(repo: DraftPort) { executeCommand(() => repo.save()); }",
    "export function bare() { return write(new Drafts()); }",
    "export const arrow = () => db.update(posts);",
    "export const expression = function () { db.delete(posts); };",
    "db.select().from(posts);",
  ].join("\n"));
  t.mock.module("ts-morph", { defaultExport: { ...morph }, namedExports: { ...morph, Project: function () { return project; } } });
  const printed: string[] = [];
  t.mock.method(console, "log", (message: string) => { printed.push(message); });
  const argv = process.argv;
  process.argv = [argv[0], "write-path-inventory.ts", "--json"];
  t.after(() => { process.argv = argv; });
  await import("../../write-path-inventory.js");
  const rows = JSON.parse(printed.join("\n"));
  assert.deepEqual(rows.filter((row: { source: string }) => row.source === "table").map(
    ({ contractMethod, caller, coverageClass }: Record<string, string>) => ({ contractMethod, caller, coverageClass })), [
    { contractMethod: "posts via db.insert", caller: "Drafts.save", coverageClass: "executeCommand" },
    { contractMethod: "posts via db.update", caller: "arrow", coverageClass: "none" },
    { contractMethod: "posts via db.delete", caller: "expression", coverageClass: "none" },
  ]);
  assert.deepEqual(rows.filter((row: { source: string }) => row.source === "port").map(
    ({ contractMethod, caller, coverageClass }: Record<string, string>) => ({ contractMethod, caller, coverageClass })), [
    { contractMethod: "MissingRepo.save", caller: "(no implementation found in project)", coverageClass: "unknown" },
    { contractMethod: "DraftPort.save", caller: "write", coverageClass: "executeCommand" },
  ]);
});

test("theme CLI lists catalog and installed themes with optional lineage", async (t) => {
  const root = process.env.TOVU_THEMES_DIR ?? path.resolve(process.cwd(), "content/themes");
  const folders = new Map([
    [path.join(root, "__original-themes__/static"), ["basic"]],
    [path.join(root, "static"), ["copy", "plain", "missing"]],
  ]);
  const manifests = new Map([
    [path.join(root, "static/copy/theme.json"), '{"lineage":{"from":"basic"}}'],
    [path.join(root, "static/plain/theme.json"), '{}'],
  ]);
  t.mock.module("node:fs", { defaultExport: { ...fs }, namedExports: { ...fs,
    existsSync: (file: string) => folders.has(file) || manifests.has(file),
    readdirSync: (file: string) => { assert.ok(folders.has(file)); return folders.get(file); },
    readFileSync: (file: string) => { assert.ok(manifests.has(file)); return manifests.get(file); },
  } });
  t.mock.module("../../../../apps/website/src/features/theme/theme-discovery.js", { namedExports: {
    nextAvailableThemeId: () => { throw new Error("list must not allocate a theme"); },
  } });
  const printed: string[] = [];
  t.mock.method(console, "log", (message: string) => { printed.push(message); });
  const argv = process.argv;
  process.argv = [argv[0], "theme-tool.ts", "list"];
  t.after(() => { process.argv = argv; });
  await import("../../theme-tool.js");
  assert.deepEqual(printed, ["catalog (__original-themes__/ — pristine, read-only):", "  static/basic",
    "\ninstalled (editable):", "  static/copy  ← copied from 'basic'", "  static/plain", "  static/missing"]);
});
