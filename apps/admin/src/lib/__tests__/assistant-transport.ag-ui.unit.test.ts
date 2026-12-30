import { afterEach, describe, expect, test, vi } from "vitest";

import type { AgUiEvent } from "@jini-ai/chat/core/ag-ui";
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from "@jini-ai/chat/core/ag-ui/reduction";
import { EventType } from "@ag-ui/core";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers } from "@jini-ai/chat/react";

import {
  AG_UI_RUN_PATH,
  agUiRunClient,
  createAdminAgUiRunClient,
  type AdminAgUiDurablePorts,
  isAgUiTransportEnabled,
} from "../assistant-transport-ag-ui";
import { turnUsage } from "@jini-ai/chat/core";
import { createTovuAssistantTransport } from "../assistant-transport";
import { flushMicrotasks, streamFromChunks } from "./assistant-transport.test-helpers";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file ADR-059's AG-UI canary transport — the client-side half. Mirrors
 * `assistant-transport.byok.unit.test.ts`'s structure (pure dispatch/translate tests first, then
 * end-to-end `startRun` tests driving a real `ReadableStream`), since `startAgUiRun` is built on
 * the identical held-open-POST shape `startByokRun` established.
 *
 * ADR-059 Decision 3 (AMENDED): `assistant-transport-ag-ui.ts` now drives a real `@ag-ui/client`
 * `HttpAgent` rather than hand-parsing SSE frames itself. Several of this file's assertions reflect
 * real behavior found by reading that package's compiled source (not guessed): the request body is
 * a real `RunAgentInput` (every message needs an `id`, and `agentId` rides in `forwardedProps`).
 * Refused HTTP responses go through the host's bounded refusal reader. Before that reader, HTTP
 * error messages came from the package's own `runHttpRequest` in the format `HTTP <status>: <body>`,
 * and a body-read failure while fetching error detail surfaced the RAW rejection unwrapped (no
 * status prefix) — a real behavior difference from the old hand-rolled fallback, not preserved for
 * compatibility.
 *
 * ADR-059 Decision 6 names one case as a required regression: the interruption sequence (text ->
 * tool_use -> text again) must round-trip through the real AG-UI wire frames without the second
 * text segment being mistaken for a continuation of the first. See the dedicated describe block
 * near the bottom.
 */

function handlers(): RunHandlers & { events: AgentEvent[]; errors: Error[]; done: AgentEvent[] | null } {
  const events: AgentEvent[] = [];
  const errors: Error[] = [];
  let done: AgentEvent[] | null = null;
  return {
    events,
    errors,
    get done() {
      return done;
    },
    onEvent: (ev: AgentEvent) => events.push(ev),
    onError: (err: Error) => errors.push(err),
    onDone: (finalEvents: AgentEvent[]) => {
      done = finalEvents;
    },
  } as unknown as RunHandlers & { events: AgentEvent[]; errors: Error[]; done: AgentEvent[] | null };
}

const CONNECTION_ERROR_ID = "ERR-1234-5678-90AB-CDEF";
const REPORTED_CONNECTION_FAILURE = `The assistant connection stopped. Send the message again. (error ${CONNECTION_ERROR_ID})`;

function recordingAgUiClient() {
  const record = vi.fn(() => ({ errorId: CONNECTION_ERROR_ID }));
  const client = createAdminAgUiRunClient({ durable: {
    followRun: vi.fn(),
    cancelRun: vi.fn(),
    cancelPendingRun: vi.fn(),
  } }, { reporter: { record } });
  return { client, record };
}

const CUSTOM_EVENT_NAMES = { usage: "tovu.usage", status: "tovu.status", extensionPrefix: "tovu.ext." };
const HISTORY: ChatMessage[] = [{ id: "1", role: "user", content: "find my posts" }];

/** One AG-UI SSE frame, wire-formatted exactly as `assistant-ag-ui.ts` sends it (and exactly what
 *  `@ag-ui/client`'s own `parseSSEStream` expects): `data: <json>\n\n`, no `event:` field. */
/** A standard event carrying extra fields, as the projection writes them on the passthrough wire;
 *  AG-UI 1.0's generated event types are closed, so a fresh literal would be refused. */
function extraFieldEvent<E extends AgUiEvent>(event: E): AgUiEvent {
  return event;
}

