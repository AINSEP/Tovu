import assert from "node:assert/strict";
import { it } from "node:test";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers } from "@jini-ai/chat/react";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import type { ToolConfirmationDirective } from "@jini-ai/core/contracts/site/client-directives";

import { createSiteAssistantTransport } from "../site-assistant-transport";
import { clearPersistedState, loadPersistedState, savePersistedState } from "../session-store";

/**
 * P6-T2.T browser half: an AG-UI visitor approval is a standard interrupt on the chat route, and
 * the answer is one resume POST to that same route. Kept apart from the React-importing transport
 * suite so it runs without a renderer.
 */

const CHALLENGE = "Ch4llengeNonce_abc-123";
const frame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
const text = (id: string, delta: string) =>
  frame({ type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" })
  + frame({ type: "TEXT_MESSAGE_CONTENT", messageId: id, delta })
  + frame({ type: "TEXT_MESSAGE_END", messageId: id });

function sse(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

it("the live approval posts a resume to chat and keeps its nonce out of storage", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown> & { threadId: string; runId: string };
    calls.push({ url, body });
    if (calls.length === 1) {
      return sse(frame({ type: "RUN_STARTED", threadId: body.threadId, runId: body.runId })
        + text("m1", "Checking. ")
        + frame({ type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId,
          outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message: "Open the page: Go to /docs" }] } })
        + text("m-late", "Do not append after a pause.")
        + frame({ type: "RUN_ERROR", message: "Do not settle the parked turn." }));
    }
    return sse(frame({ type: "RUN_STARTED", threadId: body.threadId, runId: body.runId })
      + text("m2", "Opened it.")
      + frame({ type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId, result: { reason: "stop" } }));
  }) as typeof globalThis.fetch;

  const shown: (ToolConfirmationDirective | null)[] = [];
  const finished: { messages?: ChatMessage[] }[] = [];
  const frontend = { headers: async () => ({}), acceptBrowserInvocation: () => {}, finish: (args: { navigation: boolean; messages?: ChatMessage[] }) => { finished.push(args); } };
  const transport = createSiteAssistantTransport({}, { fetch, frontend, onToolConfirmation: ({ directive }) => { shown.push(directive); } });

  const events: AgentEvent[] = [];
  const errors: Error[] = [];
  let doneEvents: AgentEvent[] | undefined;
  let doneCount = 0;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });
  const handlers: RunHandlers = {
    onEvent: (ev) => events.push(ev), onError: (err) => errors.push(err),
    onDone: (collected) => { doneCount += 1; doneEvents = collected; resolveDone(); },
  };
  const history: ChatMessage[] = [{ id: "u1", role: "user", content: "open the docs" }];
  await transport.startRun({ history, assistantMessageId: "assistant-approval", signal: new AbortController().signal }, handlers);

  for (let i = 0; i < 50 && shown.length === 0; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(shown, [{ kind: "tool_confirmation", challengeId: CHALLENGE, title: "Open the page", summary: "Go to /docs" }]);
  assert.equal(doneCount, 0, "the logical turn stays busy while the visitor decides");

  // A double click answers once: both clicks share the one resume POST.
  const answers = await Promise.all([
    transport.answerApproval({ challengeId: CHALLENGE, allow: true }),
    transport.answerApproval({ challengeId: CHALLENGE, allow: true }),
  ]);
  await done;
  assert.deepEqual(answers, [true, true]);
  assert.equal(calls.length, 2, "exactly one resume POST");
  assert.ok(calls.every((call) => call.url === "/api/site-assistant/chat"), "never POST to /confirm");
  const [start, resume] = calls as [typeof calls[number], typeof calls[number]];
  assert.equal(typeof resume.body.runId, "string");
  assert.notEqual(resume.body.runId, start.body.runId);
  assert.deepEqual(resume.body, {
    threadId: start.body.threadId, runId: resume.body.runId, parentRunId: start.body.runId,
    state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: CHALLENGE, status: "resolved", payload: "allow" }],
  });

  assert.deepEqual(errors, []);
  assert.equal(doneCount, 1, "settled once across both segments");
  assert.deepEqual(events, [{ kind: "text", text: "Checking. " }, { kind: "text", text: "Opened it." }]);
  assert.equal(shown.at(-1), null, "the card clears when the turn settles");
  assert.equal(await transport.answerApproval({ challengeId: CHALLENGE, allow: false }), false, "a settled approval cannot be answered again");
  assert.equal(calls.length, 2);

  // The host persists what the transport hands it; the nonce must reach none of it.
  // An in-memory SessionStore stands in for the tab's storage: the storage encapsulation guard keeps
  // real storage globals out of every file but session-store.ts, and the persisted bytes are the same.
  const saved = new Map<string, string>();
  const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
  savePersistedState({ storage: store, state: { open: true, messages: finished.at(-1)?.messages ?? [] } });
  const persisted = JSON.stringify({ events, doneEvents, finished, session: [...saved] });
  assert.ok(persisted.includes("Opened it."), "the probe actually captured the transcript");
  assert.ok(!persisted.includes(CHALLENGE), "the challenge never enters events, history or storage");
  assert.ok(!persisted.includes("Open the page"), "the prompt text stays in the live card only");
  assert.deepEqual(loadPersistedState(store), { open: true, messages: [
    { id: "u1", role: "user", content: "open the docs" },
    { id: "assistant-approval", role: "assistant", content: "Checking. Opened it.", events: [
      { kind: "text", text: "Checking. " }, { kind: "text", text: "Opened it." },
    ], runStatus: "succeeded" },
  ] });
  clearPersistedState(store);
  assert.deepEqual([...saved], []);
  assert.deepEqual(loadPersistedState(store), { open: false, messages: [] });
});

