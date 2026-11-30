import assert from "node:assert/strict";
import test from "node:test";

import { createAgUiSseWriter, createAgUiTextSegment } from "@jini-ai/chat/server/ag-ui";
import { readVisitorChatInput, selectVisitorChatWire, VISITOR_DIRECTIVE_EVENT } from "../site-assistant-ag-ui.js";

const segment = {
  ids: { next: ({ prefix, ordinal }: { prefix: string; ordinal: number }) => `${prefix}-${ordinal}` },
  customEventNames: { usage: "usage", status: "status", extensionPrefix: "ext." },
  threadId: "visitor-thread", runId: "visitor-run",
  copy: { noReply: "the assistant sent no reply", interrupted: "the reply was interrupted" },
};

function writerFixture() {
  const chunks: string[] = [];
  const { writeEvent } = createAgUiSseWriter({
    encoder: { getContentType: () => "text/event-stream", encodeSSE: (event) => JSON.stringify(event) },
    write: ({ chunk }) => { chunks.push(chunk); },
  });
  return { writer: createAgUiTextSegment({ ...segment, writeEvent }), events: () => chunks.map((chunk) => JSON.parse(chunk) as { type: string }) };
}

test("the visitor writer forwards directives until interrupt, then suppresses output from the old segment", () => {
  const { writer, events } = writerFixture();
  writer.start({});
  writer.custom({ name: VISITOR_DIRECTIVE_EVENT, value: { type: "display", text: "Approval controls" } });
  writer.interrupt({ interrupt: { id: "approval-2", reason: "confirmation", message: "Approve this action?" } });
  writer.custom({ name: VISITOR_DIRECTIVE_EVENT, value: { type: "display", text: "Late controls" } });
  writer.text({ delta: "Late reply" });
  writer.finish({ outcome: { kind: "ok", reason: "stop" } });
  writer.settle({});

  assert.deepEqual(events(), [
    { type: "RUN_STARTED", threadId: "visitor-thread", runId: "visitor-run" },
    { type: "CUSTOM", name: "client_directive", value: { type: "display", text: "Approval controls" } },
    { type: "RUN_FINISHED", threadId: "visitor-thread", runId: "visitor-run",
      outcome: { type: "interrupt", interrupts: [{ id: "approval-2", reason: "confirmation", message: "Approve this action?" }] } },
  ]);
});

test("only explicit positive-quality AG-UI negotiation selects the new writer", () => {
  const cases: [string | undefined, string][] = [
    [undefined, "legacy"], ["", "legacy"], ["*/*; agui=1", "legacy"], ["text/*; agui=1", "legacy"],
    ["text/event-stream", "legacy"], ["text/event-stream; agui=2", "legacy"], ["application/json; agui=1", "legacy"],
    ["text/event-stream; agui=1; q=0", "legacy"],
    ["text/event-stream; agui=1", "ag-ui"], ["TEXT/Event-Stream ; AGUI = 1 ; q=0.5", "ag-ui"],
    ["application/json, text/event-stream;agui=1", "ag-ui"],
  ];
  for (const [accept, wire] of cases) assert.equal(selectVisitorChatWire({ accept }), wire, String(accept));
});

test("an AG-UI body is read to one visitor turn, or refused before any spend", () => {
  const readTurnId = ({ body }: { body: unknown }) => ((body as { turnId?: unknown }).turnId as string | undefined) ?? null;
  const read = (body: unknown) => readVisitorChatInput({ body, wire: "ag-ui", readTurnId, maxMessageChars: 10 });
  const ids = { threadId: "t-1", runId: "r-1" };
  assert.deepEqual(read({ ...ids, threadId: " " }), { ok: false, status: 400, code: "VALIDATION", diagnostic: "threadId and runId must be bounded non-empty strings" });
  assert.deepEqual(read({ ...ids }), { ok: false, status: 400, code: "VALIDATION", diagnostic: "the last message must be the visitor's" }, "no messages array");
  assert.deepEqual(read({ ...ids, messages: [{ role: "assistant", content: "hi" }] }), { ok: false, status: 400, code: "VALIDATION", diagnostic: "the last message must be the visitor's" });
  assert.deepEqual(read({ ...ids, messages: [{ role: "user", content: 7 }] }), { ok: false, status: 400, code: "VALIDATION", diagnostic: "message must be a non-empty string" });
  assert.deepEqual(read({ ...ids, messages: [{ role: "user", content: "x".repeat(11) }] }), { ok: false, status: 413, code: "TOO_LARGE", diagnostic: "message exceeds 10 characters" });
  const prior = { role: "assistant", content: "earlier" };
  assert.deepEqual(read({ ...ids, messages: [prior, { role: "user", content: "  hello " }] }),
    { ok: true, message: "hello", rawHistory: [prior], turnId: null, wireIds: ids }, "no forwardedProps: no turn id");
  assert.deepEqual(read({ ...ids, messages: [{ role: "user", content: "hello" }], forwardedProps: { turnId: "turn-9" } }),
    { ok: true, message: "hello", rawHistory: [], turnId: "turn-9", wireIds: ids });
  assert.deepEqual(readVisitorChatInput({ body: null, wire: "legacy", readTurnId, maxMessageChars: 10 }),
    { ok: false, status: 400, code: "VALIDATION", diagnostic: "message must be a non-empty string" }, "a non-object legacy body");
});

