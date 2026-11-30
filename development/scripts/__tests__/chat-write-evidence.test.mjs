import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import Database from "better-sqlite3";
import { chatWriteProbeHelpers, createChatMeasuredLedger, createChatWriteProbe } from "../chat-write-evidence.mjs";

function fixture({ t }, _optional = {}) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY, content TEXT, events_json TEXT, run_status TEXT);
    INSERT INTO ai_chat_messages VALUES ('long-turn', '', '[]', 'running'), ('warmup', '', '[]', 'running');`);
  let clock = 100;
  const probe = createChatWriteProbe({ db, messageId: "long-turn" }, { now: () => clock });
  const update = ({ content, events, status = "running", id = "long-turn" }) => {
    db.prepare("UPDATE ai_chat_messages SET content = ?, events_json = ?, run_status = ? WHERE id = ?")
      .run(content, events, status, id);
  };
  const observe = () => { clock += 10; probe.observe({ memory: { rss: clock * 10, heapUsed: clock } }); };
  return { db, probe, update, observe };
}

test("write evidence counts UTF-8 persisted projections and pairs writes with natural memory", t => {
  const { probe, update, observe } = fixture({ t });
  const first = { content: "é\u0000🙂", events: '[{"kind":"text","text":"é\\u0000🙂"}]' };
  const final = { content: first.content + "done", events: first.events.slice(0, -1) + ',{"kind":"status","label":"done"}]' };
  update(first);
  observe();
  update(final);
  observe();
  update({ ...final, status: "succeeded" });
  observe();
  const evidence = probe.finish({});
  const bytes = value => Buffer.byteLength(value, "utf8");
  const firstBytes = bytes(first.content) + bytes(first.events);
  const finalBytes = bytes(final.content) + bytes(final.events);
  assert.equal(evidence.complete, true);
  assert.equal(evidence.unit, "utf8-bytes");
  assert.deepEqual(evidence.checkpoint, { writes: 2, contentBytes: bytes(first.content) + bytes(final.content),
    eventsBytes: bytes(first.events) + bytes(final.events), projectionBytes: firstBytes + finalBytes });
  assert.deepEqual(evidence.settlement, { writes: 1, contentBytes: bytes(final.content), eventsBytes: bytes(final.events), projectionBytes: finalBytes });
  assert.deepEqual(evidence.final, { contentBytes: bytes(final.content), eventsBytes: bytes(final.events), projectionBytes: finalBytes });
  assert.equal(evidence.total.projectionBytes, firstBytes + 2 * finalBytes);
  assert.equal(evidence.amplification.checkpointProjection, (firstBytes + finalBytes) / finalBytes);
  assert.equal(evidence.amplification.allEvents, (bytes(first.events) + 2 * bytes(final.events)) / bytes(final.events));
  assert.deepEqual(evidence.observations.map(row => [row.sequence, row.phase, row.elapsedMs, row.memory]), [
    [1, "checkpoint", 10, { rss: 1100, heapUsed: 110 }],
    [2, "checkpoint", 20, { rss: 1200, heapUsed: 120 }],
    [3, "settlement", 30, { rss: 1300, heapUsed: 130 }],
  ]);
  assert.doesNotMatch(JSON.stringify(evidence), /kind|🙂|done/, "no transcript contents enter evidence");
});

test("write evidence ignores other messages and rolled-back updates and resets warmup evidence", t => {
  const { db, probe, update, observe } = fixture({ t });
  update({ content: "warmup", events: "[]", id: "warmup" });
  db.exec("BEGIN");
  update({ content: "rolled back", events: "[]" });
  db.exec("ROLLBACK");
  observe();
  assert.equal(probe.finish({}).total.writes, 0);
  update({ content: "before reset", events: "[]" });
  observe();
  probe.reset({});
  update({ content: "after reset", events: "[]", status: "succeeded" });
  observe();
  const evidence = probe.finish({});
  assert.equal(evidence.total.writes, 1);
  assert.equal(evidence.checkpoint.writes, 0);
  assert.equal(evidence.settlement.writes, 1);
  assert.equal(evidence.observations[0].elapsedMs, 10);
});

test("accepted no-op checkpoints are not counted as writes and ledger options stay intact", async t => {
  const { probe, update } = fixture({ t });
  const statistics = { checkpoints: 0, writeFailures: 0 };
  const calls = [];
  const optional = { previous: { version: "cursor" }, onPersisted: () => {} };
  const required = { messageId: "long-turn" };
  const ledger = {
    durable: { find: () => assert.fail("no attempt is dispatched") },
    async checkpoint(input, options) { calls.push({ input, options }); return true; },
    async settle(input, options) { calls.push({ input, options }); update({ content: "ok", events: "[]", status: "succeeded" }); return true; },
  };
  const measured = createChatMeasuredLedger({ ledger, statistics, probe, sample: () => ({ rss: 50, heapUsed: 25 }) });
  assert.equal(await measured.checkpoint(required, optional), true);
  assert.equal(statistics.checkpoints, 1, "legacy counter still counts accepted checkpoint calls");
  assert.equal(probe.finish({}).checkpoint.writes, 0, "true can mean an unchanged checkpoint");
  assert.equal(await measured.settle(required, optional), true);
  assert.equal(statistics.writeFailures, 0);
  assert.equal(measured.durable, undefined);
  assert.deepEqual(calls, [{ input: required, options: optional }, { input: required, options: optional }]);
  assert.equal(calls[0].options, optional);
  assert.deepEqual(probe.finish({}).observations[0].memory, { rss: 50, heapUsed: 25 });
});

test("refused and failed ledger calls retain failures without inventing persisted bytes", async t => {
  const { db, probe, update } = fixture({ t });
  const failure = new Error("write failure canary");
  const statistics = { checkpoints: 0, writeFailures: 0 };
  const ledger = {
    async checkpoint() { return false; },
    async settle() {
      db.exec("BEGIN");
      update({ content: "not saved", events: "[]" });
      db.exec("ROLLBACK");
      throw failure;
    },
  };
  const measured = createChatMeasuredLedger({ ledger, statistics, probe, sample: () => ({ rss: 50, heapUsed: 25 }) });
  assert.equal(await measured.checkpoint({}), false);
  await assert.rejects(measured.settle({}), error => error === failure);
  const evidence = probe.finish({});
  assert.equal(statistics.writeFailures, 2);
  assert.equal(statistics.checkpoints, 0);
  assert.equal(evidence.total.projectionBytes, 0);
  assert.deepEqual(evidence.observations, []);
  assert.doesNotMatch(JSON.stringify(evidence), /canary|not saved/);
});

test("missing transcripts invalidate evidence and empty denominators never yield infinity", t => {
  const { db, probe, update, observe } = fixture({ t });
  update({ content: "", events: "", status: "succeeded" });
  observe();
  const empty = probe.finish({});
  assert.equal(empty.amplification.allProjection, null);
  assert.equal(empty.amplification.allEvents, null);
  db.prepare("DELETE FROM ai_chat_messages WHERE id = ?").run("long-turn");
  const missing = probe.finish({});
  assert.equal(missing.complete, false);
  assert.equal(missing.final, null);
  assert.equal(missing.amplification.checkpointProjection, null);
  assert.equal(missing.total.writes, 1, "prior scalar evidence survives a missing final row");
});

test("committed writes without a memory observation retain bytes and invalidate evidence", t => {
  const { probe, update } = fixture({ t });
  update({ content: "unobserved", events: "[]", status: "succeeded" });
  const evidence = probe.finish({});
  assert.equal(evidence.complete, false);
  assert.equal(evidence.total.projectionBytes, Buffer.byteLength("unobserved[]"));
  assert.equal(evidence.observations[0].elapsedMs, null);
  assert.equal(evidence.observations[0].memory, null);
});

test("SQL-spliced checkpoints count saved JSON bytes instead of the smaller delta", t => {
  const { db, probe, update, observe } = fixture({ t });
  const first = '[{"kind":"text","text":"first"}]';
  const tail = ',{"kind":"text","text":"next"}]';
  update({ content: "first", events: first });
  observe();
  db.prepare("UPDATE ai_chat_messages SET content = content || ?, events_json = substr(events_json, 1, length(events_json) - 1) || ? WHERE id = ?")
    .run("next", tail, "long-turn");
  observe();
  const evidence = probe.finish({});
  const finalBytes = Buffer.byteLength(first.slice(0, -1) + tail);
  assert.equal(evidence.checkpoint.writes, 2);
  assert.equal(evidence.checkpoint.eventsBytes, Buffer.byteLength(first) + finalBytes);
  assert.equal(evidence.final.eventsBytes, finalBytes);
});

test("write probe helpers survive inspector source serialization without imports", t => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE ai_chat_messages (id TEXT, content TEXT, events_json TEXT, run_status TEXT); INSERT INTO ai_chat_messages VALUES ('warmup', '', '[]', 'running')");
  const helpers = chatWriteProbeHelpers.map(helper => helper.toString()).join("\n");
  const probe = vm.runInNewContext(`(() => { ${helpers}; return createChatWriteProbe({ db, messageId: 'warmup' }); })()`, { db, Date });
  db.prepare("UPDATE ai_chat_messages SET content = 'private body', run_status = 'succeeded' WHERE id = 'warmup'").run();
  probe.observe({ memory: { rss: 30, heapUsed: 20 } });
  assert.equal(probe.finish({}).settlement.writes, 1);
  assert.equal(probe.finish({}).final.contentBytes, Buffer.byteLength("private body"));
});
