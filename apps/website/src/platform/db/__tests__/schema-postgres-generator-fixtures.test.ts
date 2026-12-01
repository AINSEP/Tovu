/**
 * @file Proves the generator's index/CHECK-SQL translation on the specific shapes that have no live
 * case in `schema.sqlite.ts` today, so its correctness rests on evidence rather than "the real schema never
 * exercises this branch."
 *
 * Why fixtures instead of adding these shapes to `schema.sqlite.ts` itself: the real schema is the single
 * source of truth this whole generator exists to preserve, and none of these four shapes (a partial
 * index, a `.desc()`-ordered index, an expression index, a CHECK containing a bound parameter) is
 * something the product actually needs today — inventing a real table just to exercise them would be
 * fixture data masquerading as a schema decision. Building small standalone `sqliteTable`s here,
 * against the generator's own exported `renderTable`, exercises the exact same code path
 * `generate()` uses per real table without touching `schema.sqlite.ts` or `schema.postgres.ts` at all.
 *
 * Three of the four are proven by CORRECT TRANSLATION, not rejection — see
 * `generate-postgres-schema.ts`'s own doc on `renderIndexColumnExpr`/`renderSqlText` for why ordering,
 * expression indexes, and predicates translate rather than refuse: SQLite's Drizzle represents all
 * three as plain `SQL` values built from static text and column references, the same shape CHECK
 * bodies already used, so refusing them outright would be declining work the existing hardened
 * renderer already does safely. Each "correctly emitted" fixture is checked two ways: the exact
 * generated source text, AND that pg-core's own `getTableConfig()` accepts the round-tripped snippet
 * without error — text matching alone could not tell a syntactically-plausible-but-wrong translation
 * from a correct one.
 *
 * The fourth (a CHECK containing a bound string parameter) is the one genuine rejection case: a value
 * interpolated into a `sql` template that isn't itself a Drizzle value lands in `queryChunks` as a
 * bare, unwrapped JS primitive (confirmed against this project's pinned `drizzle-orm@0.44.7` — see
 * `renderSqlText`'s doc). Splicing that into emitted SQL as trusted text is exactly the bug this
 * generator shipped once already; this fixture is the regression test for it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { sql, desc, Param } from "drizzle-orm";
import { blob, check, ForeignKey, ForeignKeyBuilder, foreignKey, Index, index, integer, PrimaryKey, primaryKey, sqliteTable, text, unique, uniqueIndex, type SQLiteTable } from "drizzle-orm/sqlite-core";
import { getTableConfig as getPgTableConfig, PgDialect } from "drizzle-orm/pg-core";
import * as pg from "drizzle-orm/pg-core";

import { assertKnownShape, columnRef, renderIndexColumnExpr, renderSqlText, renderTable, tsPropertyNames } from "../../../../../../development/scripts/generate-postgres-schema.js";
import { workspaces } from "../schema.sqlite.js";

/**
 * Round-trips one generated `pgTable(...)` snippet through an actual `Function` constructor call so
 * pg-core itself validates the shape — a static text match can confirm "this looks like the intended
 * output" but not "this is a call pg-core actually accepts", and those have diverged before (this is
 * exactly the class of gap `getTableConfig()`-based semantic checks exist to close, see
 * `schema-postgres-parity.test.ts`'s own header).
 */
function evaluateGeneratedTable(source: string): unknown {
  const body = source.replace(/^export const \w+ = /, "return ");
  // Deliberately exercising the exact generated source text against the real pg-core builders it
  // will run under in schema.postgres.ts, not evaluating anything user- or database-controlled.
  // `bigint` is in scope here (not just `integer`) because every fixture below declares its `id`
  // column as a SQLite `SQLiteInteger` (via `integer("id").primaryKey()`), and the generator now
  // renders every `SQLiteInteger` column as `bigint(..., { mode: "number" })` — see
  // generate-postgres-schema.ts's columnBuilder() doc.
  const factory = new Function(
    "pgTable", "bigint", "boolean", "check", "foreignKey", "index", "integer", "primaryKey", "sql", "text", "uniqueIndex",
    body
  );
  return factory(pg.pgTable, pg.bigint, pg.boolean, pg.check, pg.foreignKey, pg.index, pg.integer, pg.primaryKey, sql, pg.text, pg.uniqueIndex);
}