it("visitor cancel uses a fresh request and wins once against a late click", { timeout: 3_000 }, async () => {
  const calls: { url: string; body: Record<string, unknown>; init: RequestInit }[] = [];
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  let releaseHeaders!: () => void;
  const freshHeaders = new Promise<void>(resolve => { releaseHeaders = resolve; });
  let postCancel!: () => void;
  const cancellationPosted = new Promise<void>(resolve => { postCancel = resolve; });
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown> & { threadId: string; runId: string };
    calls.push({ url, body, init });
    if (calls.length === 1) {
      return sse(frame({ type: "RUN_STARTED", threadId: body.threadId, runId: body.runId })
        + text("m1", "Checking.")
        + frame({ type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId,
          outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message: "Open the page: Go to /docs" }] } }));
    }
    postCancel();
    return new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  const shown: (ToolConfirmationDirective | null)[] = [];
  const headerSignals: (AbortSignal | undefined)[] = [];
  const frontend = {
    headers: async (required?: { signal?: AbortSignal }) => {
      headerSignals.push(required?.signal);
      if (headerSignals.length === 1) return { "x-frontend-tab": "initial-cred" };
      await freshHeaders;
      return { "x-frontend-tab": "fresh-cred" };
    },
    acceptBrowserInvocation: () => {},
    finish: () => {},
  };
  const transport = createSiteAssistantTransport({}, { fetch, frontend, onToolConfirmation: ({ directive }) => {
    shown.push(directive);
    if (directive) show();
  } });
  const errors: Error[] = [];
  const live: AgentEvent[] = [];
  const completed: AgentEvent[][] = [];
  const handlers: RunHandlers = { onEvent: ev => live.push(ev), onError: err => errors.push(err), onDone: events => completed.push(events) };
  const { runId } = await transport.startRun({ history: [{ id: "u1", role: "user", content: "open the docs" }], signal: new AbortController().signal }, handlers);
  await visible;
  assert.equal(shown[0]?.challengeId, CHALLENGE);

  await transport.stopRun(runId);
  assert.equal(await transport.answerApproval({ challengeId: CHALLENGE, allow: true }), false, "a late click loses even before the cancel POST");
  await transport.stopRun(runId);
  assert.equal(calls.length, 1, "the cancellation waits for fresh credentials");
  releaseHeaders();
  await cancellationPosted;

  // Stop is the owner's answer: one deny on the same correlators, never a silent wait for expiry.
  assert.equal(calls.length, 2, "exactly one cancelled resume");
  const [start, cancelled] = calls as [typeof calls[number], typeof calls[number]];
  assert.equal(cancelled.url, "/api/site-assistant/chat", "the existing chat route, no new one");
  assert.deepEqual(cancelled.body, {
    threadId: start.body.threadId, runId: cancelled.body.runId, parentRunId: start.body.runId,
    state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: CHALLENGE, status: "cancelled" }],
  });
  assert.notEqual(cancelled.body.runId, start.body.runId);
  assert.equal(start.init.signal?.aborted, true);
  assert.deepEqual(headerSignals, [start.init.signal, undefined], "refresh credentials without the aborted request signal");
  assert.equal(new Headers(cancelled.init.headers).get("x-frontend-tab"), "fresh-cred");
  assert.equal(cancelled.init.signal, undefined);
  assert.equal(cancelled.init.keepalive, true);
  assert.deepEqual(errors, [], "a visitor's own Stop is not an error");
  assert.deepEqual(live, [{ kind: "text", text: "Checking." }]);
  assert.deepEqual(completed, [live], "the challenge never enters the transcript");
  assert.equal(shown.at(-1), null);
});