function frame(event: AgUiEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

describe("isAgUiRunId", () => {
  test("matches only agui:-prefixed ids", () => {
    expect(agUiRunClient.isAgUiRunId({ runId: "agui:abc" }, {})).toBe(true);
    expect(agUiRunClient.isAgUiRunId({ runId: "byok:abc" }, {})).toBe(false);
    expect(agUiRunClient.isAgUiRunId({ runId: "run-123" }, {})).toBe(false);
  });
});

describe("isAgUiTransportEnabled", () => {
  afterEach(() => {
    localStorage.removeItem("tovu:assistant-ag-ui");
  });

  test("off by default", () => {
    expect(isAgUiTransportEnabled()).toBe(false);
  });

  test("on once the localStorage flag is set to '1'", () => {
    localStorage.setItem("tovu:assistant-ag-ui", "1");
    expect(isAgUiTransportEnabled()).toBe(true);
  });

  test("any other value (including 'true') is treated as off — only the exact string '1' opts in", () => {
    localStorage.setItem("tovu:assistant-ag-ui", "true");
    expect(isAgUiTransportEnabled()).toBe(false);
  });

  test("an environment with no localStorage at all (e.g. SSR) is off, not a throw", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(isAgUiTransportEnabled()).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("translateAgUiEventToAgentEvent — direct mappings", () => {
  test("TEXT_MESSAGE_CONTENT / REASONING_MESSAGE_CONTENT map to text/thinking deltas", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "hi" }, state: state }, {})).toEqual([
      { kind: "text", text: "hi" },
    ]);
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.REASONING_MESSAGE_CONTENT, messageId: "r1", delta: "hmm" }, state: state }, {})).toEqual([
      { kind: "thinking", text: "hmm" },
    ]);
  });

  test("text starts preserve a step boundary; end and reasoning markers produce no AgentEvent", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    // Jini 154c79c93 preserves assistant-message boundaries in the event log.
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TEXT_MESSAGE_START, messageId: "m1", role: "assistant" }, state: state }, {})).toEqual([
      { kind: "status", code: "step_start", label: "", data: { messageId: "m1" } },
    ]);
    const boundaryEvents: AgUiEvent[] = [
      { type: EventType.TEXT_MESSAGE_END, messageId: "m1" },
      { type: EventType.REASONING_START, messageId: "r1" },
      { type: EventType.REASONING_MESSAGE_START, messageId: "r1", role: "reasoning" },
      { type: EventType.REASONING_MESSAGE_END, messageId: "r1" },
      { type: EventType.REASONING_END, messageId: "r1" },
    ];
    for (const event of boundaryEvents) {
      expect(translateAgUiEventToAgentEvent({ event: event, state: state }, {})).toEqual([]);
    }
  });

  test("RAW maps to a raw AgentEvent", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.RAW, event: "stdout line" }, state: state }, {})).toEqual([
      { kind: "raw", line: "stdout line" },
    ]);
  });

  test("RAW with a non-string event value is JSON-stringified, and a nullish one becomes an empty string", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.RAW, event: { chunk: 1 } }, state: state }, {})).toEqual([
      { kind: "raw", line: '{"chunk":1}' },
    ]);
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.RAW, event: null }, state: state }, {})).toEqual([{ kind: "raw", line: "" }]);
  });

  test("CUSTOM tovu.usage/tovu.status round-trip the original AgentEvent verbatim", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    const usage: AgentEvent = { kind: "usage", inputTokens: 5 };
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.CUSTOM, name: "tovu.usage", value: usage }, state: state }, {})).toEqual([usage]);
    const status: AgentEvent = { kind: "status", label: "Thinking" };
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.CUSTOM, name: "tovu.status", value: status }, state: state }, {})).toEqual([status]);
  });

  test("CUSTOM tovu.ext.<name> unwraps to an ext AgentEvent with the prefix stripped", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.CUSTOM, name: "tovu.ext.mcp-ui", value: { uri: "x" } }, state: state }, {})).toEqual([
      { kind: "ext", name: "mcp-ui", data: { uri: "x" } },
    ]);
  });

  test("a CUSTOM event with an unrecognized name (neither tovu.usage/status nor tovu.ext.*) passes through as ext, name unprefixed", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.CUSTOM, name: "some.other.event", value: { anything: true } }, state: state }, {})).toEqual([
      { kind: "ext", name: "some.other.event", data: { anything: true } },
    ]);
  });

  test("tool_result without the extra isError field reads as a success — a server that sends none is not an error", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(
      translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_RESULT, messageId: "m1", toolCallId: "call-1", content: "3 posts" }, state: state }, {}),
    ).toStrictEqual([{ kind: "tool_result", toolUseId: "call-1", content: "3 posts", isError: false }]);
  });

  test("tool_result keeps isError when the server sends it as an extra field", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(
      // AG-UI 1.0 event types are closed; the extra field rides on the passthrough wire, so the
      // event is built as a value rather than a fresh literal.
      translateAgUiEventToAgentEvent({ event: extraFieldEvent({ type: EventType.TOOL_CALL_RESULT, messageId: "m1", toolCallId: "call-1", content: "no such post", isError: true }), state: state }, {}),
    ).toStrictEqual([{ kind: "tool_result", toolUseId: "call-1", content: "no such post", isError: true }]);
  });
});

describe("translateAgUiEventToAgentEvent — tool-call argument accumulation", () => {
  test("START then ARGS deltas then END assembles one tool_use event with the parsed input", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(
      translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_START, toolCallId: "call-1", toolCallName: "search" }, state: state }, {}),
    ).toEqual([]);
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_ARGS, toolCallId: "call-1", delta: '{"q":' }, state: state }, {})).toEqual([]);
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_ARGS, toolCallId: "call-1", delta: '"posts"}' }, state: state }, {})).toEqual([]);

    const result = translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_END, toolCallId: "call-1" }, state: state }, {});
    expect(result).toEqual([{ kind: "tool_use", id: "call-1", name: "search", input: { q: "posts" } }]);
  });

  test("a malformed/partial args buffer falls back to the raw string rather than throwing", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_START, toolCallId: "call-1", toolCallName: "search" }, state: state }, {});
    translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_ARGS, toolCallId: "call-1", delta: "{not json" }, state: state }, {});

    const result = translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_END, toolCallId: "call-1" }, state: state }, {});
    expect(result).toEqual([{ kind: "tool_use", id: "call-1", name: "search", input: "{not json" }]);
  });

  test("TOOL_CALL_END for an unknown toolCallId (no matching START) is a silent no-op", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_END, toolCallId: "never-started" }, state: state }, {})).toEqual([]);
  });

  test("TOOL_CALL_ARGS for an unknown toolCallId (no matching START) is a silent no-op, not a throw", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    expect(translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_ARGS, toolCallId: "never-started", delta: "{}" }, state: state }, {})).toEqual(
      [],
    );
  });

  test("an empty args buffer (no ARGS deltas at all) resolves to an empty object input", () => {
    const state = createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {});
    translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_START, toolCallId: "call-1", toolCallName: "list" }, state: state }, {});
    const result = translateAgUiEventToAgentEvent({ event: { type: EventType.TOOL_CALL_END, toolCallId: "call-1" }, state: state }, {});
    expect(result).toEqual([{ kind: "tool_use", id: "call-1", name: "list", input: {} }]);
  });
});

