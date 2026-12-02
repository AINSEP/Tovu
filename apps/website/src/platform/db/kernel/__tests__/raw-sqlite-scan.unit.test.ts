import assert from "node:assert/strict";
import test from "node:test";

import { countRawSqlite, sorted, stripComments, type Counts } from "./raw-sqlite-scan.js";

test("sorted orders file and rule keys without moving counts between files or mutating its input", () => {
  const counts: Counts = {
    "z.ts": { pragma: 7, prepare: 3, $client: 2 },
    "m.ts": { "sqlite-json": 9, "begin-transaction": 4 },
    "a.ts": { "sqlite-time": 8, prepare: 6, autoincrement: 5 },
  };
  const result = sorted(counts);

  assert.equal(JSON.stringify(result), '{"a.ts":{"autoincrement":5,"prepare":6,"sqlite-time":8},"m.ts":{"begin-transaction":4,"sqlite-json":9},"z.ts":{"$client":2,"pragma":7,"prepare":3}}');
  assert.equal(JSON.stringify(counts), '{"z.ts":{"pragma":7,"prepare":3,"$client":2},"m.ts":{"sqlite-json":9,"begin-transaction":4},"a.ts":{"sqlite-time":8,"prepare":6,"autoincrement":5}}');
  result["z.ts"]!.prepare = 100;
  assert.equal(counts["z.ts"]!.prepare, 3, "the result must not alias the input's rule maps");
  assert.deepEqual(sorted({}), {});
});

test("TSX comment stripping keeps SQL strings and line positions while removing comment-only matches", () => {
  const leading = "// PRAGMA foreign_keys";
  const code = `const view = <span>{db.prepare("SELECT '//literal', '/*literal*/'")}</span>;`;
  const trailing = "/* sqlite_master */";
  const source = `${leading}\n${code} ${trailing}\n`;
  const stripped = stripComments("probe.tsx", source);

  assert.equal(stripped, `${" ".repeat(leading.length)}\n${code} ${" ".repeat(trailing.length)}\n`);
});

const factoryImport = 'import { createNodeArtifactWriter as makeWriter } from "@jini-ai/devops/static-export/node";';
const writerSetup = `${factoryImport} const writer = makeWriter({}, {});`;

// Each fixture includes a real SQL prepare as a positive control: an exemption
// must leave SQL detection active, even when the surrounding scope is unusual.
const scopes = [
  {
    name: "unaliased canonical factory import",
    source: 'import { createNodeArtifactWriter } from "@jini-ai/devops/static-export/node"; const writer = createNodeArtifactWriter({}, {}); writer.prepare(required, optional);',
    prepares: 1,
  },
  {
    name: "catch without a binding preserves the outer writer",
    source: `${writerSetup} try {} catch { writer.prepare(required, optional); }`,
    prepares: 1,
  },
  {
    name: "loop without an initializer preserves the outer writer",
    source: `${writerSetup} for (; ready; next()) { writer.prepare(required, optional); }`,
    prepares: 1,
  },
  {
    name: "class declaration shadows an outer writer",
    source: `${writerSetup} { class writer { static prepare(query: string) {} } writer.prepare(query); }`,
    prepares: 2,
  },
  {
    name: "function declaration shadows the imported factory",
    source: `${factoryImport} { function makeWriter() { return connection; } const writer = makeWriter(); writer.prepare(query); }`,
    prepares: 2,
  },
  {
    name: "mutable writer binding has no lifecycle exemption",
    source: `${factoryImport} let writer = makeWriter({}, {}); writer.prepare(query);`,
    prepares: 2,
  },
  {
    name: "ambient receiver has no factory initializer",
    source: 'declare const writer: { prepare(query: string): void }; writer.prepare(query);',
    prepares: 2,
  },
  {
    name: "factory reference is not a constructed writer",
    source: `${factoryImport} const writer = makeWriter; writer.prepare(query);`,
    prepares: 2,
  },
  {
    name: "namespace factory calls have no canonical named-import exemption",
    source: 'import * as factories from "@jini-ai/devops/static-export/node"; const writer = factories.createNodeArtifactWriter({}, {}); writer.prepare(query);',
    prepares: 2,
  },
  {
    name: "imported receiver has no local writer initializer",
    source: 'import { writer } from "sql-clients"; writer.prepare(query);',
    prepares: 2,
  },
  {
    name: "unbound factory name cannot grant an exemption",
    source: 'const writer = makeWriter({}, {}); writer.prepare(query);',
    prepares: 2,
  },
  {
    name: "this receiver is counted as a SQL call",
    source: 'class Reader { prepare(query: string) {} read() { this.prepare(query); } }',
    prepares: 2,
  },
];

for (const { name, source, prepares } of scopes) {
  test(`prepare receiver resolution: ${name}`, () => {
    assert.deepEqual(countRawSqlite(`${source}\ncontrol.prepare("SELECT 7");`), { prepare: prepares });
  });
}

test("prepare detection ignores other methods and free functions while counting literal computed SQL calls", () => {
  const source = 'prepare(query); db["execute"](query); db[`other`](query); db[method](query); db["prepare"](query);';
  assert.deepEqual(countRawSqlite(source), { prepare: 1 });
});