it("idle expiry cancels a parked approval and reports one timeout while disposing the resume response", { timeout: 3_000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: { url: string; init: RequestInit; body: { threadId: string; runId: string } }[] = [];
  let dispose!: () => void;
  const disposed = new Promise<void>(resolve => { dispose = resolve; });
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  let headersReads = 0;
  const cards: (ToolConfirmationDirective | null)[] = [];
  const transport = createSiteAssistantTransport({}, {
    idleTimeoutMs: 100,
    frontend: {
      headers: async () => {
        if (++headersReads === 1) return { "x-frontend-tab": "binding-before-idle" };
        throw new Error("lost the page binding");
      },
      acceptBrowserInvocation: () => {},
      finish: () => {},
    },
    onToolConfirmation: ({ directive }) => { cards.push(directive); if (directive) show(); },
    fetch: async (url, init = {}) => {
      const body = JSON.parse(String(init.body)) as { threadId: string; runId: string };
      requests.push({ url: String(url), init, body });
      if (requests.length === 1) {
        return sse(frame({ type: "RUN_STARTED", threadId: body.threadId, runId: body.runId })
          + frame({ type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId,
            outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message: "Open the page: Go to /docs" }] } }));
      }
      if (requests.length !== 2) throw new Error("unexpected extra approval request");
      return new Response(new ReadableStream<Uint8Array>({ cancel: dispose }));
    },
  });
  const errors: string[] = [];
  const seenEvents: AgentEvent[] = [];
  const completed: AgentEvent[][] = [];
  await transport.startRun({ history: [{ id: "u1", role: "user", content: "open the docs" }], signal: new AbortController().signal }, {
    onEvent: event => seenEvents.push(event),
    onError: error => errors.push(error.message),
    onDone: events => completed.push(events),
  });
  await visible;
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(99);
  assert.deepEqual(completed, []);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  await disposed;

  const initial = requests[0]!;
  const cancelled = requests[1]!;
  assert.equal(cancelled.url, "/api/site-assistant/chat");
  assert.deepEqual(cancelled.body, {
    threadId: initial.body.threadId, runId: cancelled.body.runId, parentRunId: initial.body.runId,
    state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: CHALLENGE, status: "cancelled" }],
  });
  assert.notEqual(cancelled.body.runId, initial.body.runId);
  const { body, ...requestOptions } = cancelled.init;
  assert.equal(JSON.parse(String(body)).parentRunId, initial.body.runId);
  assert.deepEqual(requestOptions, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream; agui=1" },
    credentials: "same-origin", mode: "same-origin", redirect: "error", keepalive: true,
  });
  assert.equal(headersReads, 2);
  assert.deepEqual(errors, ["Couldn't get an answer: the site took too long to respond. Try again."]);
  assert.deepEqual(seenEvents, []);
  assert.deepEqual(completed, [[]]);
  assert.deepEqual(cards, [{ kind: "tool_confirmation", challengeId: CHALLENGE, title: "Open the page", summary: "Go to /docs" }, null]);
  assert.equal(await transport.answerApproval({ challengeId: CHALLENGE, allow: true }), false);
  assert.equal(requests.length, 2);
});

it("Stop aborts an in-flight answer without posting a second cancellation for the same approval", { timeout: 3_000 }, async () => {
  const decisions: unknown[] = [];
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  let beginResume!: (signal: AbortSignal) => void;
  const resumeStarted = new Promise<AbortSignal>(resolve => { beginResume = resolve; });
  const transport = createSiteAssistantTransport({}, {
    onToolConfirmation: ({ directive }) => { if (directive) show(); },
    fetch: async (url, init = {}) => {
      if (url !== "/api/site-assistant/chat") throw new Error(`unexpected chat route: ${String(url)}`);
      const body = JSON.parse(String(init.body)) as { threadId: string; runId: string; resume?: unknown };
      if (!body.resume) {
        return sse(frame({ type: "RUN_STARTED", threadId: body.threadId, runId: body.runId })
          + frame({ type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId,
            outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message: "Open the page: Go to /docs" }] } }));
      }
      decisions.push(body.resume);
      if (decisions.length !== 1) return new Response(null, { status: 204 });
      const signal = init.signal!;
      beginResume(signal);
      return new Promise<Response>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
  });
  const errors: string[] = [];
  const completed: AgentEvent[][] = [];
  const { runId } = await transport.startRun({ history: [{ id: "u1", role: "user", content: "open the docs" }], signal: new AbortController().signal }, {
    onEvent: () => {},
    onError: error => errors.push(error.message),
    onDone: events => completed.push(events),
  });
  await visible;
  const answer = transport.answerApproval({ challengeId: CHALLENGE, allow: true });
  const signal = await resumeStarted;
  assert.equal(signal.aborted, false);
  await transport.stopRun(runId);
  assert.equal(await answer, false);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(signal.aborted, true);
  assert.deepEqual(decisions, [[{ interruptId: CHALLENGE, status: "resolved", payload: "allow" }]]);
  assert.deepEqual(errors, []);
  assert.deepEqual(completed, [[]]);
});