test("a partial unique index (.where(...)) is translated, not silently emitted unfiltered", () => {
  const fixture = sqliteTable(
    "fx_partial_index",
    { id: integer("id").primaryKey(), workspaceId: text("workspace_id").notNull(), deletedAt: text("deleted_at") },
    (t) => [uniqueIndex("fx_partial_index_workspace_unique").on(t.workspaceId).where(sql`${t.deletedAt} is null`)]
  );

  const out = renderTable("fxPartialIndex", fixture as never);
  assert.match(out, /uniqueIndex\("fx_partial_index_workspace_unique"\)\.on\(t\.workspaceId\)\.where\(sql`deleted_at is null`\)/);

  const pgTable = evaluateGeneratedTable(out);
  const cfg = getPgTableConfig(pgTable as never);
  assert.equal(cfg.indexes.length, 1);
  assert.equal(cfg.indexes[0].config.unique, true);
  assert.ok(cfg.indexes[0].config.where, "predicate must survive into the pg-core index config, not just the source text");
});

test("a .desc()-ordered index column is translated to an equivalent SQL fragment, not dropped as an unresolved column name", () => {
  const fixture = sqliteTable(
    "fx_ordered_index",
    { id: integer("id").primaryKey(), createdAt: text("created_at").notNull() },
    (t) => [index("fx_ordered_index_created_at").on(desc(t.createdAt))]
  );

  const out = renderTable("fxOrderedIndex", fixture as never);
  assert.match(out, /index\("fx_ordered_index_created_at"\)\.on\(sql`\$\{t\.createdAt\} desc`\)/);
  // Casting an IndexColumn straight to a plain column (the original bug) would have produced
  // "t.undefined" here instead — assert its absence explicitly, not just that SOME text matched.
  assert.ok(!out.includes("t.undefined"), "an ordered index column must never fall back to an unresolved column reference");

  const pgTable = evaluateGeneratedTable(out);
  assert.equal(getPgTableConfig(pgTable as never).indexes.length, 1);
});

test("an expression index (sql`lower(...)`) is translated with the real column substituted in, not lost", () => {
  const fixture = sqliteTable(
    "fx_expr_index",
    { id: integer("id").primaryKey(), email: text("email").notNull() },
    (t) => [index("fx_expr_index_lower_email").on(sql`lower(${t.email})`)]
  );

  const out = renderTable("fxExprIndex", fixture as never);
  assert.match(out, /index\("fx_expr_index_lower_email"\)\.on\(sql`lower\(\$\{t\.email\}\)`\)/);

  const pgTable = evaluateGeneratedTable(out);
  assert.equal(getPgTableConfig(pgTable as never).indexes.length, 1);
});

test("a CHECK containing a bound parameter is rejected, not spliced into emitted SQL as trusted text", () => {
  const fixture = sqliteTable("fx_bad_check", { id: integer("id").primaryKey(), status: text("status").notNull() }, (t) => [
    check("fx_bad_check_status", sql`${t.status} = ${"published"}`),
  ]);

  assert.throws(() => renderTable("fxBadCheck", fixture as never), (error: unknown) => {
    assert.ok(error instanceof Error);
    // Confirms the rejection is the generic "unrecognised chunk" path catching an unwrapped
    // primitive — not some unrelated failure (e.g. a typo) that happens to also throw.
    assert.match(error.message, /unrecognised chunk \(String\)/);
    assert.match(error.message, /runtime data is not trusted SQL syntax/);
    return true;
  });
});

