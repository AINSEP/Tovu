import { sqliteTableInfo } from "@jini-ai/db/kernel/sqlite";
import { sqliteForeignKeyCheckedTransaction } from "@jini-ai/db/kernel/sqlite";
import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createRawRowSqlitePort } from "#src/features/publish-content/backstop-sqlite-binding";
import { contributeRawRowPublish, undoRawRow } from "../raw-row-contributor.js";
import { rawRowId } from "@jini-ai/cms/publish/content/raw-row-contributor";
import { contentKernel } from "#src/platform/db/content-kernel";
import { BackstopRefusal } from "@jini-ai/cms/publish/content/backstop-refusal";
import { PublishContentDeps } from "../type-registry.js";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";

function fixture(t: test.TestContext) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE p_widgets(id TEXT PRIMARY KEY, title TEXT); CREATE TABLE p_links(id TEXT PRIMARY KEY, widget_id TEXT REFERENCES p_widgets(id));");
  const rows = createRawRowSqlitePort({ checkedTransaction: sqliteForeignKeyCheckedTransaction, tableInfo: sqliteTableInfo, kernel: contentKernel({ store: db }) });
  const outbox = new InMemoryOutbox();
  let serial = 0;
  const deps: PublishContentDeps = {
    workspaceId: "ws", ports: {}, clock: { nowMs: () => Date.parse("2026-10-04T00:00:00.000Z") }, idGen: { newId: () => `id-${++serial}` },
    outbox, changeSets: new InMemoryChangeSetRepo([], [], outbox), authorize: async () => ({ allowed: true, reason: "test" }),
    // The run's trusted actor, merged in by the apply port (`openRun`) — FIX 19 / H2 refuses a write without one.
    mutationActor: { id: "admin", kind: "user" },
    backstop: { rows, coveredTables: ["posts"], coveredRoots: ["themes"], selection: { rows: [{ table: "p_widgets", pk: { id: "a" } }] } },
  };
  const handler = contributeRawRowPublish().build(deps);
  const collect = async () => { const packed: PackedEntity[] = []; for await (const entity of handler.pack()) packed.push(entity); return packed; };
  return { db, rows, deps, handler, collect };
}

test("selected plugin row packs all columns, round-trips its hash, and identical rows are unchanged", async (t) => {
  const f = fixture(t);
  f.db.prepare("INSERT INTO p_widgets VALUES (?, ?)").run("a", "footer");
  const [packed] = await f.collect();
  assert.equal(packed!.id, rawRowId({ table: "p_widgets", pk: { id: "a" } }));
  assert.deepEqual(packed!.state.values, { id: "a", title: "footer" });
  assert.equal((await f.handler.inspect({ id: packed!.id }))?.hash, packed!.contentHash);
  assert.equal(await f.handler.precheck({ entity: packed! }), null);
});

test("raw row packing and precheck expose only typed refusals; other port failures propagate unchanged", async (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO p_widgets VALUES ('a', 'footer')");
  const [entity] = await f.collect();
  assert.ok(entity);
  const refusal = new BackstopRefusal({ message: "This row cannot be sent safely." });
  for (const operation of ["read", "columns"] as const) {
    for (const error of [refusal, new Error("database connection lost"), "opaque failure"]) {
      const handler = contributeRawRowPublish().build({ ...f.deps, backstop: { ...f.deps.backstop!, rows: {
        ...f.rows, [operation]: async () => { throw error; },
      } } });
      const collect = async () => { for await (const _entity of handler.pack()) assert.fail("must never yield"); };
      if (error === refusal) {
        await collect();
        assert.equal((await handler.listSkipped!())[0]!.reason, refusal.message);
        if (operation === "columns") assert.equal(await handler.precheck({ entity }), refusal.message);
      } else {
        await assert.rejects(collect(), (caught) => caught === error);
        assert.deepEqual(await handler.listSkipped!(), []);
        if (operation === "columns") await assert.rejects(handler.precheck({ entity }), (caught) => caught === error);
      }
    }
  }
});

test("covered tables, shape drift and hostile column names are refused on destination", async (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO p_widgets VALUES ('a', 'footer')");
  const [packed] = await f.collect();
  assert.equal(await f.handler.precheck({ entity: { ...packed!, state: { ...packed!.state, table: "posts" } } }), "Table 'posts' already publishes normally; use Overwrite live in normal publishing.");
  assert.equal(await f.handler.precheck({ entity: { ...packed!, state: { ...packed!.state, columns: [{ name: "id", type: "INTEGER", pk: 1, notnull: 0 }, { name: "title", type: "TEXT", pk: 0, notnull: 0 }] } } }), "Live's 'p_widgets' has a different shape; update live first.");
  const credentialRefusal = await f.handler.precheck({ entity: { ...packed!, state: { ...packed!.state, values: { ...packed!.state.values as object, access_token: "x" } } } });
  assert.ok(typeof credentialRefusal === "string");
  assert.match(credentialRefusal, /access_token/);
});