for (const message of [undefined, "Allow search?"]) {
  it(`an approval with message=${String(message)} renders an empty summary and resumes a denial`, { timeout: 3_000 }, async () => {
    const requests: Record<string, unknown>[] = [];
    const cards: (ToolConfirmationDirective | null)[] = [];
    let show!: () => void, finish!: () => void;
    const visible = new Promise<void>(resolve => { show = resolve; });
    const completed = new Promise<void>(resolve => { finish = resolve; });
    const events: AgentEvent[] = [], errors: Error[] = [];
    const transport = createSiteAssistantTransport({}, {
      onToolConfirmation: ({ directive }) => { cards.push(directive); if (directive) show(); },
      fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as { threadId: string; runId: string };
        requests.push(body);
        if (url !== "/api/site-assistant/chat" || requests.length > 2) throw new Error("unexpected approval POST");
        const ids = { threadId: body.threadId, runId: body.runId };
        const start = frame({ type: "RUN_STARTED", ...ids });
        return sse(requests.length === 1 ? start + frame({ type: "RUN_FINISHED", ...ids,
          outcome: { type: "interrupt", interrupts: [{ id: CHALLENGE, reason: "confirmation", message }] },
        }) : start + text("denied", "The action was declined.") + frame({ type: "RUN_FINISHED", ...ids }));
      },
    });
    await transport.startRun({ history: [{ id: "u", role: "user", content: "search" }], signal: new AbortController().signal }, {
      onEvent: event => events.push(event), onError: error => errors.push(error), onDone: finish,
    });
    await visible;
    assert.deepEqual(cards, [{ kind: "tool_confirmation", challengeId: CHALLENGE, title: message ?? "", summary: "" }]);
    assert.equal(await transport.answerApproval({ challengeId: CHALLENGE, allow: false }), true);
    await completed;
    assert.deepEqual(requests[1], {
      threadId: requests[0]!.threadId, runId: requests[1]!.runId, parentRunId: requests[0]!.runId,
      state: null, messages: [], tools: [], context: [],
      resume: [{ interruptId: CHALLENGE, status: "resolved", payload: "deny" }],
    });
    assert.notEqual(requests[1]!.runId, requests[0]!.runId);
    assert.equal(requests.length, 2);
    assert.deepEqual(events, [{ kind: "text", text: "The action was declined." }]);
    assert.deepEqual(errors, []);
    assert.equal(cards.at(-1), null);
  });
}

for (const [id, message] of [["short", "Allow search?"], [CHALLENGE, "t".repeat(201)], [CHALLENGE, `Allow: ${"s".repeat(241)}`]]) {
  it(`an invalid approval id/title/summary (${id}, ${message.length}) fails closed`, { timeout: 3_000 }, async () => {
    const requests: unknown[] = [], cards: (ToolConfirmationDirective | null)[] = [], errors: string[] = [], events: AgentEvent[] = [];
    let finish!: () => void;
    const completed = new Promise<void>(resolve => { finish = resolve; });
    const transport = createSiteAssistantTransport({}, {
      onToolConfirmation: ({ directive }) => { cards.push(directive); },
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { threadId: string; runId: string };
        requests.push(body);
        const ids = { threadId: body.threadId, runId: body.runId };
        return sse(frame({ type: "RUN_STARTED", ...ids }) + frame({ type: "RUN_FINISHED", ...ids,
          outcome: { type: "interrupt", interrupts: [{ id, reason: "confirmation", message }] },
        }));
      },
    });
    await transport.startRun({ history: [{ id: "u", role: "user", content: "search" }], signal: new AbortController().signal }, {
      onEvent: event => events.push(event), onError: error => errors.push(error.message), onDone: finish,
    });
    await completed;
    assert.deepEqual(errors, ["Couldn't get an answer from this site. Reload the page and try again."]);
    assert.deepEqual(events, []);
    assert.deepEqual(cards, [null]);
    assert.equal(await transport.answerApproval({ challengeId: id!, allow: true }), false);
    assert.equal(requests.length, 1);
  });
}