test("a CHECK column belonging to a different table is rejected rather than silently cross-referenced", () => {
  const other = sqliteTable("fx_other_table", { id: integer("id").primaryKey() });
  const fixture = sqliteTable("fx_cross_table_check", { id: integer("id").primaryKey(), status: text("status").notNull() }, (t) => [
    // Constructing a cross-table reference requires reaching into another table's column directly —
    // exactly the shape a hand-edited or generated-by-mistake CHECK could produce.
    check("fx_cross_table_check_bad", sql`${t.status} = ${other.id}`),
  ]);

  assert.throws(() => renderTable("fxCrossTableCheck", fixture as never), /from a different table/);
});


test("expression-index text round-trips backticks, backslashes and interpolation syntax", () => {
  const expression = "coalesce(email, '`\\${literal}')";
  const fixture = sqliteTable("fx_escaped_index", { email: text("email") }, () => [index("fx_escaped_index_value").on(sql.raw(expression))]);
  const generated = evaluateGeneratedTable(renderTable("fxEscapedIndex", fixture as never));
  const entry = getPgTableConfig(generated as never).indexes[0].config.columns[0];
  assert.equal(new PgDialect().sqlToQuery(entry as never).sql, expression);
});

test("JSON columns cannot become a primary key, unique column or index", () => {
  const fixtures = [
    sqliteTable("fx_json_pk", { payloadJson: text("payload_json").primaryKey() }),
    sqliteTable("fx_json_unique", { payloadJson: text("payload_json").unique() }),
    sqliteTable("fx_json_index", { payloadJson: text("payload_json") }, (t) => [index("fx_json_index_payload").on(t.payloadJson)]),
  ];
  for (const fixture of fixtures) assert.throws(() => renderTable("fxKeyedJson", fixture as never), /keys or indexes JSON column "payload_json"/);
});

test("unsupported column modifiers and SQL defaults fail closed", () => {
  for (const [column, property] of [
    [text("value", { length: 12 }), "length"],
    [text("value", { enum: ["one", "two"] }), "enumValues"],
    [text("value").$defaultFn(() => "one"), "defaultFn"],
    [text("value").$onUpdateFn(() => "two"), "onUpdateFn"],
    [text("value").generatedAlwaysAs(sql.raw("'one'")), "generated"],
  ] as const) {
    const fixture = sqliteTable("fx_unsupported_column", { value: column });
    assert.throws(() => renderTable("fxUnsupportedColumn", fixture as never), new RegExp(`column "value" sets "${property}"`));
  }
  const fixture = sqliteTable("fx_sql_default", { value: text("value").default(sql.raw("CURRENT_TIMESTAMP")) });
  assert.throws(() => renderTable("fxSqlDefault", fixture as never), /column "value" has a non-literal default/);
});

test("literal defaults, identity keys and named uniqueness retain their PostgreSQL semantics", () => {
  const fixture = sqliteTable("fx_literal_defaults", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    rank: integer("rank").notNull().default(7),
    enabled: integer("enabled", { mode: "boolean" }).default(false),
    title: text("title").default('A "quoted" title'),
    slug: text("slug").unique(),
    externalId: text("external_id").unique("fx_external_identity"),
  });
  const output = renderTable("fxLiteralDefaults", fixture as never);
  assert.equal(output, `export const fxLiteralDefaults = pgTable("fx_literal_defaults", {
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
  rank: bigint("rank", { mode: "number" }).notNull().default(7),
  enabled: boolean("enabled").default(false),
  title: text("title").default("A \\"quoted\\" title"),
  slug: text("slug").unique(),
  externalId: text("external_id").unique("fx_external_identity"),
});`);
  const config = getPgTableConfig(evaluateGeneratedTable(output) as never);
  assert.deepEqual(config.columns.map(column => [column.name, column.default, column.notNull, column.isUnique]), [
    ["id", undefined, true, false], ["rank", 7, true, false], ["enabled", false, false, false],
    ["title", 'A "quoted" title', false, false], ["slug", undefined, false, true], ["external_id", undefined, false, true],
  ]);
});

