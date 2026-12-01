import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import * as morph from 'ts-morph';

interface Site { source: string; contractMethod: string; implementingClass?: string; caller: string; file: string; line: number; coverageClass: string }
const root = path.resolve(import.meta.dirname, '../..');
const schema = "function sqliteTable(name: string) { return { name }; } export const posts = sqliteTable('posts');";

function inventoryHarness({ t, files, baseline }: {
  t: TestContext; files: Record<string, string>; baseline?: Site[];
}, _options = {}) {
  const project = new morph.Project({ useInMemoryFileSystem: true,
    compilerOptions: { module: morph.ModuleKind.NodeNext, moduleResolution: morph.ModuleResolutionKind.NodeNext } });
  project.createSourceFile(path.join(root, 'src/platform/db/schema.sqlite.ts'), schema);
  for (const [file, text] of Object.entries(files)) project.createSourceFile(path.join(root, 'src', file), text);
  t.mock.module('ts-morph', { defaultExport: { ...morph }, namedExports: { ...morph, Project: function () { return project; } } });
  const baselinePath = path.join(root, 'scripts/write-path-inventory.baseline.json');
  t.mock.module('node:fs', { defaultExport: { ...fs }, namedExports: { ...fs,
    existsSync: (file: string) => { assert.equal(file, baselinePath); return baseline !== undefined; },
    readFileSync: (file: string, encoding: string) => {
      assert.equal(file, baselinePath); assert.equal(encoding, 'utf8'); return JSON.stringify(baseline);
    },
  } });
  const state = { logs: [] as string[], errors: [] as string[], exitCode: undefined as unknown };
  t.mock.method(console, 'log', (message: string) => { state.logs.push(message); });
  t.mock.method(console, 'error', (message: string) => { state.errors.push(message); });
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  return { state, project };
}

async function invokeInventory({ t, args }: { t: TestContext; args: string[] }, _options = {}): Promise<void> {
  process.argv = [process.execPath, 'write-path-inventory.ts', ...args];
  const url = new URL('../write-path-inventory.ts', import.meta.url);
  url.searchParams.set('scenario', t.name);
  await import(url.href);
}

test('write inventory distinguishes outbox, ledger, constructor and anonymous write scopes with real AST references', async t => {
  const h = inventoryHarness({ t, files: {
    'sequential.ts': "import { posts } from './platform/db/schema.sqlite.js'; export function save() { db.insert(posts); outbox.enqueue({}); }",
    'transaction.ts': "import { posts } from './platform/db/schema.sqlite.js'; export function save() { db.transaction(() => { db.update(posts); outbox.enqueue({}); }); }",
    'ledger.ts': "import { posts } from './platform/db/schema.sqlite.js'; export function save() { db.delete(posts); appendRevision({}); }",
    'constructors.ts': "import { posts } from './platform/db/schema.sqlite.js'; export default class { constructor() { db.insert(posts); } save() { db.update(posts); } }",
    'anonymous.ts': "import { posts } from './platform/db/schema.sqlite.js'; consume(() => db.delete(posts));",
    'default.ts': "import { posts } from './platform/db/schema.sqlite.js'; export default function () { db.insert(posts); }",
    'module.ts': "import { posts } from './platform/db/schema.sqlite.js'; db.insert(posts); db.select().from(posts); observe(posts); type Row = typeof posts;",
  } });
  h.project.getSourceFileOrThrow(path.join(root, 'src/platform/db/schema.sqlite.ts')).addStatements([
    "const hidden = sqliteTable('hidden'); export let noInitializer: unknown;",
    "export const literal = 'not a table'; export const unrelated = otherFactory();",
    "export const { destructured } = sqliteTable('destructured'); void posts;",
    "const aliased = sqliteTable('aliased'); export { aliased };",
  ]);
  await invokeInventory({ t, args: ['--json'] });
  const rows: Site[] = JSON.parse(h.state.logs.join('\n'));
  assert.deepEqual(rows.map(({ file, caller, coverageClass }) => [file, caller, coverageClass]), [
    ['src/anonymous.ts', '(anonymous)', 'none'], ['src/constructors.ts', '(anon class).constructor', 'none'],
    ['src/constructors.ts', '(anon class).save', 'none'], ['src/default.ts', '(anon function)', 'none'],
    ['src/ledger.ts', 'save', 'ledger_only'], ['src/module.ts', '(module scope)', 'none'],
    ['src/sequential.ts', 'save', 'sequential_outbox'], ['src/transaction.ts', 'save', 'same_tx_outbox'],
  ]);
  assert.deepEqual(h.state.errors, []);
});

