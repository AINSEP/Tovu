import assert from "node:assert/strict";
import test from "node:test";
import { createChatRunLedger, createChatStoreFactory } from "#src/assistant/index";
import { openChatDb } from "#src/platform/db/sqlite/chat-db";
import { createAssistantRunFinalizer } from "../runtime/composition/modules/run-finalizer/entry.js";
import { end, ended, text } from "./run-finalizer-characterization.fixture.js";

// Captured from accept + checkpoint before switching finalizers. Keep the serialized values
// independent of the current writer so a format change cannot silently refresh this example.
const snapshot = `
  INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title_source, created_at, updated_at)
    VALUES ('chat','ws','user','admin','fallback',1798759332692,1798759332703);
  INSERT INTO ai_chat_messages
    (id, conversation_id, role, content, agent_id, events_json, run_id, run_status, position, created_at, started_at)
    VALUES ('answer','chat','assistant','Saved','opencode','[{"kind":"text","text":"Saved"}]',
            'old','running',0,1790000000000,1790000000000);
  INSERT INTO assistant_run_attempts
    (message_id, engine, accepted_json, recovery_count, recovery_elapsed_ms, attempt_started_at,
     last_progress_at, session_confirmed, attempt_base_json)
    VALUES ('answer','daemon',
      '{"agentId":"opencode","contextRef":"{\\"prompt\\":\\"Write it\\",\\"conversationId\\":\\"chat\\",\\"assistantMessageId\\":\\"answer\\"}"}',
      0,0,1790000000000,1798759332755,0,'[]');
`;

test("boot adopts a pre-migration SQLite checkpoint without launching another attempt", async t => {
  const db = openChatDb({ filePath: ":memory:" });
  t.after(() => db.close());
  db.exec(snapshot);
  const ledger = createChatRunLedger({ store: db });
  const history = createChatStoreFactory({ store: db })({ kind: "user", workspaceId: "ws", userId: "admin" });
  const launches: string[] = [];
  const engine = createAssistantRunFinalizer({ ledger, now: () => 1798759333000, daemon: {
    runStatus: async () => 200,
    launch: async ({ run }) => { launches.push(run.runId); },
    openEvents: async ({ runId }) => ended(text(runId, "Saved"), text(runId, " reply"), end(runId)),
  } });
  await engine.reconcileInterrupted();
  await engine.idle();
  const messages = await history.messages({ conversationId: "chat" });
  assert.deepEqual(messages.map(({ id, runId, content, runStatus }) => ({ id, runId, content, runStatus })),
    [{ id: "answer", runId: "old", content: "Saved reply", runStatus: "succeeded" }]);
  assert.deepEqual(launches, []);
});