describe("handleAgUiEvent — event dispatch", () => {
  test("a translatable event forwards onEvent and collects it", () => {
    const collected: AgentEvent[] = [];
    const h = handlers();
    const finish = vi.fn();

    agUiRunClient.handleAgUiEvent({ event: { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "hi" }, ctx: { collected, handlers: h, state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish } }, {});

    expect(collected).toEqual([{ kind: "text", text: "hi" }]);
    expect(h.events).toEqual([{ kind: "text", text: "hi" }]);
    expect(finish).not.toHaveBeenCalled();
  });

  test("RUN_ERROR reports via onError and calls finish", () => {
    const h = handlers();
    const finish = vi.fn();

    agUiRunClient.handleAgUiEvent({ event: { type: EventType.RUN_ERROR, message: "provider overloaded" }, ctx: { collected: [], handlers: h, state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish } }, {});

    expect(h.errors.map((e) => e.message)).toEqual(["provider overloaded"]);
    expect(finish).toHaveBeenCalledOnce();
  });

  test("RUN_ERROR with no message falls back to a generic AG-UI failure message", () => {
    const h = handlers();
    agUiRunClient.handleAgUiEvent({ event: { type: EventType.RUN_ERROR, message: "" }, ctx: { collected: [], handlers: h, state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish: vi.fn() } }, {});
    expect(h.errors.map((e) => e.message)).toEqual(["AG-UI run failed"]);
  });

  test("RUN_ERROR with code 'abort' (the real package's own convention for a mid-stream abort) calls finish, not onError", () => {
    const h = handlers();
    const finish = vi.fn();

    agUiRunClient.handleAgUiEvent({ event: { type: EventType.RUN_ERROR, message: "Request aborted", code: "abort" }, ctx: { collected: [], handlers: h, state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish } }, {});

    expect(finish).toHaveBeenCalledTimes(1);
    expect(h.errors).toEqual([]);
  });

  test("RUN_FINISHED calls finish without pushing an AgentEvent", () => {
    const collected: AgentEvent[] = [];
    const h = handlers();
    const finish = vi.fn();

    agUiRunClient.handleAgUiEvent({ event: { type: EventType.RUN_FINISHED, threadId: "t1", runId: "r1" }, ctx: { collected, handlers: h, state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish } }, {});

    expect(collected).toEqual([]);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  test("RUN_STARTED is a silent no-op (no AgentEvent, no finish)", () => {
    const collected: AgentEvent[] = [];
    const finish = vi.fn();
    agUiRunClient.handleAgUiEvent({ event: { type: EventType.RUN_STARTED, threadId: "t1", runId: "r1" }, ctx: { collected, handlers: handlers(), state: createAgUiToAgentTranslationState({ customEventNames: CUSTOM_EVENT_NAMES }, {}), finish } }, {});
    expect(collected).toEqual([]);
    expect(finish).not.toHaveBeenCalled();
  });
});

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startAgUiRun — request shape", () => {
  test("POSTs to AG_UI_RUN_PATH with a real RunAgentInput body: client-minted threadId/runId, id-bearing messages", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {});

    expect(result.runId).toMatch(/^agui:/);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(AG_UI_RUN_PATH);
    const body = JSON.parse(init.body as string) as {
      threadId: string;
      runId: string;
      state: unknown;
      messages: unknown[];
      tools: unknown[];
      context: unknown[];
      forwardedProps: unknown;
    };
    expect(body.runId).toBe(result.runId);
    expect(typeof body.threadId).toBe("string");
    // AG-UI 1.0's HttpAgent omits a null `state` from the wire (state is optional in 1.0).
    expect(body.state).toBeUndefined();
    expect(body.tools).toEqual([]);
    expect(body.context).toEqual([]);
    expect(body.forwardedProps).toEqual({});
    expect(body.messages).toEqual([{ id: "1", role: "user", content: "find my posts" }]);
  });

  test("blank-content history entries are filtered before sending", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const history: ChatMessage[] = [
      { id: "1", role: "user", content: "   " },
      { id: "2", role: "user", content: "real question" },
    ];

    await agUiRunClient.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers: handlers() }, {});

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { messages: unknown[] };
    expect(body.messages).toEqual([{ id: "2", role: "user", content: "real question" }]);
  });

  test("an assistant-role history entry maps to role 'assistant', not just 'user' — full-transcript resend, not last-turn-only", async () => {
    // Coverage-gap-fill (2026-09-05): every other test in this describe block uses HISTORY (a single
    // user turn), so `toAgUiMessage`'s "assistant" branch (assistant-transport-ag-ui.ts) had never
    // run. A real multi-turn conversation always has both roles.
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const history: ChatMessage[] = [
      { id: "1", role: "user", content: "find my posts" },
      { id: "2", role: "assistant", content: "here they are" },
    ];

    await agUiRunClient.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers: handlers() }, {});

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { id: "1", role: "user", content: "find my posts" },
      { id: "2", role: "assistant", content: "here they are" },
    ]);
  });

  test("an explicit agentId rides in forwardedProps.agentId — RunAgentInput has no top-level agentId field", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, agentId: "custom-agent", signal: new AbortController().signal }, handlers: handlers() }, {});

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { agentId?: string; forwardedProps: { agentId?: string } };
    expect(body.forwardedProps).toEqual({ agentId: "custom-agent" });
    expect(body.agentId).toBeUndefined();
  });

  test("the current browser attachment carries both its token and tab id", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await agUiRunClient.startAgUiRun({ input: {
      history: HISTORY, context: { frontendBindToken: "current-token", frontendTabId: "current-tab" },
      signal: new AbortController().signal,
    }, handlers: handlers() }, {});
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).forwardedProps).toEqual({ frontendBindToken: "current-token", frontendTabId: "current-tab" });
  });

  test("a non-ok response reports the HTTP status and safe plain-text reason at the diagnostic sink", async () => {
    fetchMock = vi.fn(async () => new Response("agent daemon rejected the run", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);

    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", REPORTED_CONNECTION_FAILURE);
    expect(failure).toHaveProperty("status", 502);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: expect.objectContaining({ message: "HTTP 502: agent daemon rejected the run" }), operation: "chat.stream" }));
  });

  test("a network-level fetch rejection is rethrown as an Error", async () => {
    fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);

    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", REPORTED_CONNECTION_FAILURE);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: expect.objectContaining({ message: "Failed to fetch" }), operation: "chat.stream" }));
  });

  test("a network-level fetch rejection with a non-Error value is wrapped in a real Error", async () => {
    fetchMock = vi.fn(async () => {
      throw "connection reset";
    });
    vi.stubGlobal("fetch", fetchMock);

    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", REPORTED_CONNECTION_FAILURE);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: "connection reset", operation: "chat.stream" }));
  });

  test("a non-ok response with an empty body reports the status with empty detail", async () => {
    fetchMock = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", REPORTED_CONNECTION_FAILURE);
    expect(failure).toHaveProperty("status", 500);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: expect.objectContaining({ message: "HTTP 500: " }), operation: "chat.stream" }));
  });

  test("a non-ok response whose body stream errors keeps the HTTP status and redacted read cause", async () => {
    const brokenBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("body read failed"));
      },
    });
    fetchMock = vi.fn(async () => new Response(brokenBody, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", REPORTED_CONNECTION_FAILURE);
    expect(failure).toHaveProperty("status", 503);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: expect.objectContaining({ message: "HTTP 503: The site response could not be read. body read failed" }), operation: "chat.stream" }));
  });

  test("mints a timestamp-based fallback id when crypto.randomUUID is unavailable", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", {});

    const result = await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {});

    expect(result.runId).toMatch(/^agui:\d+-[a-z0-9]+$/);
  });

  test("aborting the caller's input signal aborts the underlying fetch request", async () => {
    fetchMock = vi.fn((_url: string, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(new DOMException("Aborted before headers", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const inputController = new AbortController();
    const { rec, recorder } = terminalRecorder();

    const started = agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: inputController.signal }, handlers: recorder }, {});
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestSignal = init.signal as AbortSignal;
    expect(requestSignal.aborted).toBe(false);

    inputController.abort();

    expect(requestSignal.aborted).toBe(true);
    await expect(started).rejects.toHaveProperty("name", "AbortError");
    expect(rec).toEqual({ events: [], errors: [], dones: [] });
  });
});

