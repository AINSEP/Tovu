import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers, StartRunInput } from "@jini-ai/chat/react";

import { buildVisitorRunInput, createSiteAssistantTransport } from "../site-assistant-transport";

/** Repeated deliveries share an attempt; an explicit Retry allocates a fresh attempt. */

/** A complete AG-UI reply echoing the request's correlators, as the server does. */
function endedStream({ threadId, runId }: { threadId: unknown; runId: unknown }): Response {
  const frame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frame({ type: "RUN_STARTED", threadId, runId })
        + frame({ type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" })
        + frame({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "hi" })
        + frame({ type: "TEXT_MESSAGE_END", messageId: "m1" })
        + frame({ type: "RUN_FINISHED", threadId, runId, result: { reason: "stop" } })));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function recordingFetch() {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchChat = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    return endedStream({ threadId: body.threadId, runId: body.runId });
  }) as typeof fetch;
  return { bodies, fetchChat };
}

function runToCompletion({ transport, history }: { transport: ReturnType<typeof createSiteAssistantTransport>; history: ChatMessage[] }, identity: { userMessageId?: string; attemptId?: string; assistantMessageId?: string } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const handlers: RunHandlers = { onEvent: () => {}, onError: reject, onDone: () => resolve() };
    const input: StartRunInput & typeof identity = { history, signal: new AbortController().signal, ...identity };
    void transport.startRun(input, handlers).catch(reject);
  });
}

/** The AG-UI request carries the turn id as `forwardedProps.turnId`. */
const turnIdOf = (body: Record<string, unknown>) => (body.forwardedProps as { turnId?: unknown }).turnId;
const latestMessageOf = (body: Record<string, unknown>) => (body.messages as Array<{ content?: unknown }>).at(-1)?.content;

const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content }) as ChatMessage;

describe("site assistant transport — stable turn id", () => {
  it("retries one user message with stable turn identity and fresh attempt identities", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    const history = [user("user-message-0001", "hello")];
    await runToCompletion({ transport, history }, { attemptId: "attempt-0001" });
    await runToCompletion({ transport, history }, { attemptId: "attempt-0002" });
    await runToCompletion({ transport, history }, { attemptId: "attempt-0003" });
    assert.deepEqual(bodies.map(turnIdOf), Array(3).fill("user-message-0001"));
    assert.deepEqual(bodies.map((b) => (b.forwardedProps as { attemptId: string }).attemptId),
      ["attempt-0001", "attempt-0002", "attempt-0003"]);
    assert.equal(new Set(bodies.map((b) => b.runId)).size, 3);
    assert.equal(new Set(bodies.map((b) => b.threadId)).size, 1, "Retry stays on its original thread");
  });

  it("repeated delivery of the same attempt retains both dedupe identities", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    const history = [user("user-message-0001", "hello")];
    const identity = { userMessageId: "logical-user-0001", attemptId: "attempt-0001" };
    await runToCompletion({ transport, history }, identity);
    await runToCompletion({ transport, history }, identity);
    assert.deepEqual(bodies.map((b) => b.forwardedProps), [
      { turnId: "logical-user-0001", attemptId: "attempt-0001" },
      { turnId: "logical-user-0001", attemptId: "attempt-0001" },
    ]);
  });

  it("a fresh submission with identical text has a distinct turn id", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    await runToCompletion({ transport, history: [user("user-message-0001", "hello")] });
    await runToCompletion({ transport, history: [user("user-message-0002", "hello")] });
    assert.deepEqual(bodies.map(turnIdOf), ["user-message-0001", "user-message-0002"]);
    assert.deepEqual(bodies.map(latestMessageOf), ["hello", "hello"]);
    assert.notEqual((bodies[0]!.forwardedProps as { attemptId: string }).attemptId,
      (bodies[1]!.forwardedProps as { attemptId: string }).attemptId);
  });

  it("uses the preallocated assistant attempt identity for older hook callers", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    const history = [user("user-message-0001", "hello")];
    await runToCompletion({ transport, history }, { assistantMessageId: "assistant-attempt-0001" });
    await runToCompletion({ transport, history }, { assistantMessageId: "assistant-attempt-0002" });
    assert.deepEqual(bodies.map((b) => (b.forwardedProps as { attemptId: string }).attemptId),
      ["assistant-attempt-0001", "assistant-attempt-0002"]);
  });

  it("keeps one thread id per conversation and starts a new one after New thread", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    await runToCompletion({ transport, history: [user("u1", "first")] });
    await runToCompletion({ transport, history: [user("u1", "first"), { id: "a1", role: "assistant", content: "hi" } as ChatMessage, user("u2", "second")] });
    await runToCompletion({ transport, history: [user("u3", "fresh start")] });
    const [first, second, fresh] = bodies.map((b) => b.threadId);
    assert.equal(second, first, "a later turn of the same conversation keeps its thread");
    assert.notEqual(fresh, first, "a conversation with no earlier turns is a new thread");
    assert.equal(new Set(bodies.map((b) => b.runId)).size, 3, "every turn is its own run");
  });
});

it("omits history left blank by the Unicode boundary and keeps whole characters", () => {
  const history: ChatMessage[] = [
    { id: "blank", role: "assistant", content: " ".repeat(1999) + "🌍" },
    { id: "split", role: "user", content: "x".repeat(1999) + "🌍" },
    { id: "fits", role: "assistant", content: "y".repeat(1998) + "🌍!" },
    { id: "latest", role: "user", content: "next" },
  ];
  const input = { history, signal: new AbortController().signal };
  const run = buildVisitorRunInput({ input, threadId: "thread", runId: "run" });
  assert.deepEqual(run.messages, [
    { id: "split", role: "user", content: "x".repeat(1999) },
    { id: "fits", role: "assistant", content: "y".repeat(1998) + "🌍" },
    history[3],
  ]);
});
