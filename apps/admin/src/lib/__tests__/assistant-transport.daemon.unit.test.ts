import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ChatMessage } from "@jini-ai/chat/core";
import type { RunHandlers } from "@jini-ai/chat/react";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";

import { createLocalCliTransport, FakeEventSource, resetFakeEventSource } from "./assistant-transport.test-helpers";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file The local-CLI run path (`@jini-ai/http`'s `/api/runs*` surface) — `startRun`'s default
 * branch (no BYOK `getExecutionConfig`, or BYOK selected with no key), `subscribeToRun`'s
 * `EventSource` frame handling, and the daemon branches of `reattachRun`/`fetchRunStatus`/`stopRun`.
 *
 * Per the coverage audit's risk ranking, `readSseFrames` and the SSE-consumer arrow are BYOK-path
 * only (`assistant-transport.byok.unit.test.ts` covers those); this file is the daemon path's
 * `EventSource`-based equivalent — `subscribeToRun`.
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
    onDone: vi.fn((finalEvents: AgentEvent[]) => {
      done = finalEvents;
    }),
  } as unknown as RunHandlers & { events: AgentEvent[]; errors: Error[]; done: AgentEvent[] | null };
}

const HISTORY: ChatMessage[] = [{ id: "1", role: "user", content: "list my posts" }];

const MULTI_TURN_HISTORY: ChatMessage[] = [
  { id: "1", role: "user", content: "search my posts for slow mornings" },
  { id: "2", role: "assistant", content: "One post matched: Slow Mornings." },
  { id: "3", role: "user", content: "open it in the editor" },
];

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetFakeEventSource();
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * `buildLocalCliContextRef` — the local-CLI `contextRef` assembly pulled out of `startRun`
 * (2026-08-06, complexity pass, second pass): three independent optional fields, each included only
 * when present. `startRun — guard and request shape` below still asserts the end-to-end POST body
 * these produce; Jini's transport suite pins each field's own inclusion rule directly.
 */
// Cold starts need the complete history even when the resume prompt is only the newest turn.
// `reasoning` rides the same "opaque string, omit when absent" convention as `model` above. The
// end-to-end `startRun` suite below ("carries the reasoning effort through context when present")
// covers this through a full fetch body; Jini also pins individual field inclusion directly.
// Same filtering posture as `attachmentIds`'s own decode side (`run-start-context.ts`'s
// `parseRunStartContextRef`) — a non-string or empty-string entry is dropped, not forwarded.
// 2026-09-16: the screen the message was sent from, so "this page" means something to the agent.
// Forwarded as an object (the daemon's `run-page-context.ts` validates and caps its fields); any
// non-object is dropped rather than sent.
// Guards against an extraction that handles each field correctly in isolation but drops or
// overwrites a sibling when several are present at once (e.g. an aggregator that returns early,
// or per-field helpers that don't compose via a plain merge).