describe("startAgUiRun — SSE frame streaming end to end", () => {
  test("a single text delta translates and forwards, then RUN_FINISHED settles onDone", async () => {
    const stream = streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.TEXT_MESSAGE_START, messageId: "m1", role: "assistant" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "hi there" }),
      frame({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" }),
    ]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const h = handlers();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    await flushMicrotasks();
    await flushMicrotasks();

    expect(h.events).toEqual([
      { kind: "status", code: "step_start", label: "", data: { messageId: "m1" } },
      { kind: "text", text: "hi there" },
    ]);
    expect(h.done).toEqual(h.events);
  });

  test("RUN_ERROR mid-stream keeps prior text and drops frames after the terminal", async () => {
    const stream = streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "partial reply" }),
      frame({ type: EventType.RUN_ERROR, message: "model overloaded" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "late reply" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" }),
    ]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const h = handlers();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    await flushMicrotasks();
    await flushMicrotasks();

    expect(h.errors.map((e) => e.message)).toEqual(["model overloaded"]);
    expect(h.events).toEqual([{ kind: "text", text: "partial reply" }]);
    expect(h.done).toEqual(h.events);
  });

  test("a transport failure after the run started reports the error AND still hands onDone the events collected before it", async () => {
    const encoder = new TextEncoder();
    const opening = [
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.TEXT_MESSAGE_START, messageId: "m1", role: "assistant" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "partial" }),
    ].join("");
    // A hand-held reader, not a real erroring ReadableStream: `@ag-ui/client`'s teardown calls
    // `reader.cancel()` and rethrows anything but an AbortError, so a real errored stream's
    // rejecting `cancel()` leaks an unhandled rejection from inside the package (a package defect,
    // independent of the behavior asserted here). A resolving `cancel()` keeps this test about ours.
    let reads = 0;
    const reader = {
      read: async () => {
        reads += 1;
        if (reads === 1) return { done: false, value: encoder.encode(opening) };
        throw new Error("connection reset");
      },
      cancel: async () => undefined,
      releaseLock() {},
    };
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/event-stream" }),
      body: { getReader: () => reader },
    } as unknown as Response;
    fetchMock = vi.fn(async () => fakeResponse);
    vi.stubGlobal("fetch", fetchMock);
    const h = handlers();

    const { client, record } = recordingAgUiClient();
    await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(h.errors.map((e) => e.message)).toEqual([REPORTED_CONNECTION_FAILURE]);
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: expect.objectContaining({ message: "connection reset" }), operation: "chat.stream" }));
    expect(h.done).toEqual([
      { kind: "status", code: "step_start", label: "", data: { messageId: "m1" } },
      { kind: "text", text: "partial" },
    ]);
  });

  // AG-UI has no standard field for these, so the server writes them as extra fields. This drives
  // the real `HttpAgent` (its SSE parse and its per-event schema check) to prove they are not
  // stripped on the way to the reducer. If an `@ag-ui/client` upgrade starts dropping unknown
  // fields, this is the test that fails.
  test("extra tool fields survive the official HttpAgent pipeline: bridge correlation, isError, media, outcome", async () => {
    const bridgeCall = { name: "posts.search", input: { q: "posts" }, buffered: true };
    const media = [{ type: "image" as const, mimeType: "image/png", data: "AAAA" }];
    const stream = streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame(extraFieldEvent({ type: EventType.TOOL_CALL_START, toolCallId: "call-1", toolCallName: "search", toolOrigin: "bridge", bridgeCall })),
      frame({ type: EventType.TOOL_CALL_ARGS, toolCallId: "call-1", delta: JSON.stringify({ q: "posts" }) }),
      frame({ type: EventType.TOOL_CALL_END, toolCallId: "call-1" }),
      frame(extraFieldEvent({ type: EventType.TOOL_CALL_RESULT, messageId: "tool_result_msg_1", toolCallId: "call-1", content: "found 3", role: "tool", isError: true, media, outcome: "unknown" })),
      frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r", result: { reason: "stop" } }),
    ]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const h = handlers();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    await flushMicrotasks();
    await flushMicrotasks();

    expect(h.events).toStrictEqual([
      { kind: "tool_use", id: "call-1", name: "search", input: { q: "posts" }, toolOrigin: "bridge", bridgeCall },
      { kind: "tool_result", toolUseId: "call-1", content: "found 3", isError: true, media, outcome: "unknown" },
    ]);
    expect(h.done).toEqual(h.events);
    expect(h.errors).toEqual([]);
  });

  // --- ADR-059 Decision 6: the named, load-bearing interruption-sequence regression ------------

  test("interruption sequence: text -> tool_use -> tool_result -> text again renders as two distinct text segments end to end", async () => {
    const stream = streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.TEXT_MESSAGE_START, messageId: "msg_1", role: "assistant" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "msg_1", delta: "Let me check that." }),
      frame({ type: EventType.TEXT_MESSAGE_END, messageId: "msg_1" }),
      frame({ type: EventType.TOOL_CALL_START, toolCallId: "call-1", toolCallName: "search" }),
      frame({ type: EventType.TOOL_CALL_ARGS, toolCallId: "call-1", delta: JSON.stringify({ q: "posts" }) }),
      frame({ type: EventType.TOOL_CALL_END, toolCallId: "call-1" }),
      frame({ type: EventType.TOOL_CALL_RESULT, messageId: "tool_result_msg_1", toolCallId: "call-1", content: "found 3" }),
      frame({ type: EventType.TEXT_MESSAGE_START, messageId: "msg_2", role: "assistant" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "msg_2", delta: "Found 3 posts." }),
      frame({ type: EventType.TEXT_MESSAGE_END, messageId: "msg_2" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r", result: { reason: "stop" } }),
    ]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const h = handlers();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    await flushMicrotasks();
    await flushMicrotasks();

    // Two SEPARATE text events, not one merged string — proves the client-side reduction renders
    // the interruption as two distinct segments (chat-core's own event log tells them apart by
    // sequence, with step_start preserving each message id).
    expect(h.events).toEqual([
      { kind: "status", code: "step_start", label: "", data: { messageId: "msg_1" } },
      { kind: "text", text: "Let me check that." },
      { kind: "tool_use", id: "call-1", name: "search", input: { q: "posts" } },
      { kind: "tool_result", toolUseId: "call-1", content: "found 3", isError: false },
      { kind: "status", code: "step_start", label: "", data: { messageId: "msg_2" } },
      { kind: "text", text: "Found 3 posts." },
    ]);
    expect(h.done).toEqual(h.events);
    expect(h.errors).toEqual([]);
  });
});

