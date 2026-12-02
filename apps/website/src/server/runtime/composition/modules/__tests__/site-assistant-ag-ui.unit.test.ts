import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import type { Response } from "express";

import { createAgUiSseWriter, createAgUiTextSegment } from "@jini-ai/chat/server/ag-ui";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { RouteDeps } from "#src/server/routes/types";
import { readVisitorChatInput, selectVisitorChatWire, VISITOR_DIRECTIVE_EVENT } from "../site-assistant-ag-ui.js";
import { createVisitorAgUiSegmentWriter, createVisitorTurnWriter } from "../site-assistant-turn.js";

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
    { ok: true, message: "hello", rawHistory: [prior], turnId: null, attemptId: null, wireIds: ids }, "no forwardedProps: no turn id");
  assert.deepEqual(read({ ...ids, messages: [{ role: "user", content: "hello" }], forwardedProps: { turnId: "turn-9" } }),
    { ok: true, message: "hello", rawHistory: [], turnId: "turn-9", attemptId: null, wireIds: ids });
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

test("attempt identity normalizes from both wires without trusting provider context", () => {
  const readTurnId = () => "user-message-0001";
  const agUi = readVisitorChatInput({ wire: "ag-ui", readTurnId, maxMessageChars: 10, body: {
    threadId: "thread-0001", runId: "wire-run-0001", attemptId: "forged-top-level", context: [{ attemptId: "forged-context" }],
    forwardedProps: { attemptId: "attempt-0001" }, messages: [{ role: "user", content: "hello" }],
  } });
  assert.ok(agUi.ok);
  assert.equal(agUi.attemptId, "attempt-0001");
  const legacy = readVisitorChatInput({ wire: "legacy", readTurnId, maxMessageChars: 10,
    body: { message: "hello", attemptId: "attempt-0001" } });
  assert.ok(legacy.ok);
  assert.equal(legacy.attemptId, agUi.attemptId);
});

function visitorResponse(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const chunks: string[] = [];
  const res = { write: (chunk: string) => { chunks.push(chunk); return true; } } as unknown as Response;
  const deps = portFake<RouteDeps>({ idGen: { newId: () => "visitor-message-7" } });
  return { res, deps, chunks, events: () => chunks.flatMap(chunk =>
    [...chunk.matchAll(/^data: (.+)$/gm)].map(match => JSON.parse(match[1]!) as Record<string, unknown>)) };
}

for (const wire of ["legacy", "ag-ui"] as const) {
  test(`the production ${wire} selection without wire ids preserves legacy frame bytes`, () => {
    const { res, deps, chunks } = visitorResponse({});
    const writer = createVisitorTurnWriter({ res, deps, stream: { wire }, wireIds: undefined });
    writer.start();
    assert.deepEqual(chunks, [], "legacy start adds no AG-UI event");
    writer.text({ delta: "Welcome." });
    writer.directive({ value: { type: "display", text: "Choose an action" } });
    writer.finish({ outcome: { kind: "ok", reason: "stop" } });
    writer.finish({ outcome: { kind: "error", code: "unavailable", errorId: "incident-7", message: "Try again." } });
    writer.settle();
    assert.deepEqual(chunks, [
      'event: text\ndata: {"delta":"Welcome."}\n\n',
      'event: client_directive\ndata: {"type":"display","text":"Choose an action"}\n\n',
      'event: end\ndata: {"reason":"stop"}\n\n',
      'event: error\ndata: {"code":"unavailable","errorId":"incident-7","message":"Try again."}\n\n',
    ]);
  });
}

test("the production AG-UI selection uses host ids and forwards directives and one terminal", () => {
  const { res, deps, events } = visitorResponse({});
  const wireIds = { threadId: "thread-7", runId: "run-7" };
  const writer = createVisitorTurnWriter({ res, deps, stream: { wire: "ag-ui" }, wireIds });
  writer.start({}, {});
  writer.text({ delta: "Welcome." });
  writer.directive({ value: { type: "display", text: "Choose an action" } }, {});
  writer.finish({ outcome: { kind: "ok", reason: "stop" } });
  writer.settle({}, {});
  writer.directive({ value: { type: "display", text: "Too late" } });
  assert.deepEqual(events(), [
    { type: "RUN_STARTED", ...wireIds },
    { type: "TEXT_MESSAGE_START", messageId: "msg_visitor-message-7", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "msg_visitor-message-7", delta: "Welcome." },
    { type: "CUSTOM", name: "client_directive", value: { type: "display", text: "Choose an action" } },
    { type: "TEXT_MESSAGE_END", messageId: "msg_visitor-message-7" },
    { type: "RUN_FINISHED", ...wireIds, result: { reason: "stop" } },
  ]);
});

test("the production AG-UI segment settles an unfinished reply as interrupted", () => {
  const { res, deps, events } = visitorResponse({});
  const wireIds = { threadId: "thread-8", runId: "run-8" };
  const writer = createVisitorAgUiSegmentWriter({ res, deps, wireIds });
  writer.start();
  writer.directive({ value: { type: "display", text: "Waiting for a reply" } });
  writer.settle();
  writer.settle();
  assert.deepEqual(events(), [
    { type: "RUN_STARTED", ...wireIds },
    { type: "CUSTOM", name: "client_directive", value: { type: "display", text: "Waiting for a reply" } },
    { type: "RUN_ERROR", message: "the reply was interrupted", code: "INTERRUPTED" },
  ]);
});
