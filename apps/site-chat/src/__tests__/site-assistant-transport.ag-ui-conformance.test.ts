import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";

import type { RunHandlers } from "@jini-ai/chat/react";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import { createSiteAssistantTransport, type VisitorFrontend } from "../site-assistant-transport";

/**
 * AG-UI 1.0 conformance of the visitor surface, both directions: the official schema accepts the
 * request the transport sends, and the server's own recorded golden reply replays to one success.
 * The golden records the ids the server echoed from its test request, so the replay substitutes the
 * ids this transport sent; the bytes are otherwise exactly the server's.
 */
const GOLDEN = new URL("../../../website/src/server/__tests__/goldens/site-chat-stream.ag-ui.golden.json", import.meta.url);

async function runConformance({ reply }: {
  reply: "plain reply" | "no reply" | ((ids: { threadId: string; runId: string }) => string);
}, _optional = {}) {
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, { body: string }>;
  let sent: unknown;
  const fetch = (async (_url: string, init: RequestInit) => {
    assert.equal(_url, "/api/site-assistant/chat");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("accept"), "text/event-stream; agui=1");
    sent = JSON.parse(String(init.body));
    const ids = RunAgentInputSchema.parse(sent);
    const body = typeof reply === "function" ? reply(ids)
      : golden[reply]!.body.replaceAll('"thread-1"', JSON.stringify(ids.threadId)).replaceAll('"run-1"', JSON.stringify(ids.runId));
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as typeof globalThis.fetch;
  const events: AgentEvent[] = [];
  const errors: Error[] = [];
  let done = 0;
  let resolveDone!: () => void;
  const settled = new Promise<void>((resolve) => { resolveDone = resolve; });
  const handlers: RunHandlers = { onEvent: (ev) => events.push(ev), onError: (err) => errors.push(err), onDone: () => { done += 1; resolveDone(); } };
  const finishes: Parameters<VisitorFrontend["finish"]>[0][] = [];
  const invocations: Parameters<VisitorFrontend["acceptBrowserInvocation"]>[0][] = [];
  const transport = createSiteAssistantTransport({}, { fetch, frontend: { headers: async () => ({}),
    acceptBrowserInvocation: args => { invocations.push(args); }, finish: (args) => { finishes.push(args); } } });
  await transport.startRun({ history: [
    { id: "u1", role: "user", content: "earlier question" },
    { id: "a1", role: "assistant", content: "earlier answer" },
    { id: "u2", role: "user", content: "hello" },
  ], signal: new AbortController().signal }, handlers);
  await settled;
  return { sent, events, errors, done, finishes, invocations };
}

it("the visitor request is an AG-UI 1.0 RunAgentInput and the recorded server reply replays to one success", async () => {
  const { sent, events, errors, done, finishes, invocations } = await runConformance({ reply: "plain reply" });
  const input = RunAgentInputSchema.parse(sent);
  assert.deepEqual(input.messages.map((m) => [m.id, m.role, m.content]), [["u1", "user", "earlier question"], ["a1", "assistant", "earlier answer"], ["u2", "user", "hello"]]);
  // The schema normalizes `state` away; the wire itself carries an explicit null.
  assert.deepEqual([(sent as { state?: unknown }).state, input.tools, input.context], [null, [], []]);
  assert.equal(typeof (input.forwardedProps as { turnId?: unknown }).turnId, "string");
  assert.deepEqual(events, [{ kind: "text", text: "Hello from the site." }]);
  assert.deepEqual(errors, []);
  assert.equal(done, 1);
  assert.deepEqual(finishes.map((f) => f.navigation), [false]);
  assert.deepEqual(invocations, []);
});

it("the recorded NO_REPLY terminal reports the safe error once and completes without transcript events", async () => {
  const result = await runConformance({ reply: "no reply" });
  RunAgentInputSchema.parse(result.sent);
  assert.deepEqual(result.errors.map(error => ({ name: error.name, message: error.message })), [{
    name: "Error", message: "Couldn't get an answer: the assistant sent no reply. Try again.",
  }]);
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.invocations, []);
  assert.equal(result.done, 1);
  assert.deepEqual(result.finishes, []);
});

it("a complete AG-UI page action delivers its exact logical run and capability outside transcript events", async () => {
  const result = await runConformance({ reply: ({ threadId, runId }) => [
    { type: "RUN_STARTED", threadId, runId },
    { type: "TEXT_MESSAGE_START", messageId: "reply", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "reply", delta: "Opening the docs." },
    { type: "TEXT_MESSAGE_END", messageId: "reply" },
    { type: "TOOL_CALL_START", toolCallId: "page-call", toolCallName: "tovu.page_action" },
    { type: "TOOL_CALL_ARGS", toolCallId: "page-call", delta: JSON.stringify({
      runId: "logical-run", invocationId: "page-call", capabilityId: "open-page", input: { path: "/docs" },
    }) },
    { type: "TOOL_CALL_END", toolCallId: "page-call" },
    { type: "RUN_FINISHED", threadId, runId, result: { reason: "navigation" } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join("") });
  assert.deepEqual(result.invocations, [{ runId: "logical-run", action: {
    invocationId: "page-call", capabilityId: "open-page", input: { path: "/docs" },
  } }]);
  assert.deepEqual(result.events, [{ kind: "text", text: "Opening the docs." }]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.done, 1);
  assert.deepEqual(result.finishes.map(finish => finish.navigation), [true]);
});