describe("startRun — guard and request shape", () => {
  test("rejects a history with no user turn before making any request", async () => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(
      transport.startRun(
        { history: [{ id: "1", role: "assistant", content: "hi" }], signal: new AbortController().signal },
        handlers(),
      ),
    ).rejects.toThrow("no user message to send");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("posts contextRef/agentId to /api/runs and opens an EventSource on the returned run id", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    const result = await transport.startRun({ history: HISTORY, agentId: "agent-a", signal: new AbortController().signal }, handlers());

    expect(result).toEqual({ runId: "run-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/runs");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as { agentId: string; contextRef: string };
    expect(body.agentId).toBe("agent-a");
    expect(JSON.parse(body.contextRef).prompt).toMatch(/list my posts/);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.url).toBe("/api/runs/run-1/events");
  });

  test("carries frontendBindToken through context when present as a non-empty string", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: HISTORY, context: { frontendBindToken: "tab-42" }, signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect(JSON.parse(body.contextRef).frontendBindToken).toBe("tab-42");
  });

  test("omits frontendBindToken entirely when absent — not sent as an empty or undefined key", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect("frontendBindToken" in JSON.parse(body.contextRef)).toBe(false);
  });

  test("a non-string frontendBindToken (identity field shape mismatch) is not forwarded", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: HISTORY, context: { frontendBindToken: 42 }, signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect("frontendBindToken" in JSON.parse(body.contextRef)).toBe(false);
  });

  test("carries the model through context when present as a non-empty string", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: HISTORY, context: { model: "claude-sonnet-5" }, signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect(JSON.parse(body.contextRef).model).toBe("claude-sonnet-5");
  });

  test("omits model entirely when absent — not sent as an empty or undefined key", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect("model" in JSON.parse(body.contextRef)).toBe(false);
  });

  test("a non-string model (shape mismatch) is not forwarded", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: HISTORY, context: { model: 42 }, signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect("model" in JSON.parse(body.contextRef)).toBe(false);
  });

  // `reasoning` rides the same envelope on the same terms as `model` above; if it stops being
  // encoded the Execution tab's effort pick becomes a stored value that never reaches argv, with
  // nothing to say so.
  test("carries the reasoning effort through context when present as a non-empty string", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: HISTORY, context: { model: "claude-opus-5", reasoning: "max" }, signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const decoded = JSON.parse(JSON.parse((init.body as string) as string).contextRef) as Record<string, unknown>;
    expect(decoded.reasoning).toBe("max");
    expect(decoded.model).toBe("claude-opus-5");
  });

  test("omits reasoning entirely when absent, empty, or a shape mismatch", async () => {
    for (const context of [undefined, { reasoning: "" }, { reasoning: 3 }]) {
      fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      const transport = createLocalCliTransport();

      await transport.startRun(
        { history: HISTORY, ...(context ? { context } : {}), signal: new AbortController().signal },
        handlers(),
      );

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect("reasoning" in JSON.parse(JSON.parse(init.body as string).contextRef)).toBe(false);
    }
  });

  test("attachment capability ids are forwarded as attachmentIds, not the attachment objects themselves", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      {
        history: HISTORY,
        attachments: [{ path: "attachment:abc", name: "screenshot.png", kind: "image" }],
        signal: new AbortController().signal,
      },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect(JSON.parse(body.contextRef).attachmentIds).toEqual(["attachment:abc"]);
  });

  test("an empty attachments array omits attachmentIds — the common case carries no dead key", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun({ history: HISTORY, attachments: [], signal: new AbortController().signal }, handlers());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((init.body as string)) as { contextRef: string };
    expect("attachmentIds" in JSON.parse(body.contextRef)).toBe(false);
  });

  test("a getExecutionConfig that is present but not in byok mode still takes the local-CLI path", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport({
      getExecutionConfig: () => ({ mode: "local-cli" }) as unknown as ExecutionConfig,
    });

    const result = await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    expect(result).toEqual({ runId: "run-1" });
    expect(fetchMock).toHaveBeenCalledWith("/api/runs", expect.anything());
  });

  /**
   * 2026-08-05: this used to fall through to the local-CLI path — that was the regression this
   * test now pins the FIX for, not the contract. Once the admin's own BYOK credential moved
   * server-side and write-only (`execution-settings.ts`'s `loadExecutionConfig`), `byok.apiKey` is
   * empty on every fresh load even when a credential IS stored, so gating dispatch on it made BYOK
   * mode permanently unable to reach the server for exactly the case the store exists to support.
   * `assistant-byok.ts`'s route already resolves a blank/omitted key by falling back to this
   * admin's own stored row — dispatch has to trust that instead of second-guessing it locally.
   */
  test("byok mode with a blank (whitespace-only) apiKey still dispatches to the BYOK route — the server resolves the stored credential", async () => {
    fetchMock = vi.fn(
      async () =>
        new Response("data: {}\n\n", {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport({
      getExecutionConfig: () =>
        ({
          mode: "byok",
          byok: { apiKey: "   ", protocol: "anthropic", providerId: null, baseUrl: "", model: "" },
        }) as unknown as ExecutionConfig,
    });

    await transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers());

    expect(fetchMock).toHaveBeenCalledWith("/api/admin/v1/assistant/byok-turn", expect.anything());
    expect(fetchMock).not.toHaveBeenCalledWith("/api/runs", expect.anything());
  });

  test("a non-ok response surfaces status and truncated body detail in the thrown error", async () => {
    fetchMock = vi.fn(async () => new Response("boom: something went wrong on the server here", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers())).rejects.toThrow(
      /agent run failed to start \(500\): boom/,
    );
  });

  test("a non-ok response whose body can't be read (.text() rejects) still throws, with no detail suffix", async () => {
    // `.text().catch(() => "")` exists for exactly this: a response whose body stream errors out
    // (e.g. a dropped connection) must not turn "the server rejected the request" into "the client
    // crashed reading the rejection".
    const fakeResponse = { ok: false, status: 503, text: async () => { throw new Error("body stream errored"); } } as unknown as Response;
    fetchMock = vi.fn(async () => fakeResponse);
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.startRun({ history: HISTORY, signal: new AbortController().signal }, handlers())).rejects.toThrow(
      "agent run failed to start (503)",
    );
  });
});

