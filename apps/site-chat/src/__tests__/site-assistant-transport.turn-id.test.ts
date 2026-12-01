import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers } from "@jini-ai/chat/react";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import { createSiteAssistantTransport } from "../site-assistant-transport";

/**
 * Owner decision 11-23 ("visitor chat retry = message-ID dedupe"): every POST for one visitor
 * message carries ONE stable `turnId`, so the server (`visitor-turn-dedupe.ts`) can refuse an
 * automatic retry of a turn it already admitted instead of spending a second provider run.
 */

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

async function runToCompletion(transport: ReturnType<typeof createSiteAssistantTransport>, history: ChatMessage[]): Promise<void> {
  const events: AgentEvent[] = [];
  await new Promise<void>((resolve, reject) => {
    const handlers: RunHandlers = { onEvent: event => { events.push(event); }, onError: reject, onDone: () => resolve() };
    void transport.startRun({ history, signal: new AbortController().signal }, handlers).catch(reject);
  });
  assert.deepEqual(events, [{ kind: "text", text: "hi" }]);
}

/** The AG-UI request carries the turn id as `forwardedProps.turnId`. */
const turnIdOf = (body: Record<string, unknown>) => (body.forwardedProps as { turnId?: unknown }).turnId;
const latestMessageOf = (body: Record<string, unknown>) => (body.messages as Array<{ content?: unknown }>).at(-1)?.content;

const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content }) as ChatMessage;

describe("site assistant transport — stable turn id", () => {
  it("sends the injected turn id in the POST body", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat, newTurnId: () => "turn-0000000001" });
    await runToCompletion(transport, [user("u1", "hello")]);
    assert.equal(bodies.length, 1);
    assert.equal(turnIdOf(bodies[0]!), "turn-0000000001");
    assert.equal(latestMessageOf(bodies[0]!), "hello");
  });

  it("a new user message gets a new turn id", async () => {
    const { bodies, fetchChat } = recordingFetch();
    let n = 0;
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat, newTurnId: () => { n += 1; return `turn-${String(n).padStart(10, "0")}`; } });
    await runToCompletion(transport, [user("u1", "first")]);
    await runToCompletion(transport, [user("u1", "first"), { id: "a1", role: "assistant", content: "hi" } as ChatMessage, user("u2", "second")]);
    assert.deepEqual(bodies.map(turnIdOf), ["turn-0000000001", "turn-0000000002"]);
  });

  it("retrying a user message keeps its turn and thread IDs but uses a fresh run ID", async () => {
    const { bodies, fetchChat } = recordingFetch();
    let minted = 0;
    const transport = createSiteAssistantTransport({}, {
      fetch: fetchChat, newTurnId: () => `turn-${String(++minted).padStart(10, "0")}`,
    });
    await runToCompletion(transport, [user("u1", "hello")]);
    // Retry rebuilds history and the assistant message, preserving only the user's message ID.
    await runToCompletion(transport, [user("u1", "hello")]);
    assert.equal(turnIdOf(bodies[1]!), turnIdOf(bodies[0]!));
    assert.equal(bodies[1]!.threadId, bodies[0]!.threadId);
    assert.notEqual(bodies[1]!.runId, bodies[0]!.runId);
    assert.equal(minted, 1);
  });

  it("retrying an earlier message retains its own turn ID; identical new text is a new turn", async () => {
    const { bodies, fetchChat } = recordingFetch();
    let minted = 0;
    const transport = createSiteAssistantTransport({}, {
      fetch: fetchChat, newTurnId: () => `turn-${String(++minted).padStart(10, "0")}`,
    });
    await runToCompletion(transport, [user("u1", "hello")]);
    await runToCompletion(transport, [user("u2", "hello")]);
    await runToCompletion(transport, [user("u1", "hello")]);
    assert.deepEqual(bodies.map(turnIdOf), ["turn-0000000001", "turn-0000000002", "turn-0000000001"]);
  });

  it("mints the turn id once per message, not once per POST", async () => {
    const { bodies, fetchChat } = recordingFetch();
    let minted = 0;
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat, newTurnId: () => { minted += 1; return "turn-0000000001"; } });
    await runToCompletion(transport, [user("u1", "hello")]);
    assert.equal(minted, 1);
    assert.equal(bodies.length, 1);
  });

  it("defaults to a random UUID when no generator is injected", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    await runToCompletion(transport, [user("u1", "hello")]);
    assert.match(String(turnIdOf(bodies[0]!)), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("keeps one thread id per conversation and starts a new one after New thread", async () => {
    const { bodies, fetchChat } = recordingFetch();
    const transport = createSiteAssistantTransport({}, { fetch: fetchChat });
    await runToCompletion(transport, [user("u1", "first")]);
    await runToCompletion(transport, [user("u1", "first"), { id: "a1", role: "assistant", content: "hi" } as ChatMessage, user("u2", "second")]);
    await runToCompletion(transport, [user("u3", "fresh start")]);
    const [first, second, fresh] = bodies.map((b) => b.threadId);
    assert.equal(second, first, "a later turn of the same conversation keeps its thread");
    assert.notEqual(fresh, first, "a conversation with no earlier turns is a new thread");
    assert.equal(new Set(bodies.map((b) => b.runId)).size, 3, "every turn is its own run");
  });
});
