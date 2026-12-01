import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";

import type { RouteDeps } from "#src/server/routes/types";
import { beginStream, createVisitorLegacyWriter, createVisitorTurnWriter } from "../site-assistant-turn.js";

/** Only the response boundary is recorded; writer selection, encoding and headers are real. */
function responseFixture(_required = {}, { flush = true } = {}) {
  const chunks: string[] = [];
  const calls: unknown[] = [];
  const response = {
    status(code: number) { calls.push(["status", code]); return response; },
    set(headers: Record<string, string>) { calls.push(["headers", headers]); return response; },
    write(chunk: string) { chunks.push(chunk); return true; },
    ...(flush ? { flushHeaders() { calls.push(["flush"]); } } : {}),
  };
  return { res: response as unknown as Response, chunks, calls };
}

test("the legacy writer keeps exact text, directive and success frames for open widget tabs", () => {
  const { res, chunks } = responseFixture();
  const writer = createVisitorLegacyWriter({ res });
  writer.start();
  writer.settle();
  assert.deepEqual(chunks, [], "legacy start and settlement do not invent wire events");
  writer.text({ delta: 'Hello\n"visitor"' });
  writer.directive({ value: { kind: "tool_confirmation", challengeId: "ask-7", title: "Send form" } });
  writer.finish({ outcome: { kind: "ok", reason: "stop" } });
  assert.deepEqual(chunks, [
    'event: text\ndata: {"delta":"Hello\\n\\"visitor\\""}\n\n',
    'event: client_directive\ndata: {"kind":"tool_confirmation","challengeId":"ask-7","title":"Send form"}\n\n',
    'event: end\ndata: {"reason":"stop"}\n\n',
  ]);
});

test("the legacy writer carries a correlated public error and omits absent optional fields", () => {
  const { res, chunks } = responseFixture();
  const writer = createVisitorLegacyWriter({ res });
  writer.finish({ outcome: { kind: "error", code: "provider_error", errorId: "ERR-7", message: "Please send that again." } });
  writer.finish({ outcome: { kind: "error", message: "Please try a shorter request." } });
  writer.settle();
  assert.deepEqual(chunks, [
    'event: error\ndata: {"code":"provider_error","errorId":"ERR-7","message":"Please send that again."}\n\n',
    'event: error\ndata: {"message":"Please try a shorter request."}\n\n',
  ], "the compatibility writer preserves the legacy frames without adding AG-UI terminals");
});

for (const input of [
  { wire: "legacy", wireIds: { threadId: "thread-7", runId: "run-7" } },
  { wire: "ag-ui", wireIds: undefined },
] as const) {
  test(`writer selection keeps legacy framing for ${input.wire} with ids=${Boolean(input.wireIds)}`, () => {
    const { res, chunks } = responseFixture();
    // The fallback must not consult AG-UI collaborators before it has both negotiation and ids.
    const deps = { get idGen(): never { return assert.fail("legacy selection must not create AG-UI ids"); } } as RouteDeps;
    const writer = createVisitorTurnWriter({ res, deps, stream: { wire: input.wire }, wireIds: input.wireIds });
    writer.start();
    writer.text({ delta: "Hello" });
    writer.finish({ outcome: { kind: "ok", reason: "stop" } });
    writer.settle();
    assert.deepEqual(chunks, ['event: text\ndata: {"delta":"Hello"}\n\n', 'event: end\ndata: {"reason":"stop"}\n\n']);
  });
}

test("negotiated AG-UI with ids uses the real segment writer and ends the identified turn once", () => {
  const { res, chunks } = responseFixture();
  const deps = { idGen: { newId: () => "message-7" } } as RouteDeps;
  const wireIds = { threadId: "thread-7", runId: "run-7" };
  const writer = createVisitorTurnWriter({ res, deps, stream: { wire: "ag-ui" }, wireIds });
  writer.start();
  writer.directive({ value: { kind: "display", text: "Controls" } });
  writer.text({ delta: "Hello" });
  writer.finish({ outcome: { kind: "ok", reason: "stop" } });
  writer.settle();
  writer.text({ delta: "Late text" });
  const events = chunks.map(chunk => {
    const data = /^data: (.+)$/m.exec(chunk);
    assert.ok(data, `expected an SSE data frame: ${chunk}`);
    return JSON.parse(data[1]!) as Record<string, unknown>;
  });
  const messageId = events.find(event => event.type === "TEXT_MESSAGE_START")?.messageId;
  assert.equal(typeof messageId, "string");
  assert.deepEqual(events, [
    { type: "RUN_STARTED", ...wireIds },
    { type: "CUSTOM", name: "client_directive", value: { kind: "display", text: "Controls" } },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "Hello" },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", ...wireIds, result: { reason: "stop" } },
  ]);
});

for (const httpVersionMajor of [1, 2]) {
  test(`visitor streaming flushes unbuffered SSE headers on HTTP/${httpVersionMajor}`, () => {
    const { res, calls, chunks } = responseFixture();
    // beginStream consumes the protocol fact only; the response port records every header.
    beginStream({ httpVersionMajor } as Request, res);
    assert.deepEqual(calls, [
      ["status", 200],
      ["headers", {
        "content-type": "text/event-stream", "cache-control": "no-cache, no-transform",
        ...(httpVersionMajor === 1 ? { connection: "keep-alive" } : {}), "x-accel-buffering": "no",
      }],
      ["flush"],
    ]);
    assert.deepEqual(chunks, [], "headers are sent before any provider output");
  });
}

test("visitor streaming also supports a response port without flushHeaders", () => {
  const { res, calls } = responseFixture({}, { flush: false });
  beginStream({ httpVersionMajor: 2 } as Request, res);
  assert.deepEqual(calls, [["status", 200], ["headers", {
    "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no",
  }]]);
});