test('write inventory stops on recursive and distant callers and labels nested callbacks by their containing function', async t => {
  const h = inventoryHarness({ t, files: {
    'cycle.ts': [
      "import { posts } from './platform/db/schema.sqlite.js';",
      'export function first() { db.insert(posts); second(); }',
      'export function second() { first(); } consume(first);',
    ].join('\n'),
    'deep.ts': [
      "import { posts } from './platform/db/schema.sqlite.js';",
      'export const write = () => db.update(posts);',
      'export function one() { write(); } export function two() { one(); }',
      'export function three() { two(); } export function four() { three(); }',
      'export function five() { executeCommand(() => four()); }',
    ].join('\n'),
    'nested.ts': "import { posts } from './platform/db/schema.sqlite.js'; export function outer() { consume(() => db.delete(posts)); }",
    'object.ts': "import { posts } from './platform/db/schema.sqlite.js'; export const adapter = { save() { db.insert(posts); } }; const retained = adapter.save; consume(adapter.save);",
    'unnamed.ts': "import { posts } from './platform/db/schema.sqlite.js'; export default function () { consume(() => db.insert(posts)); }",
  } });
  await invokeInventory({ t, args: ['--json'] });
  const rows: Site[] = JSON.parse(h.state.logs.join('\n'));
  assert.deepEqual(rows.map(({ file, caller, coverageClass }) => [file, caller, coverageClass]), [
    ['src/cycle.ts', 'first', 'none'], ['src/deep.ts', 'write', 'none'],
    ['src/nested.ts', 'outer', 'none'], ['src/object.ts', '(anon class).save', 'none'],
    ['src/unnamed.ts', '(anonymous)', 'none'],
  ]);
});

test('write inventory check accepts newly classified paths and reports unknown ports without an adapter', async t => {
  const h = inventoryHarness({ t, baseline: [], files: {
    'classified.ts': "import { posts } from './platform/db/schema.sqlite.js'; export function save() { executeCommand(() => db.insert(posts)); }",
    'ports.ts': 'export interface MissingStore { save(): void; }',
  } });
  const exit = new Error('captured inventory CLI exit');
  t.mock.method(process, 'exit', (code): never => { h.state.exitCode = code; throw exit; });
  await assert.rejects(invokeInventory({ t, args: ['--check'] }), error => { assert.equal(error, exit); return true; });
  assert.equal(h.state.exitCode, 1);
  assert.equal(h.state.errors.includes('  - MissingStore.save (src/ports.ts:1) [unknown]'), true);
  assert.equal(h.state.errors.some(line => line.includes('posts via db.insert')), false, 'a classified new write is allowed');
});

