import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createFrontendSessionBridge } from "@jini-ai/chat/browser/frontend-session-bridge";
import { activateAssistantDaemon, prepareAssistantPageBinding } from "../assistant-daemon-activation";
import { openTabEventSource } from "@jini-ai/admin/shell/lib/tab-event-source";
import { createStreamActivity } from "@jini-ai/admin/shell/lib/stream-activity";
import { fakeBrowserOrigin, StreamFake } from "./browser-stream.fakes";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("first send awaits daemon activation and bridge readiness, then reads the current bind token", async () => {
  const attached = deferred<{ sessionId: string; bindToken: string }>();
  let token: string | undefined;
  let activated = 0;
  const binding = prepareAssistantPageBinding({ bridge: { rebind: () => attached.promise, bindToken: () => token } }, {
    activate: async () => { activated++; },
  });
  let done = false; void binding.then(() => { done = true; });
  await Promise.resolve(); assert.equal(activated, 1); assert.equal(done, false);
  token = "bind-current";
  attached.resolve({ sessionId: "tab", bindToken: "bind-old" });
  assert.equal(await binding, "bind-current", "read bindToken() after ready, never the frozen run input or resolved token");
});

test("dock pre-warm uses the session-authenticated activation endpoint", async () => {
  let seen: { url: unknown; init?: RequestInit } | undefined;
  await activateAssistantDaemon({}, { request: (async (url, init) => {
    seen = { url, init }; return new Response(null, { status: 204 });
  }) as typeof fetch });
  assert.equal(seen?.url, "/api/frontend-sessions/activate");
  assert.equal(seen?.init?.method, "POST");
  assert.equal(seen?.init?.credentials, "same-origin");
});

test('activation failures retain pasteable server diagnostics for the chat notice', async () => {
  await assert.rejects(activateAssistantDaemon({}, { request: async () => Response.json({
    error: 'The assistant could not attach this page. Retry your message.', code: 'PAGE_SERVICE_NOT_READY',
    detail: 'scope registration timed out',
  }, { status: 503 }) }), error => error instanceof Error
    && error.message.includes('Retry your message.') && error.message.includes('PAGE_SERVICE_NOT_READY')
    && error.message.includes('scope registration timed out'));
});

test('network failure and failed attachment name the failed step and give a recovery action', async () => {
  await assert.rejects(activateAssistantDaemon({}, { request: async () => { throw new TypeError('Failed to fetch'); } }),
    /could not reach.*Retry.*Details:/s);
  await assert.rejects(prepareAssistantPageBinding({ bridge: {
    rebind: async () => { throw new DOMException('deadline', 'TimeoutError'); }, bindToken: () => undefined,
  } }, { activate: async () => {} }), /could not attach.*Reload/s);
});

test("wake rebinds a previously parked bridge", async () => {
  const tab = fakeBrowserOrigin().tab(); const sources: StreamFake[] = [];
  const bridge = createFrontendSessionBridge({ baseUrl: "", fetch: vi.fn() as typeof fetch,
    openStream: ({ url }) => openTabEventSource({ url }, { ports: tab.ports, activity: createStreamActivity({}),
      open: value => { const source = new StreamFake(value); sources.push(source); return source; },
    }),
  });
  try {
    sources[0]!.emit("message", '{"type":"attached","sessionId":"old","bindToken":"old"}');
    await bridge.ready;
    sources[0]!.emit("parked", "{}");
    assert.equal(sources[0]!.closed, true);
    tab.hide(); tab.advance(60_000); tab.show();
    assert.equal(sources.length, 1, "visibility must not wake a parked daemon");
    const awake = deferred<void>();
    const waiting = prepareAssistantPageBinding({ bridge }, { activate: () => awake.promise });
    await Promise.resolve();
    assert.equal(sources.length, 1, "reopen only after authenticated activation succeeds");
    awake.resolve();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(sources.length, 2);
    sources[1]!.emit("message", '{"type":"attached","sessionId":"new","bindToken":"fresh"}');
    assert.equal(await waiting, "fresh");
  } finally { bridge.close(); }
});

test("send waits for the current bind and honors cancellation", async () => {
  const sources: StreamFake[] = [];
  const bridge = createFrontendSessionBridge({ baseUrl: "", fetch: vi.fn() as typeof fetch,
    openStream: ({ url }) => { const source = new StreamFake(url); sources.push(source); return source; },
  });
  try {
    sources[0]!.emit("message", '{"type":"attached","sessionId":"old","bindToken":"old"}');
    await bridge.ready; sources[0]!.emit("error");
    const stop = new AbortController();
    const reason = new DOMException("stopped", "AbortError");
    const waiting = prepareAssistantPageBinding({ bridge, signal: stop.signal }, { activate: async () => {} });
    let settled = false; void waiting.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(settled, false, "first readiness cannot satisfy the new attachment wait");
    const rejected = assert.rejects(waiting, error => error === reason);
    stop.abort(reason); await rejected;
    sources[1]!.emit("message", '{"type":"attached","sessionId":"new","bindToken":"fresh"}');
    assert.equal(await prepareAssistantPageBinding({ bridge }, { activate: async () => {} }), "fresh");
  } finally { bridge.close(); }
});

