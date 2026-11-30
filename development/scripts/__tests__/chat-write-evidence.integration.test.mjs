import assert from "node:assert/strict";
import test from "node:test";
import { createChatRunLedger } from "../../../apps/website/src/assistant/persistence/run-ledger.ts";
import { openChatDb } from "../../../apps/website/src/platform/db/sqlite/chat-db.ts";
import { createAssistantRunFinalizer } from "../../../apps/website/src/server/runtime/composition/modules/run-finalizer/entry.ts";
import { createChatMeasuredLedger, createChatWriteProbe } from "../chat-write-evidence.mjs";

function fixture({ t }, _optional = {}) {
  const db = openChatDb({ filePath: ":memory:" });
  t.after(() => db.close());
  db.prepare("INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at) VALUES ('memory-budget', 'memory-budget', 'user', 'memory-budget', 0, 0)").run();
  db.prepare("INSERT INTO ai_chat_messages (id, conversation_id, role, content, run_id, run_status, position, created_at) VALUES ('long-turn', 'memory-budget', 'assistant', '', 'memory-budget-run', 'running', 0, 0)").run();
  const probe = createChatWriteProbe({ db, messageId: "long-turn" });
  const statistics = { checkpoints: 0, writeFailures: 0 };
  const ledger = createChatMeasuredLedger({ ledger: createChatRunLedger({ store: db }), statistics, probe,
    sample: () => ({ rss: 100, heapUsed: 50 }) });
  return { db, probe, statistics, ledger };
}

function daemonFrames({ firstWrite }, _optional = {}) {
  const frame = ({ kind, payload }, _options = {}) =>
    `event: ${kind}\ndata: ${JSON.stringify({ runId: "memory-budget-run", kind, payload })}\n\n`;
  return { runStatus: async () => 200, openEvents: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame({ kind: "agent", payload: { type: "text_delta", delta: "private transcript é🙂" } })));
      },
      // The first real commit releases the terminal frame; no timing-dependent sleeps.
      async pull(controller) {
        await firstWrite;
        controller.enqueue(new TextEncoder().encode(frame({ kind: "end", payload: { status: "succeeded", code: 0 } })));
        controller.close();
      },
    }))) };
}

test("real finalizer and SQLite ledger expose checkpoint bytes and final transcript without payloads", { timeout: 10_000 }, async t => {
  const { db, probe, statistics, ledger } = fixture({ t });
  let acknowledge;
  const firstWrite = new Promise(resolve => { acknowledge = resolve; });
  const checkpoint = ledger.checkpoint;
  ledger.checkpoint = async (required, optional) => {
    try { return await checkpoint(required, optional); }
    finally { acknowledge(); }
  };
  const finalizer = createAssistantRunFinalizer({ ledger, checkpointIntervalMs: 0, reconnectDelayMs: 0,
    daemon: daemonFrames({ firstWrite }) });
  finalizer.watch({ principalId: "memory-budget", conversationId: "memory-budget", message: {
    id: "long-turn", role: "assistant", content: "", runId: "memory-budget-run", runStatus: "running", events: [],
  } });
  await finalizer.idle();
  const evidence = probe.finish({});
  const saved = db.prepare("SELECT content, events_json, run_status FROM ai_chat_messages WHERE id = 'long-turn'").get();
  assert.equal(saved.run_status, "succeeded");
  assert.equal(saved.content, "private transcript é🙂");
  assert.equal(statistics.writeFailures, 0);
  assert.equal(evidence.checkpoint.writes, 1);
  assert.equal(evidence.settlement.writes, 1);
  assert.equal(evidence.final.contentBytes, Buffer.byteLength(saved.content));
  assert.equal(evidence.final.eventsBytes, Buffer.byteLength(saved.events_json));
  assert.equal(evidence.amplification.allProjection, 2);
  assert.equal(evidence.observations.length, 2);
  assert.doesNotMatch(JSON.stringify(evidence), /private transcript|é|🙂/);
});
