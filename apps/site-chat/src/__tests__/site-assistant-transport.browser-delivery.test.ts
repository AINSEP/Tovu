import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers } from "@jini-ai/chat/react";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { createSiteAssistantTransport } from "../site-assistant-transport";

const CHALLENGE = "Ch4llengeNonce_abc-123";
type Wire = { threadId: string; runId: string };
const frame = (event: Record<string, unknown>, _optional = {}) => `data: ${JSON.stringify(event)}\n\n`;
const started = (wire: Wire, _optional = {}) => frame({ type: "RUN_STARTED", ...wire });
const finished = (wire: Wire, _optional = {}) => frame({ type: "RUN_FINISHED", ...wire });

function pageCall({ id, runId = "logical-run", capabilityId = "open-page" }: {
  id: string; runId?: string; capabilityId?: string;
}, _optional = {}): string {
  return frame({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: "tovu.page_action" })
    + frame({ type: "TOOL_CALL_ARGS", toolCallId: id,
      delta: JSON.stringify({ runId, invocationId: id, capabilityId, input: { path: "/docs" } }) })
    + frame({ type: "TOOL_CALL_END", toolCallId: id });
}

function reply(_required = {}, _optional = {}): string {
  return frame({ type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" })
    + frame({ type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: "Opening the docs." })
    + frame({ type: "TEXT_MESSAGE_END", messageId: "answer" });
}

function observation(_required = {}, _optional = {}) {
  const events: AgentEvent[] = [];
  const errors: Error[] = [];
  const delivered: unknown[] = [];
  const saved: ChatMessage[][] = [];
  let doneCount = 0;
  let resolveDone = () => {};
  const done = new Promise<void>(resolve => { resolveDone = resolve; });
  const handlers: RunHandlers = {
    onEvent: event => events.push(event), onError: error => errors.push(error),
    onDone: () => { doneCount += 1; resolveDone(); },
  };
  const frontend = {
    headers: async () => ({}), acceptBrowserInvocation: (value: unknown) => { delivered.push(value); },
    finish: ({ messages }: { messages?: ChatMessage[] }) => { if (messages) saved.push(messages); },
  };
  return { events, errors, delivered, saved, done, handlers, frontend, doneCount: () => doneCount };
}

/** Exercise the real Jini fetch agent and bounded reducer through the host's page-delivery binding. */
function server({ respond }: { respond: (required: { wire: Wire; index: number }) => string }, _optional = {}) {
  const calls: Wire[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const wire = JSON.parse(String(init?.body)) as Wire;
    calls.push(wire);
    return new Response(respond({ wire, index: calls.length }), { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch, calls };
}

const input = ({ messageId = "user" }: { messageId?: string } = {}, _optional = {}) => ({
  history: [{ id: messageId, role: "user" as const, content: "Open the docs" }], signal: new AbortController().signal,
});

it("delivers a repeated complete page invocation once and keeps tool data out of the saved reply", async () => {
  const observed = observation();
  const http = server({ respond: ({ wire }) => started(wire)
    + pageCall({ id: "once" }) + pageCall({ id: "once" }) + reply() + finished(wire) });
  const transport = createSiteAssistantTransport({}, { fetch: http.fetch, frontend: observed.frontend });
  await transport.startRun(input(), observed.handlers);
  await observed.done;
  assert.deepEqual(observed.delivered, [{ runId: "logical-run", action: {
    invocationId: "once", capabilityId: "open-page", input: { path: "/docs" },
  } }]);
  assert.deepEqual(observed.events, [{ kind: "text", text: "Opening the docs." }]);
  assert.deepEqual(observed.saved[0]?.[1]?.events, observed.events);
  assert.deepEqual(observed.errors, []);
  assert.equal(observed.doneCount(), 1);
  assert.equal(http.calls.length, 1);
});

it("retains delivery deduplication and the logical-run pin across an approval resume", async (t) => {
  const observed = observation();
  let showCard = () => {};
  const shown = new Promise<void>(resolve => { showCard = resolve; });
  const http = server({ respond: ({ wire, index }) => index === 1
    ? started(wire) + pageCall({ id: "once" }) + frame({ type: "RUN_FINISHED", ...wire,
      outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message: "Open: Go to docs" }] } })
    : started(wire) + pageCall({ id: "once" }) + pageCall({ id: "foreign", runId: "another-run" })
      + pageCall({ id: "next" }) + reply() + finished(wire) });
  const transport = createSiteAssistantTransport({}, { fetch: http.fetch, frontend: observed.frontend,
    onToolConfirmation: ({ directive }) => { if (directive) showCard(); } });
  const { runId } = await transport.startRun(input(), observed.handlers);
  t.after(() => transport.stopRun(runId));
  await shown;
  assert.equal(observed.doneCount(), 0);
  assert.equal(await transport.answerApproval({ challengeId: CHALLENGE, allow: true }), true);
  await observed.done;
  assert.deepEqual(observed.delivered, ["once", "next"].map(invocationId => ({ runId: "logical-run", action: {
    invocationId, capabilityId: "open-page", input: { path: "/docs" },
  } })));
  assert.equal(http.calls.length, 2);
  assert.equal(http.calls[0]?.threadId, http.calls[1]?.threadId);
  assert.notEqual(http.calls[0]?.runId, http.calls[1]?.runId);
  assert.deepEqual(observed.events, [{ kind: "text", text: "Opening the docs." }]);
  assert.deepEqual(observed.errors, []);
  assert.equal(observed.doneCount(), 1);
});

it("rejects blank page-delivery identities before they can pin the logical run", async () => {
  const observed = observation();
  const http = server({ respond: ({ wire }) => started(wire)
    + pageCall({ id: "blank-run", runId: " " })
    + pageCall({ id: "blank-capability", runId: "untrusted-run", capabilityId: " " })
    + pageCall({ id: "valid" }) + reply() + finished(wire) });
  const transport = createSiteAssistantTransport({}, { fetch: http.fetch, frontend: observed.frontend });
  await transport.startRun(input(), observed.handlers);
  await observed.done;
  assert.deepEqual(observed.delivered, [{ runId: "logical-run", action: {
    invocationId: "valid", capabilityId: "open-page", input: { path: "/docs" },
  } }]);
  assert.deepEqual(observed.errors, []);
  assert.equal(observed.doneCount(), 1);
});

it("starts a fresh delivery scope for the next visitor turn on the same transport", async () => {
  const first = observation();
  const second = observation();
  const delivered: unknown[] = [];
  const http = server({ respond: ({ wire, index }) => started(wire)
    + pageCall({ id: "same-id", runId: `logical-${index}` }) + reply() + finished(wire) });
  const transport = createSiteAssistantTransport({}, { fetch: http.fetch, frontend: {
    ...first.frontend, acceptBrowserInvocation: value => { delivered.push(value); },
  } });
  await transport.startRun(input(), first.handlers);
  await first.done;
  await transport.startRun(input({ messageId: "next-user" }), second.handlers);
  await second.done;
  assert.deepEqual(delivered, [1, 2].map(index => ({ runId: `logical-${index}`, action: {
    invocationId: "same-id", capabilityId: "open-page", input: { path: "/docs" },
  } })));
  assert.deepEqual([...first.errors, ...second.errors], []);
  assert.deepEqual([first.doneCount(), second.doneCount()], [1, 1]);
});