test("unsafe SQLite integers are skipped instead of silently rounded during transport", async (t) => {
  const f = fixture(t);
  f.db.exec("CREATE TABLE p_numbers(id TEXT PRIMARY KEY, amount INTEGER); INSERT INTO p_numbers VALUES('a', 9007199254740993)");
  const handler = contributeRawRowPublish().build({ ...f.deps, backstop: { ...f.deps.backstop!,
    selection: { rows: [{ table: "p_numbers", pk: { id: "a" } }] } } });
  const packed = []; for await (const entity of handler.pack()) packed.push(entity);
  assert.deepEqual(packed, []);
  assert.match((await handler.listSkipped!())[0]!.reason, /cannot be sent safely/);
});

test("create then undo removes only the created row; update then undo restores the prior row", async (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO p_widgets VALUES ('a', 'new')");
  const [packed] = await f.collect();
  f.db.exec("DELETE FROM p_widgets");
  await f.handler.apply({ entity: packed!, principalId: "admin", expectedVersion: undefined, idempotencyKey: "create" });
  const created = await f.handler.inspect({ id: packed!.id });
  assert.ok(created);
  assert.equal(await undoRawRow({ deps: f.deps, entity: packed!, before: null, afterHash: created.hash }), null);
  assert.equal(await f.handler.inspect({ id: packed!.id }), null);
  f.db.exec("INSERT INTO p_widgets VALUES ('a', 'old')");
  const before = (await f.rows.read({ table: "p_widgets", pk: { id: "a" } }))!;
  const current = (await f.handler.inspect({ id: packed!.id }))!;
  await f.handler.apply({ entity: packed!, principalId: "admin", expectedVersion: current.version, idempotencyKey: "update" });
  assert.equal(await undoRawRow({ deps: f.deps, entity: packed!, before, afterHash: packed!.contentHash }), null);
  assert.equal((f.db.prepare("SELECT title FROM p_widgets WHERE id='a'").get() as { title: string }).title, "old");
});

test("FK violations roll back the entire batch, and a child may arrive before its parent", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.rows.transaction({ work: async () => {
    await f.rows.upsert({ table: "p_widgets", pk: { id: "a" }, values: { id: "a", title: "first" } });
    await f.rows.upsert({ table: "p_links", pk: { id: "l" }, values: { id: "l", widget_id: "missing" } });
  } }), /foreign key|Foreign key/i);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM p_widgets").get() as { n: number }).n, 0);
  await f.rows.transaction({ work: async () => {
    await f.rows.upsert({ table: "p_links", pk: { id: "l" }, values: { id: "l", widget_id: "a" } });
    await f.rows.upsert({ table: "p_widgets", pk: { id: "a" }, values: { id: "a", title: "parent" } });
  } });
  assert.equal(f.db.prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("undo skips a row edited after the push and apply refuses a stale version", async (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO p_widgets VALUES ('a', 'source')");
  const [packed] = await f.collect();
  f.db.exec("UPDATE p_widgets SET title='edited live'");
  assert.match((await undoRawRow({ deps: f.deps, entity: packed!, before: null, afterHash: packed!.contentHash }))!, /changed on live/);
  await assert.rejects(f.handler.apply({ entity: packed!, principalId: "admin", expectedVersion: 1, idempotencyKey: "stale" }), /changed/);
  assert.equal((f.db.prepare("SELECT title FROM p_widgets").get() as { title: string }).title, "edited live");
});

test("TW2 pins raw precheck validation ordering and malformed addresses", async (t) => {
  const f = fixture(t); f.db.exec("INSERT INTO p_widgets VALUES ('a', 'footer')");
  const [packed] = await f.collect(); assert.ok(packed);
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ table: 2 }, "The raw row has no valid table name."],
    [{ values: null }, "The raw row has no valid column values."],
    [{ columns: [] }, "Live's 'p_widgets' has a different shape; update live first."],
    [{ columns: [null] }, "The raw row has no valid column shape."],
    [{ values: { id: "a" } }, "The raw row must contain a valid value for every column."],
    [{ values: { id: "a", title: { blobBase64: "bad!" } } }, "The raw row must contain a valid value for every column."],
    [{ pk: null }, "Choose a row by its complete primary key."],
    [{ pk: { id: "b" } }, "The raw row's primary key does not match its address."],
  ];
  for (const [state, reason] of cases) assert.equal(await f.handler.precheck({ entity: { ...packed, state: { ...packed.state, ...state } } }), reason);
  for (const id of ["bad", "p_widgets:null", "p_widgets:[]", 'p_widgets:{"id":null}', 'p_widgets:{"id":9007199254740992}', "p_widgets:{}", "p_widgets:{"]) {
    assert.equal(await f.handler.inspect({ id }), null);
    assert.equal(await f.handler.precheck({ entity: { ...packed, id } }), "The raw row's primary key does not match its address.");
  }
  assert.equal(await f.handler.precheck({ entity: { ...packed, contentHash: "changed" } }), "The raw row does not match its checked content hash.");
  const absent = contributeRawRowPublish().build({ ...f.deps, backstop: undefined });
  assert.equal(await absent.precheck({ entity: packed }), "Send by hand is not available on this destination.");
});