test('write inventory includes mutating readers and uncalled implementations while excluding inherited and test-only calls', async t => {
  const h = inventoryHarness({ t, files: {
    'ports.ts': [
      'export interface DraftPort { save(): void; getDraft(): void; getAndWrite(): void; }',
      'export class Drafts implements DraftPort { save() {} getDraft() {} getAndWrite() { cache.set("draft", 1); } }',
      'export interface InheritedStore { save(): void; }',
      'class Parent { save() {} } export class Child extends Parent implements InheritedStore {}',
      'export interface AbstractSink { save(): void; } export abstract class Sink implements AbstractSink { abstract save(): void; }',
      'export interface UnknownRepo { save(): void; getDraft(): void; }',
      'export interface NotAPortName { save(): void; }',
      'export function publish(repo: DraftPort) { executeCommand(() => repo.getAndWrite()); }',
    ].join('\n'),
    '__tests__/ports.ts': 'import { Drafts } from "../ports.js"; const repo = new Drafts(); repo.save();',
    'ports.test.ts': 'import { Drafts } from "./ports.js"; new Drafts().save();',
  } });
  await invokeInventory({ t, args: ['--json'] });
  const rows: Site[] = JSON.parse(h.state.logs.join('\n'));
  assert.deepEqual(rows.map(({ contractMethod, caller, coverageClass }) => [contractMethod, caller, coverageClass]), [
    ['DraftPort.save', '(no caller found in project)', 'unknown'],
    ['DraftPort.getAndWrite', 'publish', 'executeCommand'],
    ['AbstractSink.save', '(no caller found in project)', 'unknown'],
    ['UnknownRepo.save', '(no implementation found in project)', 'unknown'],
  ]);
});

test('table filtering rejects other exports and omits ports, while text output counts every write site', async t => {
  const h = inventoryHarness({ t, files: { 'writes.ts': [
    "import { posts } from './platform/db/schema.sqlite.js';",
    'export const arrow = () => db.insert(posts);',
    'export const expression = function () { db.update(posts); };',
    'export interface MissingRepo { save(): void; }',
  ].join('\n') } });
  h.project.getSourceFileOrThrow(path.join(root, 'src/platform/db/schema.sqlite.ts')).addStatements([
    "const hidden = sqliteTable('hidden'); export let noInitializer: unknown;",
    "export const literal = 'not a table'; export const unrelated = otherFactory();",
    "export const other = sqliteTable('other'); export const { destructured } = sqliteTable('destructured');",
  ]);
  await invokeInventory({ t, args: ['--table=posts'] });
  assert.deepEqual(h.state.logs, ['# Write-path inventory (2 sites)\n',
    '| Contract method | Implementing class | Caller | File:Line | Coverage |',
    '|---|---|---|---|---|',
    '| posts via db.insert | — | arrow | src/writes.ts:2 | none |',
    '| posts via db.update | — | expression | src/writes.ts:3 | none |',
    '\n## Summary by coverage class\n', '- none: 2']);
});

const writeFile = "import { posts } from './platform/db/schema.sqlite.js';\nexport function save() { db.insert(posts); }";
const knownSite: Site = { source: 'table', contractMethod: 'posts via db.insert', caller: 'save', file: 'src/writes.ts', line: 2, coverageClass: 'none' };

for (const scenario of [
  { name: 'missing baseline', baseline: undefined, code: 1, message: 'No baseline at scripts/write-path-inventory.baseline.json' },
  { name: 'matching baseline', baseline: [knownSite], code: 0, message: 'Write-path inventory matches baseline' },
  { name: 'new unclassified write', baseline: [], code: 1, message: '1 new mutating write path(s) with no coverage class' },
  { name: 'removed baseline write', baseline: [{ ...knownSite, implementingClass: 'OldAdapter' }], code: 1, message: '1 baseline write path(s) missing from this run' },
]) {
  test(`write inventory check: ${scenario.name}`, async t => {
    const h = inventoryHarness({ t, files: { 'writes.ts': writeFile }, baseline: scenario.baseline });
    const exit = new Error('captured inventory CLI exit');
    t.mock.method(process, 'exit', (code): never => { h.state.exitCode = code; throw exit; });
    await assert.rejects(invokeInventory({ t, args: ['--check'] }), error => { assert.equal(error, exit); return true; });
    assert.equal(h.state.exitCode, scenario.code);
    assert.equal([...h.state.logs, ...h.state.errors].some(message => message.includes(scenario.message)), true);
    if (scenario.name === 'new unclassified write') {
      assert.equal(h.state.errors.includes('  - posts via db.insert (src/writes.ts:2) [none]'), true);
    }
    if (scenario.name === 'removed baseline write') {
      assert.equal(h.state.errors.includes('  - posts via db.insert (src/writes.ts:2)'), true);
    }
  });
}