// These pins cover the delivery-only AG-UI segment (an `agui:` id, no durable identity). A durable
// start resolves with its canonical run id instead, and its reopen/Stop are pinned in
// "durable AG-UI binding (Local CLI lifecycle)" below.
describe("reattachAgUiRun / fetchAgUiRunStatus / stopAgUiRun", () => {
  test("reattachAgUiRun reports the run as simply done, with no events — there is nothing to resume", async () => {
    const h = handlers();
    await agUiRunClient.reattachAgUiRun({ handlers: h }, {});
    expect(h.done).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("fetchAgUiRunStatus always resolves null — no server-side run record exists on this path", async () => {
    await expect(agUiRunClient.fetchAgUiRunStatus({}, {})).resolves.toBeNull();
  });

  test("stopAgUiRun on an in-flight run aborts the controller instead of POSTing a cancel endpoint", async () => {
    const encoder = new TextEncoder();
    let delivered = false;
    let rejectRead!: (error: Error) => void;
    const reader = {
      read: () => {
        if (!delivered) {
          delivered = true;
          return Promise.resolve({
            done: false,
            value: encoder.encode(frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" })),
          });
        }
        return new Promise<ReadableStreamReadResult<Uint8Array>>((_resolve, reject) => { rejectRead = reject; });
      },
      // A rejecting cancel() on an errored native stream leaks an unhandled rejection inside
      // @ag-ui/client; keep this test focused on our abort contract, like the failure test above.
      cancel: async () => undefined,
      releaseLock() {},
    };
    fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      init.signal!.addEventListener("abort", () => {
        rejectRead(new DOMException("The operation was aborted", "AbortError"));
      }, { once: true });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: { getReader: () => reader },
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const h = handlers();
    const onDone = vi.fn(h.onDone);
    h.onDone = onDone;
    const { runId } = await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: h }, {});
    const requestSignal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    expect(requestSignal.aborted).toBe(false);
    await vi.waitFor(() => expect(rejectRead).toBeDefined());
    fetchMock.mockClear();
    await agUiRunClient.stopAgUiRun({ runId }, {});

    expect(fetchMock).not.toHaveBeenCalled();
    expect(requestSignal.aborted).toBe(true);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(h.done).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("stopAgUiRun on an unknown id (already settled/never existed) is a silent no-op", async () => {
    await expect(agUiRunClient.stopAgUiRun({ runId: "agui:never-existed" }, {})).resolves.toBeUndefined();
  });
});

describe("createTovuAssistantTransport — AG-UI toggle dispatch", () => {
  test("getAgUiEnabled true routes startRun through the AG-UI path instead of Local CLI", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createTovuAssistantTransport({ getAgUiEnabled: () => true });

    const result = await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    expect(result.runId).toMatch(/^agui:/);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(AG_UI_RUN_PATH);
  });

  // Same rule the BYOK and Local CLI paths already apply (`historyForTranscript`): partial output
  // from a run that failed is visible to the user but is not the agent's answer, so it must not be
  // resent to the model as one — it would ground the next turn in an action that never completed.
  test("an assistant turn whose run did not succeed is not resent as history, even when it has content", async () => {
    const stream = streamFromChunks([frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createTovuAssistantTransport({ getAgUiEnabled: () => true });
    const history: ChatMessage[] = [
      { id: "1", role: "user", content: "update the page" },
      { id: "2", role: "assistant", content: "I updated the page", runStatus: "failed" },
      { id: "3", role: "assistant", content: "Done earlier", runStatus: "succeeded" },
      { id: "4", role: "user", content: "did it work?" },
    ];

    await transport.startRun({ history, signal: new AbortController().signal }, handlers());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { messages: Array<{ id: string }> };
    expect(body.messages.map((message) => message.id)).toEqual(["1", "3", "4"]);
  });

  test("getAgUiEnabled false (or absent) falls through to the Local CLI path unchanged", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "daemon-run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener() {}
        close() {}
      },
    );
    const transport = createTovuAssistantTransport({ getAgUiEnabled: () => false });

    const result = await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    expect(result.runId).toBe("daemon-run-1");
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/runs");
  });

  test("BYOK mode wins over the AG-UI toggle when both are set — the toggle only diverts the Local CLI branch", async () => {
    const stream = streamFromChunks([`event: end\ndata: {}\n\n`]);
    fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createTovuAssistantTransport({
      getAgUiEnabled: () => true,
      getExecutionConfig: () => ({
        mode: "byok",
        byok: { protocol: "anthropic", providerId: "anthropic", apiKey: "sk-test", baseUrl: "", model: "claude-test" },
        localCli: {},
      }) as any,
    });

    const result = await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    expect(result.runId).toMatch(/^byok:/);
  });

  test("reattachRun on an agui: id dispatches to reattachAgUiRun regardless of the toggle — id prefix decides, not getAgUiEnabled", async () => {
    // Coverage-gap-fill (2026-09-05): `assistant-transport.ts`'s own `reattachRun` has an
    // `isAgUiRunId(runId)` branch delegating to `reattachAgUiRun`, distinct from the BYOK/daemon
    // branches already covered by the sibling `*.byok`/`*.daemon` unit-test files. Nothing exercised
    // it through the top-level transport before this.
    const transport = createTovuAssistantTransport({});
    const h = handlers();

    await transport.reattachRun("agui:never-started", h);

    expect(h.done).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("stopRun on an agui: id dispatches to stopAgUiRun regardless of the toggle — same id-prefix dispatch as reattachRun", async () => {
    const transport = createTovuAssistantTransport({});
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(transport.stopRun("agui:never-existed")).resolves.toBeUndefined();
    // No server-side run record exists for an AG-UI id — confirms this went through
    // `stopAgUiRun` (abort-only), not the daemon branch's `POST .../cancel`.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("fetchRunStatus on an agui: id dispatches to fetchAgUiRunStatus regardless of the toggle — same id-prefix dispatch as reattachRun/stopRun", async () => {
    const transport = createTovuAssistantTransport({});
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(transport.fetchRunStatus("agui:never-existed")).resolves.toBeNull();
    // No server-side run record exists for an AG-UI id — confirms this went through
    // `fetchAgUiRunStatus` (always null), not the daemon branch's `GET /api/runs/:id`.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("durable AG-UI binding (Local CLI lifecycle)", () => {
  const LAUNCH = { contextRef: {}, agentId: "claude", messageId: "msg-a1", conversationId: "conv-1" };

  /** A server that accepted the owned run: RUN_STARTED names the canonical run, then the live
   *  segment streams deltas the checkpoint already holds. */
  function acceptedSegment(): Response {
    return new Response(streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-durable-1" }),
      frame({ type: EventType.TEXT_MESSAGE_START, messageId: "seg-m", role: "assistant" }),
      frame({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "seg-m", delta: "Durable answer." }),
      frame({ type: EventType.TEXT_MESSAGE_END, messageId: "seg-m" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "conv-1", runId: "run-durable-1" }),
    ]), { status: 200 });
  }

  function durablePorts() {
    const follows: string[] = [];
    const cancels: Array<{ runId: string; messageId: string; conversationId: string }> = [];
    const ports: AdminAgUiDurablePorts = {
      // The existing checkpoint subscription: one authoritative transcript per follow.
      followRun: ({ runId, handlers: h }) => {
        follows.push(runId);
        h.onEvent({ kind: "text", text: "Durable answer." } as AgentEvent);
        h.onDone([{ kind: "text", text: "Durable answer." } as AgentEvent]);
      },
      cancelRun: async (accepted) => { cancels.push(accepted); },
      cancelPendingRun: async () => {},
    };
    return { ports, follows, cancels };
  }

  async function startDurable(client: ReturnType<typeof createAdminAgUiRunClient>, bindings: Array<{ runId: string }>) {
    const h = handlers();
    const cancel = new AbortController();
    const detach = new AbortController();
    const result = await client.startAgUiRun({ input: { history: HISTORY, signal: detach.signal, cancelSignal: cancel.signal },
      handlers: h, durable: { launch: LAUNCH, bindRun: (bound) => bindings.push(bound) } }, {});
    for (let i = 0; i < 4; i += 1) await flushMicrotasks();
    return { h, result, cancel, detach };
  }

  test("reopening an AG-UI conversation follows its actual run without duplicate deltas", async () => {
    fetchMock = vi.fn(async () => acceptedSegment());
    vi.stubGlobal("fetch", fetchMock);
    const { ports, follows } = durablePorts();
    const client = createAdminAgUiRunClient({ durable: ports }, {});
    const bindings: Array<{ runId: string }> = [];

    const first = await startDurable(client, bindings);
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as { runId: string; forwardedProps: Record<string, unknown> };
    expect(body.forwardedProps).toMatchObject({ agentId: "claude", durableRun: { conversationId: "conv-1", assistantMessageId: "msg-a1" } });
    expect(body.runId).toMatch(/^agui:/);
    expect(first.result.runId).toBe("run-durable-1");

    const reopened = await startDurable(client, bindings);
    expect(reopened.result.runId).toBe("run-durable-1");
    expect(bindings).toEqual([
      { runId: "run-durable-1", binding: { messageId: "msg-a1", conversationId: "conv-1" } },
      { runId: "run-durable-1", binding: { messageId: "msg-a1", conversationId: "conv-1" } },
    ]);
    expect(follows).toEqual(["run-durable-1", "run-durable-1"]);
    for (const { h } of [first, reopened]) {
      const texts = h.events.filter((event) => event.kind === "text");
      expect(texts).toEqual([{ kind: "text", text: "Durable answer." }]);
      expect(h.errors).toEqual([]);
    }
  });

  test("a completed and detached AG-UI run is released before a later Stop", async () => {
    fetchMock = vi.fn(async () => acceptedSegment());
    vi.stubGlobal("fetch", fetchMock);
    const { ports, cancels } = durablePorts();
    const client = createAdminAgUiRunClient({ durable: ports }, {});
    const { cancel, detach } = await startDurable(client, []);
    detach.abort();
    await flushMicrotasks();
    expect(cancels, "a reload/detach is not Stop").toEqual([]);
    cancel.abort();
    await client.stopAgUiRun({ runId: "run-durable-1" }, {});
    await client.stopAgUiRun({ runId: "run-durable-1" }, {});
    expect(cancels).toEqual([]);
  });
});

/** Counts every terminal callback a dock would act on: a failure (`onError`) and a completion
 *  (`onDone`). The dock shows one outcome per run, so each scenario below pins both counters. */
function terminalRecorder() {
  const rec = { events: [] as AgentEvent[], errors: [] as Error[], dones: [] as AgentEvent[][] };
  const recorder = { ...rec, onEvent: (event: AgentEvent) => rec.events.push(event), onError: (error: Error) => rec.errors.push(error),
    onDone: (final: AgentEvent[]) => rec.dones.push(final) } as unknown as RunHandlers;
  return { rec, recorder };
}

const RAW_CANARY = "RAW-DAEMON-CANARY-7731 spawn ENOENT /usr/bin/claude";

describe("admin AG-UI refusals, failures, disconnects and no reply each leave one actionable terminal outcome", () => {
  test("a JSON refusal rejects the start once with plain words and never surfaces raw daemon detail", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "The assistant could not start. Try again.", code: "AGENT_START_FAILED", reportId: "INC-42", detail: RAW_CANARY }),
      { status: 502, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();

    const failure = await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder }, {}).then(() => null, (error: Error) => error);
    await flushMicrotasks();

    expect(failure, "the refusal rejects the start exactly once").toBeInstanceOf(Error);
    expect(failure!.message).not.toContain("RAW-DAEMON-CANARY");
    expect(failure!.message).not.toMatch(/ENOENT|spawn|\/usr\/bin/);
    expect(rec.errors.length + rec.dones.length, "a refused start fires no stream callbacks on top of the rejection").toBe(0);
  });

  test("an empty admin POST stream rejects with the P26 retry sentence", async () => {
    fetchMock = vi.fn(async () => new Response(streamFromChunks([]), {
      status: 200, headers: { "Content-Type": "text/event-stream" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();
    const started = agUiRunClient.startAgUiRun({
      input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder,
    }, {});

    await expect(started).rejects.toHaveProperty("message", "The assistant stopped before replying. Send your message again.");
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rec).toEqual({ events: [], errors: [], dones: [] });
  });

  test("a referenced RUN_ERROR renders the same incident once and completes", async () => {
    const code = "ERR-7E57-0000-0000-0000";
    const message = `The assistant stopped before finishing. Send your message again. Reference ${code}.`;
    fetchMock = vi.fn(async () => new Response(streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.RUN_ERROR, message, code }),
      frame({ type: EventType.RUN_ERROR, message, code }),
    ]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder }, {});
    for (let i = 0; i < 4; i += 1) await flushMicrotasks();

    expect(rec.errors.map((e) => e.message), "one terminal error however many frames repeat it").toEqual([message]);
    expect(rec.dones.length).toBe(1);
  });

  test("a stream that ends with no reply and no terminal is an error, never a successful empty reply", async () => {
    fetchMock = vi.fn(async () => new Response(streamFromChunks([frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" })]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder }, {});
    for (let i = 0; i < 4; i += 1) await flushMicrotasks();

    expect(rec.errors.length, "no reply is surfaced as one error the person can act on").toBe(1);
    expect(rec.errors[0]!.message).not.toMatch(/undefined|\[object/);
  });

  test("a completed admin stream with an empty transcript keeps the dock's no-reply copy", async () => {
    fetchMock = vi.fn(async () => new Response(streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" }),
    ])));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder }, {});
    await flushMicrotasks();

    expect(rec.errors.map(({ message }) => message)).toEqual(["The assistant did not reply. Send your message again."]);
    expect(rec.dones).toEqual([[]]);
  });

  test("a dropped durable stream follows the same run again instead of starting a new one", async () => {
    const encoder = new TextEncoder();
    let reads = 0;
    const reader = { read: async () => { reads += 1; if (reads === 1) return { done: false, value: encoder.encode(frame({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-durable-1" })) }; throw new Error("connection reset"); },
      cancel: async () => undefined, releaseLock() {} };
    fetchMock = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }), body: { getReader: () => reader } }) as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);
    const follows: string[] = [];
    const client = createAdminAgUiRunClient({ durable: { followRun: ({ runId }) => { follows.push(runId); }, cancelRun: async () => undefined, cancelPendingRun: async () => {} } }, {});
    const { rec, recorder } = terminalRecorder();
    const bound: Array<{ runId: string }> = [];

    const started = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal, cancelSignal: new AbortController().signal }, handlers: recorder,
      durable: { launch: { contextRef: {}, agentId: "claude", messageId: "msg-a1", conversationId: "conv-1" }, bindRun: (b) => bound.push(b) } }, {});
    for (let i = 0; i < 4; i += 1) await flushMicrotasks();

    expect(started.runId).toBe("run-durable-1");
    expect(fetchMock, "the drop never starts a second run").toHaveBeenCalledTimes(1);
    expect(follows, "the recoverable drop goes back to the same run through the durable follow").toEqual(["run-durable-1"]);
    expect(rec.errors, "an accepted run's lost segment is not a failure").toEqual([]);
    expect(rec.dones, "the follower, not the lost segment, owns the single completion").toEqual([]);
  });
});