test("a required attachment without a live token fails instead of accepting undefined", async () => {
  await assert.rejects(prepareAssistantPageBinding({ bridge: {
    rebind: async () => ({ sessionId: "old", bindToken: "stale" }), bindToken: () => undefined,
  } }, { activate: async () => {} }), /not attached/);
});

test("attachment gets at most five seconds after activation and cancellation before wake does not reopen", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const rebind = vi.fn(async () => ({ sessionId: "s", bindToken: "fresh" }));
  const wake = deferred<void>();
  try {
    const waiting = prepareAssistantPageBinding({ bridge: { rebind, bindToken: () => "fresh" } }, { activate: () => wake.promise });
    assert.equal(timeout.mock.calls.length, 0);
    wake.resolve(); assert.equal(await waiting, "fresh");
    assert.deepEqual(timeout.mock.calls, [[5_000]]);
    assert.ok(rebind.mock.calls.length === 1);
    const stop = new AbortController(); stop.abort(new Error("stopped"));
    await assert.rejects(prepareAssistantPageBinding({ bridge: { rebind, bindToken: () => "fresh" }, signal: stop.signal }, {
      activate: async () => {},
    }), /stopped/);
    assert.equal(rebind.mock.calls.length, 1);
  } finally { timeout.mockRestore(); }
});

test("malformed refusal JSON preserves HTTP guidance without showing its body", async () => {
  await assert.rejects(activateAssistantDaemon({}, { request: async () => new Response("<html>BODY_CANARY</html>", { status: 502 }) }), error =>
    error instanceof Error && error.message.includes("HTTP 502") && error.message.includes("Restart") && !error.message.includes("BODY_CANARY"));
});

test("a refusal body read failure keeps its private cause and HTTP recovery", async () => {
  const cause = new TypeError("password=BODY_READ_CANARY");
  const response = new Response(null, { status: 503 });
  response.json = async () => { throw cause; };
  await assert.rejects(activateAssistantDaemon({}, { request: async () => response }), error =>
    error instanceof Error && error.cause === cause && error.message.includes("HTTP 503") && error.message.includes("Reload") && !error.message.includes("BODY_READ_CANARY"));
});

test("network and page rebind wrappers preserve causes", async () => {
  const cause = new TypeError("network canary");
  await assert.rejects(activateAssistantDaemon({}, { request: async () => { throw cause; } }), error => error instanceof Error && error.cause === cause);
  await assert.rejects(prepareAssistantPageBinding({ bridge: {
    rebind: async () => { throw cause; }, bindToken: () => undefined,
  } }, { activate: async () => {} }), error => error instanceof Error && error.cause === cause);
});

test("caller abort takes precedence over network and rebind wrapping", async () => {
  const stop = new AbortController();
  const reason = new DOMException("caller stopped", "AbortError");
  await assert.rejects(activateAssistantDaemon({ signal: stop.signal }, { request: async () => {
    stop.abort(reason); throw new Error("network failure");
  } }), error => error === reason);
  const attachmentStop = new AbortController();
  await assert.rejects(prepareAssistantPageBinding({ signal: attachmentStop.signal, bridge: {
    rebind: async () => { attachmentStop.abort(reason); throw new Error("attachment failure"); }, bindToken: () => undefined,
  } }, { activate: async () => {} }), error => error === reason);
});

test("a service still starting is asked again instead of failing the first message", async () => {
  const replies = [
    async () => Response.json({ error: "The assistant is unavailable.", code: "AGENT_DAEMON_UNAVAILABLE" }, { status: 503 }),
    async () => { throw new DOMException("deadline", "TimeoutError"); },
    async () => new Response(null, { status: 204 }),
  ];
  let calls = 0;
  const delays: number[] = [];
  await activateAssistantDaemon({}, {
    request: (async () => replies[calls++]!()) as typeof fetch,
    wait: async ({ delayMs }) => { delays.push(delayMs); },
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1_000, 1_000]);
});

test("the retry is bounded, skips other refusals and honors a stop during the pause", async () => {
  let calls = 0;
  const refuse = (code: string) => (async () => { calls++; return Response.json({ error: "No.", code }, { status: 503 }); }) as typeof fetch;
  await assert.rejects(activateAssistantDaemon({}, { request: refuse("AGENT_DAEMON_UNAVAILABLE"), wait: async () => {} }), /AGENT_DAEMON_UNAVAILABLE/);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(activateAssistantDaemon({}, { request: refuse("AGENT_DAEMON_KNOWN_FAILED"), wait: async () => {} }), /AGENT_DAEMON_KNOWN_FAILED/);
  assert.equal(calls, 1);
  calls = 0;
  const stop = new AbortController();
  const reason = new DOMException("stopped", "AbortError");
  const waiting = activateAssistantDaemon({ signal: stop.signal }, { request: refuse("AGENT_DAEMON_UNAVAILABLE") });
  const rejected = assert.rejects(waiting, (error) => error === reason);
  await vi.waitFor(() => assert.equal(calls, 1));
  stop.abort(reason);
  await rejected;
  assert.equal(calls, 1);
});