test("unmapped column kinds and multi-column uniqueness fail instead of dropping constraints", () => {
  const binary = sqliteTable("fx_binary", { value: blob("value", { mode: "buffer" }) });
  assert.throws(() => renderTable("fxBinary", binary as never), {
    name: "Error", message: /unmapped column kind "SQLiteBlobBuffer" on column "value"/,
  });
  const composite = sqliteTable("fx_unique_pair", { first: text("first"), second: text("second") }, table => [
    unique("fx_pair_unique").on(table.first, table.second),
  ]);
  assert.throws(() => renderTable("fxUniquePair", composite as never), {
    name: "Error", message: /table "fxUniquePair" declares 1 table-level unique\(\.\.\.\)\.on\(\.\.\.\) constraint\(s\)/,
  });
});

test("JSON columns are refused in composite primary keys and foreign keys as well as plain indexes", () => {
  const parent = sqliteTable("fx_json_parent", { value: text("value").primaryKey() });
  const composite = sqliteTable("fx_json_composite", { payloadJson: text("payload_json"), owner: text("owner") }, table => [
    primaryKey({ columns: [table.owner, table.payloadJson] }),
  ]);
  const reference = sqliteTable("fx_json_reference", { payloadJson: text("payload_json") }, table => [
    foreignKey({ columns: [table.payloadJson], foreignColumns: [parent.value] }),
  ]);
  for (const fixture of [composite, reference]) {
    assert.throws(() => renderTable("fxKeyedJson", fixture as never), {
      name: "Error", message: /table "fxKeyedJson" keys or indexes JSON column "payload_json"/,
    });
  }
});

test("foreign keys cannot silently refer to a table absent from the generated exports", () => {
  const parent = sqliteTable("fx_unexported_parent", { id: integer("id").primaryKey() });
  const child = sqliteTable("fx_unexported_child", { parentId: integer("parent_id").references(() => parent.id) });
  assert.throws(() => renderTable("fxUnexportedChild", child as never), {
    name: "Error", message: /foreign key targets a table that is not exported from schema.sqlite.ts \(SQL name "fx_unexported_parent"\)/,
  });
});

test("named foreign keys preserve both referential actions and resolve the exported target", () => {
  const table = sqliteTable("fx_fk_actions", { ownerId: text("owner_id"), peerId: text("peer_id") }, columns => [
    foreignKey({ name: "fx_owner_workspace", columns: [columns.ownerId], foreignColumns: [workspaces.id] }).onDelete("cascade").onUpdate("restrict"),
    foreignKey({ columns: [columns.peerId], foreignColumns: [workspaces.id] }),
  ]);
  const output = renderTable("fxFkActions", table as never);
  assert.match(output, /foreignKey\(\{ name: "fx_owner_workspace", columns: \[t\.ownerId\], foreignColumns: \[workspaces\.id\] \}\)\.onDelete\("cascade"\)\.onUpdate\("restrict"\)/);
  assert.match(output, /foreignKey\(\{ columns: \[t\.peerId\], foreignColumns: \[workspaces\.id\] \}\)/);
});

test("shape gates ignore absent metadata but reject even falsy populated unknown metadata", () => {
  const known = new Set(["name"]);
  assertKnownShape({ name: "fixture", absent: undefined, nullable: null, empty: [] }, known, () => "fixture");
  for (const value of [false, 0, "", [1], { future: true }]) {
    assert.throws(() => assertKnownShape({ name: "fixture", future: value }, known, () => "fixture"), {
      name: "Error", message: /^fixture exposes an unrecognised property "future" set to a non-empty value/,
    });
  }
  // Recognised keys may contain data; rejecting all populated metadata is equally wrong.
  assertKnownShape({ name: "fixture" }, known, () => "fixture");
});

test("new populated column metadata is refused before an incomplete column can be emitted", () => {
  const table = sqliteTable("fx_future_column", { value: text("value") });
  Object.assign(table.value, { futureModifier: "enabled" });
  assert.throws(() => renderTable("fxFutureColumn", table as never), {
    name: "Error", message: /^column "value" exposes an unrecognised property "futureModifier" set to a non-empty value \("enabled"\)/,
  });
});