describe("the AG-UI cost footer survives reconnect exactly once", () => {
  const USAGE = { kind: "usage", inputTokens: 120, outputTokens: 45, costUsd: 0.0123 } as const;
  const usageFrame = frame({ type: EventType.CUSTOM, name: "tovu.usage", value: USAGE } as AgUiEvent);

  test("tovu.usage on a delivery-only turn projects into the final events once", async () => {
    fetchMock = vi.fn(async () => new Response(streamFromChunks([
      frame({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }), usageFrame, frame({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" })]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rec, recorder } = terminalRecorder();

    await agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: recorder }, {});
    for (let i = 0; i < 4; i += 1) await flushMicrotasks();

    expect(rec.dones).toHaveLength(1);
    expect(turnUsage({ events: rec.dones[0]! })).toMatchObject({ inputTokens: 120, outputTokens: 45, costUsd: 0.0123 });
  });

  test("a reconnect that repeats the last usage delivery leaves one footer with the same totals", async () => {
    const segment = () => new Response(streamFromChunks([frame({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-durable-1" }), usageFrame, usageFrame,
      frame({ type: EventType.RUN_FINISHED, threadId: "conv-1", runId: "run-durable-1" })]), { status: 200 });
    fetchMock = vi.fn(async () => segment());
    vi.stubGlobal("fetch", fetchMock);
    // The existing checkpoint subscription delivers the authoritative final transcript; a reconnect
    // delivers it again, with the usage it already holds (the "duplicated last delivery").
    const client = createAdminAgUiRunClient({ durable: { cancelRun: async () => undefined, cancelPendingRun: async () => {},
      followRun: ({ handlers: h }) => { h.onDone([{ kind: "text", text: "Done." } as AgentEvent, USAGE as AgentEvent]); } } }, {});
    const finals: AgentEvent[][] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { rec, recorder } = terminalRecorder();
      await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal, cancelSignal: new AbortController().signal }, handlers: recorder,
        durable: { launch: { contextRef: {}, agentId: "claude", messageId: "msg-a1", conversationId: "conv-1" }, bindRun: () => undefined } }, {});
      for (let i = 0; i < 4; i += 1) await flushMicrotasks();
      expect(rec.events.filter((e) => e.kind === "usage"), "live segment usage never lands beside the checkpoint's").toEqual([]);
      finals.push(...rec.dones);
    }

    expect(finals).toHaveLength(2);
    for (const final of finals) {
      expect(final.filter((e) => e.kind === "usage")).toHaveLength(1);
      expect(turnUsage({ events: final })).toMatchObject({ inputTokens: 120, outputTokens: 45, costUsd: 0.0123 });
    }
  });
});

describe("an AG-UI attachment reaches the selected agent (client wire)", () => {
  test("the durable start forwards the prepared attachment refs and never browser-owned authority", async () => {
    fetchMock = vi.fn(async () => new Response(streamFromChunks([frame({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-durable-1" }),
      frame({ type: EventType.RUN_FINISHED, threadId: "conv-1", runId: "run-durable-1" })]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createAdminAgUiRunClient({ durable: { followRun: () => undefined, cancelRun: async () => undefined, cancelPendingRun: async () => {} } }, {});
    const { recorder } = terminalRecorder();

    await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal, cancelSignal: new AbortController().signal }, handlers: recorder,
      durable: { launch: { contextRef: { attachmentIds: ["att-1"], pluginRefIds: ["ui-ux-design"], model: "opus", prompt: "x", recoveryMode: "native", principalId: "other" },
        agentId: "claude", messageId: "msg-a1", conversationId: "conv-1" }, bindRun: () => undefined } }, {});

    const sent = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as { forwardedProps: { durableRun: { launch: Record<string, unknown> } } };
    expect(sent.forwardedProps.durableRun.launch).toEqual({ attachmentIds: ["att-1"], pluginRefIds: ["ui-ux-design"], model: "opus" });
  });
});


test("AG-UI rejection records bounded reason, status and the upstream incident reference", async () => {
  const errorId = "ERR-ABCD-EF01-2345-6789";
  const hidden = "fixture-only-value";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    error: { code: "UPSTREAM_UNAVAILABLE", message: `The agent is unavailable. password=${hidden}`, details: { errorId } },
    diagnostic: "response body must not be copied",
  }, { status: 503 })));
  try {
    const { client, record } = recordingAgUiClient();
    const failure = await client.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}).catch((error: unknown) => error);
    expect(failure).toHaveProperty("status", 503);
    const recorded = record.mock.calls as unknown as Array<[{ error: Error }]>;
    const detail = recorded[0]?.[0].error;
    expect(detail?.message).toMatch(/HTTP 503: UPSTREAM_UNAVAILABLE: The agent is unavailable/);
    expect(detail?.message).toContain(errorId);
    expect(detail?.message).not.toContain(hidden);
    expect(detail?.message).not.toContain("response body must not be copied");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the normal AG-UI transport displays the server's recorded incident ID", async () => {
  const errorId = "ERR-ABCD-EF01-2345-6789";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    error: { code: "UPSTREAM_UNAVAILABLE", message: "The agent could not start.", details: { errorId } },
  }, { status: 503 })));
  try {
    await expect(agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}))
      .rejects.toMatchObject({ status: 503, message: `The assistant connection stopped. Send the message again. (error ${errorId})` });
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the normal AG-UI transport quotes the ID of a start the server recorded as reportId", async () => {
  const reportId = "ERR-1234-ABCD-5678-EF01";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    error: { code: "DAEMON_START_FAILED", message: `The assistant could not start that request. Reference ${reportId}.`, details: { reportId } },
  }, { status: 502 })));
  try {
    await expect(agUiRunClient.startAgUiRun({ input: { history: HISTORY, signal: new AbortController().signal }, handlers: handlers() }, {}))
      .rejects.toMatchObject({ status: 502, message: `The assistant connection stopped. Send the message again. (error ${reportId})` });
  } finally {
    vi.unstubAllGlobals();
  }
});