/**
 * @file The transcript-duplication regression: `@jini-ai/agent-runtime`'s `resumesSessionViaCli`/
 * `resumesSessionViaAcpLoad` doc (`types.ts`) says a caller "should skip resending the rendered
 * transcript on follow-up turns and send just the latest user message" for a def whose own CLI/ACP
 * session already carries multi-turn memory across spawns. `startRun`'s Local CLI branch used to call
 * `runPrompt` (the full `buildTranscript` output) unconditionally, regardless of `input.agentId` —
 * duplicating history for a def the daemon already resumes via `--resume`/`session/load`
 * (`agent-session-resume.ts`), on top of whatever the CLI itself remembers. `getResumeCapableAgentIds`
 * is the gate: an agentId in that set gets just the latest message; anything else (including every
 * agentId when the option is entirely unwired) keeps the pre-existing full-transcript behavior.
 */
describe("startRun — resume-capable agents skip resending the transcript", () => {
  test("a resume-capable agentId sends only the latest user message, not the full rendered transcript", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport({ getResumeCapableAgentIds: () => new Set(["claude"]) });

    await transport.startRun(
      { history: MULTI_TURN_HISTORY, agentId: "claude", signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { contextRef: string };
    const prompt = JSON.parse(body.contextRef).prompt as string;
    expect(prompt, "expected exactly the newest user message, nothing more").toBe("open it in the editor");
    expect(prompt, "must not carry the transcript's role-delimiter headers").not.toMatch(/## user/);
    expect(prompt, "must not carry a prior turn's content — the CLI already remembers it").not.toMatch(/slow mornings/i);
  });

  test("a non-resume-capable agentId still gets the full rendered transcript", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport({ getResumeCapableAgentIds: () => new Set(["claude"]) });

    await transport.startRun(
      { history: MULTI_TURN_HISTORY, agentId: "qwen", signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { contextRef: string };
    const prompt = JSON.parse(body.contextRef).prompt as string;
    expect(prompt, "a stateless def has no memory of its own — it still needs the prior turn").toMatch(/slow mornings/i);
    expect(prompt, "the current turn must still be present").toMatch(/open it in the editor/);
  });

  test("an unwired caller (no getResumeCapableAgentIds option) keeps today's full-transcript behavior for every agentId", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.startRun(
      { history: MULTI_TURN_HISTORY, agentId: "claude", signal: new AbortController().signal },
      handlers(),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { contextRef: string };
    const prompt = JSON.parse(body.contextRef).prompt as string;
    expect(prompt, "fails open to the full transcript when the capability set is not wired up").toMatch(/slow mornings/i);
    expect(prompt).toMatch(/## user\nsearch my posts for slow mornings\s+## assistant\nOne post matched: Slow Mornings\.\s+## user\nopen it in the editor/);
  });

  test("a resume-capable agentId with no agentId at all on the request still gets the full transcript — nothing to look up", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { id: "run-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport({ getResumeCapableAgentIds: () => new Set(["claude"]) });

    await transport.startRun({ history: MULTI_TURN_HISTORY, signal: new AbortController().signal }, handlers());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { contextRef: string };
    const prompt = JSON.parse(body.contextRef).prompt as string;
    expect(prompt, "no agentId means no capability to check — must not guess").toMatch(/slow mornings/i);
    expect(prompt).toMatch(/## user\nsearch my posts for slow mornings\s+## assistant\nOne post matched: Slow Mornings\.\s+## user\nopen it in the editor/);
  });
});

// Attempt frame completion, dropped connections and diagnosis persistence are covered through
// injected ports in durable-run-subscription, closed-stream and run-death regression suites.

describe("reattachRun — daemon path", () => {
  test("re-subscribes to the same EventSource URL for a daemon run id", async () => {
    const transport = createLocalCliTransport();
    const h = handlers();

    await transport.reattachRun("run-9", h);

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.url).toBe("/api/runs/run-9/events");
  });

  /**
   * `useRunStream.reattach()` (Jini `@jini-ai/chat-react`) creates an `AbortController`, stores it,
   * and aborts it on unmount/reset/supersession, then hands it to `transport.reattachRun` as
   * `options.signal` — exactly the seam `ChatTransport.reattachRun`'s third parameter exists for
   * (`packages/chat/src/core/transport.ts`'s `ReattachRunOptions`, added 2026-07-29 specifically to
   * close this resource leak). If this transport drops that third argument, the hook's own abort
   * does nothing here: the EventSource this call opens has no way to ever be told to close, and
   * outlives the component that reattached it — the same "recurring/long-lived thing with no
   * cancellation wired through" shape as today's settings-events/AssistantDock-poll fixes.
   */
  test("honors options.signal — aborting it closes the reattached EventSource", async () => {
    const transport = createLocalCliTransport();
    const h = handlers();
    const controller = new AbortController();

    await transport.reattachRun("run-9", h, { signal: controller.signal });
    const source = FakeEventSource.instances[0]!;
    expect(source.closed).toBe(false);

    controller.abort();

    expect(source.closed).toBe(true);
  });
});

describe("fetchRunStatus — daemon path", () => {
  test("calls browser fetch without a ports object as its receiver", async () => {
    vi.stubGlobal("fetch", async function (this: unknown) {
      if (this !== undefined && this !== globalThis && this !== window) throw new TypeError("Illegal invocation");
      return Response.json({ run: { state: "running" } });
    });
    await expect(createLocalCliTransport().fetchRunStatus("run-1")).resolves.toBe("running");
  });

  test.each([
    ["pending", "queued"],
    ["running", "running"],
    ["succeeded", "succeeded"],
    ["failed", "failed"],
    ["cancelled", "canceled"],
  ] as const)("maps daemon state %s to chat-core status %s (toChatCoreRunStatus)", async (daemonState, chatCoreStatus) => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { state: daemonState } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.fetchRunStatus("run-1")).resolves.toBe(chatCoreStatus);
  });

  test("an unmapped state (no daemon->chat-core spelling) resolves to null, not the raw string", async () => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: { state: "some-unknown-state" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.fetchRunStatus("run-1")).resolves.toBeNull();
  });

  test("a non-ok response resolves to null rather than throwing", async () => {
    fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.fetchRunStatus("run-1")).resolves.toBeNull();
  });
});

describe("stopRun — daemon path", () => {
  test("posts to the run's cancel endpoint with the runId in the body", async () => {
    fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await transport.stopRun("run-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/runs/run-1/cancel",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ runId: "run-1" }) }),
    );
  });

  // `fetch` resolves on any HTTP status, so a refused cancel used to resolve `stopRun` exactly like
  // a successful one while the run kept going. `@jini-ai/chat`'s `useRunStream` observes and logs a
  // `stopRun` rejection, so rejecting is safe and is the only way the failure is visible at all.
  test("rejects with the status and server detail when the cancel endpoint refuses", async () => {
    fetchMock = vi.fn(async () => new Response("run not cancellable", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.stopRun("run-1")).rejects.toThrow("cancelling agent run failed (500): run not cancellable");
  });

  test("rejects with the bare status when the refusal carries no body", async () => {
    fetchMock = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createLocalCliTransport();

    await expect(transport.stopRun("run-1")).rejects.toThrow(/^cancelling agent run failed \(403\)$/);
  });
});