// Model an upstream builder adding metadata: keep Drizzle's real table/config traversal, inject
// only the new field, and require the generator to refuse rather than silently drop semantics.
test("unknown index metadata reports the affected table and index", () => {
  const table = sqliteTable("fx_future_index", { value: text("value") }, columns => [
    Object.assign(index("fx_value_index").on(columns.value), {
      build: (owner: SQLiteTable) => new Index({
        ...{ name: "fx_value_index", columns: [columns.value], unique: false, where: undefined, futureModifier: true },
      }, owner),
    }),
  ]);
  assert.throws(() => renderTable("fxFutureIndex", table as never), {
    name: "Error", message: /^table "fxFutureIndex"'s index "fx_value_index" exposes an unrecognised property "futureModifier"/,
  });
});

test("unknown primary-key metadata is rejected before losing the modifier", () => {
  const table = sqliteTable("fx_future_pk", { value: text("value") }, columns => [
    Object.assign(primaryKey({ columns: [columns.value] }), {
      build: (owner: SQLiteTable) => Object.assign(new PrimaryKey(owner, [columns.value]), { futureModifier: true }),
    }),
  ]);
  assert.throws(() => renderTable("fxFuturePk", table as never), {
    name: "Error", message: /^table "fxFuturePk"'s primary key exposes an unrecognised property "futureModifier"/,
  });
});

test("unknown check metadata identifies the affected constraint", () => {
  const table = sqliteTable("fx_future_check", { value: text("value") }, columns => {
    const builder = check("fx_value_check", sql`${columns.value} is not null`);
    const build = builder.build.bind(builder);
    builder.build = owner => Object.assign(build(owner), { futureModifier: true });
    return [builder];
  });
  assert.throws(() => renderTable("fxFutureCheck", table as never), {
    name: "Error", message: /^table "fxFutureCheck"'s check "fx_value_check" exposes an unrecognised property "futureModifier"/,
  });
});

test("unknown foreign-key metadata is rejected rather than dropping a referential guarantee", () => {
  const table = sqliteTable("fx_future_fk", { ownerId: text("owner_id") }, columns => {
    const builder = foreignKey({ columns: [columns.ownerId], foreignColumns: [workspaces.id] });
    return [Object.assign(builder, {
      build: (owner: SQLiteTable) => Object.assign(new ForeignKey(owner, builder), { futureModifier: true }),
    })];
  });
  assert.throws(() => renderTable("fxFutureFk", table as never), {
    name: "Error", message: /^table "fxFutureFk"'s foreign key exposes an unrecognised property "futureModifier"/,
  });
});

test("unknown foreign-key reference metadata is rejected independently of the key object", () => {
  const table = sqliteTable("fx_future_reference", { ownerId: text("owner_id") }, columns => {
    const builder = foreignKey({ columns: [columns.ownerId], foreignColumns: [workspaces.id] });
    return [Object.assign(builder, {
      build: (owner: SQLiteTable) => {
        const key = new ForeignKey(owner, builder);
        const reference = key.reference;
        return Object.assign(key, { reference: () => ({ ...reference(), futureModifier: true }) });
      },
    })];
  });
  assert.throws(() => renderTable("fxFutureReference", table as never), {
    name: "Error", message: /^table "fxFutureReference"'s foreign key reference exposes an unrecognised property "futureModifier"/,
  });
});

test("a composite foreign key cannot mix columns from different target tables", () => {
  const other = sqliteTable("fx_other_parent", { id: text("other_id").primaryKey() });
  const table = sqliteTable("fx_mixed_reference", { ownerId: text("owner_id"), peerId: text("peer_id") }, columns => [
    new ForeignKeyBuilder(() => ({ columns: [columns.ownerId, columns.peerId], foreignColumns: [workspaces.id, other.id] })),
  ]);
  assert.throws(() => renderTable("fxMixedReference", table as never), {
    name: "Error", message: /^could not resolve the TypeScript name of foreign column "other_id"/,
  });
});