test("the visitor writer holds leading whitespace, nests a page action under the open message, and ends once", () => {
  const { writer, events } = writerFixture();
  writer.start({});
  writer.toolCall({ toolCallId: "call-0", toolCallName: "page.scroll", args: "{}" });
  writer.text({ delta: "  " });
  writer.text({ delta: "Hi" });
  writer.text({ delta: " there" });
  writer.toolCall({ toolCallId: "call-1", toolCallName: "page.highlight", args: "{\"id\":\"a\"}" });
  writer.finish({ outcome: { kind: "error", message: "Public failure." } });
  writer.toolCall({ toolCallId: "call-2", toolCallName: "page.scroll", args: "{}" });
  writer.settle({});
  const all = events() as { type: string; delta?: string; messageId?: string; parentMessageId?: string; toolCallId?: string; message?: string; code?: string }[];
  const opened = all.find((event) => event.type === "TEXT_MESSAGE_START")?.messageId;
  assert.equal(typeof opened, "string");
  const starts = all.filter((event) => event.type === "TOOL_CALL_START");
  assert.deepEqual(starts.map((event) => [event.toolCallId, event.parentMessageId]), [["call-0", undefined], ["call-1", opened]],
    "only the action taken while a message is open names it; nothing after the terminal");
  assert.deepEqual(all.filter((event) => event.type === "TEXT_MESSAGE_CONTENT").map((event) => event.delta), ["  Hi", " there"]);
  const terminals = all.filter((event) => event.type === "RUN_ERROR" || event.type === "RUN_FINISHED");
  assert.deepEqual(terminals, [{ type: "RUN_ERROR", message: "Public failure." }], "an error without a code carries none; settle adds nothing");
});

test("a whitespace-only reply ends as the no-reply error, and a turn that never finishes settles as interrupted", () => {
  const silent = writerFixture();
  silent.writer.start({});
  silent.writer.text({ delta: "   " });
  silent.writer.finish({ outcome: { kind: "ok", reason: "stop" } });
  assert.deepEqual(silent.events().filter((event) => event.type !== "RUN_STARTED"), [{ type: "RUN_ERROR", message: "the assistant sent no reply", code: "NO_REPLY" }]);

  const dropped = writerFixture();
  dropped.writer.start({});
  dropped.writer.settle({});
  assert.deepEqual(dropped.events().at(-1), { type: "RUN_ERROR", message: "the reply was interrupted", code: "INTERRUPTED" });

  const coded = writerFixture();
  coded.writer.text({ delta: "Partial" });
  coded.writer.finish({ outcome: { kind: "error", message: "Provider failed.", code: "provider_error" } });
  assert.deepEqual(coded.events().at(-1), { type: "RUN_ERROR", message: "Provider failed.", code: "provider_error" });
});

test("optional AG-UI fields are absent, not undefined, on the events handed to the encoder", () => {
  const raw: Record<string, unknown>[] = [];
  const { writeEvent } = createAgUiSseWriter({
    encoder: { getContentType: () => "text/event-stream", encodeSSE: (event) => { raw.push({ ...event }); return ""; } },
    write: () => {},
  });
  const writer = createAgUiTextSegment({ ...segment, writeEvent });
  writer.toolCall({ toolCallId: "call-0", toolCallName: "page.scroll", args: "{}" });
  writer.text({ delta: "Hi" });
  writer.finish({ outcome: { kind: "error", message: "Public failure." } });
  const start = raw.find((event) => event.type === "TOOL_CALL_START")!;
  assert.equal(Object.hasOwn(start, "parentMessageId"), false, "no open message: no parent key");
  const error = raw.find((event) => event.type === "RUN_ERROR")!;
  assert.equal(Object.hasOwn(error, "code"), false, "an uncoded error carries no code key");
});

test("invalid or disabled AG-UI quality values and bare parameters leave the legacy wire selected", () => {
  for (const accept of [
    "text/event-stream; agui", "text/event-stream; =1", "text/event-stream; agui=1; q",
    "text/event-stream; agui=1; q=", "text/event-stream; agui=1; q=-0.1", "text/event-stream; agui=1; q=garbage",
  ]) assert.equal(selectVisitorChatWire({ accept }), "legacy", accept);
  assert.equal(selectVisitorChatWire({ accept: "text/event-stream; agui=1; q=0.001" }), "ag-ui");
});

test("both AG-UI correlators reject non-strings, blank strings and ids longer than 128 characters", () => {
  const valid = { threadId: "thread-7", runId: "run-8", messages: [{ role: "user", content: "Hello" }] };
  for (const key of ["threadId", "runId"]) {
    for (const value of [undefined, null, [], {}, 0, true, "", "   ", "x".repeat(129)]) {
      assert.deepEqual(readVisitorChatInput({ body: { ...valid, [key]: value }, wire: "ag-ui",
        readTurnId: () => assert.fail("an invalid correlator must refuse before reading forwarded properties"), maxMessageChars: 10 }), {
        ok: false, status: 400, code: "VALIDATION", diagnostic: "threadId and runId must be bounded non-empty strings",
      }, `${key}: ${JSON.stringify(value)}`);
    }
  }
});

test("AG-UI accepts correlators at the 128-character limit and ignores non-object forwarded properties", () => {
  for (const length of [127, 128]) {
    for (const forwardedProps of [null, false, "forged-turn-id"]) {
      const ids = { threadId: "t".repeat(length), runId: "r".repeat(length) };
      const forwarded: unknown[] = [];
      const result = readVisitorChatInput({ body: { ...ids, messages: [{ role: "user", content: " Hello " }], forwardedProps },
        wire: "ag-ui", maxMessageChars: 10, readTurnId: ({ body }) => { forwarded.push(body); return null; } });
      assert.deepEqual(result, { ok: true, message: "Hello", rawHistory: [], turnId: null, wireIds: ids });
      assert.deepEqual(forwarded, [{}]);
    }
  }
});
