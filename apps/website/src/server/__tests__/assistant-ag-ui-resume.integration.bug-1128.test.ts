import assert from "node:assert/strict";
import test from "node:test";
import { createAgUiTranslationState, drainRunFramesToAgUi, type AgUiEvent } from "@jini-ai/chat/core/ag-ui";
import { RUN_NOTICES } from "#src/contracts/core/assistant-run-events";
import { AG_UI_TRANSLATION } from "../runtime/composition/modules/assistant-ag-ui.js";

test("BUG T-B03: the last of two adjacent SSE id fields is the resume cursor", async () => {
  const payload = { type: "mcp-ui", resource: { type: "resource", resource: { uri: "ui://card", mimeType: "text/html", text: "Decision" } } };
  const bytes = new TextEncoder().encode(`id: 1\nid: 2\nevent: agent\ndata: ${JSON.stringify({ payload })}\n\n`);
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); },
    cancel() { cancelled++; },
  });
  const cursors: (string | undefined)[] = [];
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({
    reader: stream.getReader(), threadId: "thread", runId: "segment",
    state: createAgUiTranslationState(AG_UI_TRANSLATION), notices: RUN_NOTICES, write: (event) => { events.push(event); },
  }, {
    pauseOn: ({ event, cursor }) => {
      if (event.type !== "CUSTOM" || event.name !== "tovu.ext.mcp-ui") return undefined;
      cursors.push(cursor);
      return { id: "approval", reason: "confirmation" };
    },
  });
  assert.deepEqual(cursors, ["2"]);
  assert.deepEqual(outcome, { status: "succeeded" });
  assert.deepEqual(events.map((event) => event.type), ["CUSTOM", "RUN_FINISHED"]);
  assert.deepEqual([cancelled, stream.locked], [1, false]);
});