test("property-name recovery uses column identity and refuses a missing property", () => {
  const table = sqliteTable("fx_property_names", { ownerId: text("owner_id"), title: text("title") });
  assert.deepEqual([...tsPropertyNames({ metadata: "ignored", renamedOwner: table.ownerId, title: table.title }, [table.ownerId, table.title])], [
    [table.ownerId, "renamedOwner"], [table.title, "title"],
  ]);
  assert.throws(() => tsPropertyNames({ title: table.title }, [table.ownerId, table.title]), {
    name: "Error", message: /^could not recover TypeScript property names for: owner_id\./,
  });
  assert.equal(columnRef(table.ownerId, new Map([[table.ownerId, "renamedOwner"]])), "t.renamedOwner");
  assert.equal(columnRef(table.ownerId, new Map()), "t.owner_id");
});

test("SQL rendering accepts authored text and own columns but requires unquoted identifiers", () => {
  const table = sqliteTable("fx_identifiers", { status: text("status"), quoted: text("Needs Quote") });
  assert.equal(renderSqlText(sql`${table.status} in ('draft', 'published')`, table, () => "fixture check"), "status in ('draft', 'published')");
  assert.throws(() => renderSqlText(sql`${table.quoted} is null`, table, () => "fixture check"), {
    name: "Error", message: /^fixture check references column "Needs Quote", which needs quoting/,
  });
  for (const value of [undefined, null, false, 0, "status = 'draft'", {}, []]) {
    assert.throws(() => renderSqlText(value, table, () => "fixture check"), {
      name: "Error", message: /^fixture check did not produce a Drizzle SQL value/,
    });
  }
});

test("SQL rendering rejects bound parameters and nested SQL with distinct actionable errors", () => {
  const table = sqliteTable("fx_unsafe_sql", { status: text("status") });
  for (const [chunk, kind] of [[new Param("published"), "bound Param"], [sql.raw("published"), "nested SQL"]] as const) {
    assert.throws(() => renderSqlText(sql`${table.status} = ${chunk}`, table, () => "fixture check"), {
      name: "Error", message: new RegExp(`^fixture check interpolates a ${kind} value\\. Runtime data`),
    });
  }
});

test("SQL rendering rejects bare runtime values instead of trusting them as authored SQL", () => {
  const table = sqliteTable("fx_runtime_sql", { status: text("status") });
  for (const [chunk, kind] of [["draft", "String"], [3, "Number"], [false, "Boolean"], [null, "object"], [undefined, "undefined"], [{}, "Object"], [{ constructor: undefined }, "object"], [{ constructor: {} }, "object"]] as const) {
    assert.throws(() => renderSqlText(sql`${chunk}`, table, () => "fixture check"), {
      name: "Error", message: new RegExp(`^fixture check contains an unrecognised chunk \\(${kind}\\)`),
    });
  }
});

test("index expressions reject invalid entries, cross-table columns and unsafe SQL chunks", () => {
  const table = sqliteTable("fx_index_entry", { email: text("email") });
  const other = sqliteTable("fx_foreign_entry", { email: text("email") });
  const names = new Map([[table.email, "email"]]);
  assert.equal(renderIndexColumnExpr(table.email, table, names, () => "fixture index"), "t.email");
  for (const entry of [null, undefined, false, 0, "email", {}]) {
    assert.throws(() => renderIndexColumnExpr(entry, table, names, () => "fixture index"), {
      name: "Error", message: /^fixture index has a column entry that is neither a column nor a SQL expression/,
    });
  }
  assert.throws(() => renderIndexColumnExpr(sql`lower(${other.email})`, table, names, () => "fixture index"), {
    name: "Error", message: /^fixture index references a column from a different table inside an expression\/ordered entry/,
  });
  for (const entry of [sql`${new Param("x")}`, sql`${sql.raw("lower(email)")}`, sql`${"email"}`]) {
    assert.throws(() => renderIndexColumnExpr(entry, table, names, () => "fixture index"), {
      name: "Error", message: /^fixture index has an expression\/ordered column containing an unrecognised chunk/,
    });
  }
});
