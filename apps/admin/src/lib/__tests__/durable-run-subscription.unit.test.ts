import { browserDurableSubscriptionPorts as createBrowserPorts } from "@jini-ai/chat/transports/http";
import { expect, test, vi } from "vitest";
import { browserDurableSubscriptionPorts, followDurableRun } from "../durable-run-subscription";
import { browserQueuedStartPorts, startQueuedDaemonRun } from "@jini-ai/admin/shell/lib/queued-daemon-start";
import { withAcceptanceCancellation } from "@jini-ai/admin/shell/lib/acceptance-cancellation";
import { orFallback } from "@jini-ai/core/errors/idioms";

/** The host bindings the shell takes by injection (rv-g FIX 3): the real guarded read, and a quiet logger. */
const readRefusal = ({ response }: { response: Response }) => orFallback({ work: () => response.clone().json(), fallback: null, step: "Read queued run refusal" });
const logger = { error: vi.fn() };
import { subscriptionEnded, type TrackedRunHandlers } from "@jini-ai/admin/shell/lib/stream-activity";

test("a refused concurrent turn waits client-side with the same accepted message identity", async () => {
  const body = { assistantMessageId: "answer", prompt: "Back up" };
  const calls: unknown[] = [];
  let tries = 0;
  const response = await startQueuedDaemonRun({ body, ports: {
    post: async (required) => { calls.push(required); return ++tries === 1 ? new Response(JSON.stringify({ code: "CHAT_RUN_BUSY" }), { status: 409 }) : new Response('{"run":{"id":"next"}}', { status: 201 }); },
    wait: async () => { calls.push("wait"); }, readRefusal,
  } }, {});
  expect(response.status).toBe(201); expect(calls).toEqual([{ body }, "wait", { body }]);
});

test("user Stop during client backoff prevents dispatch and needs no resend", async () => {
  const abort = new AbortController();
  let posts = 0;
  await expect(startQueuedDaemonRun({ body: {}, signal: abort.signal, ports: {
    post: async () => { posts++; return new Response('{"code":"CHAT_RUN_BUSY"}', { status: 409 }); }, wait: async () => { abort.abort(); }, readRefusal,
  } }, {})).rejects.toThrow("The queued turn was stopped.");
  expect(posts).toBe(1);
});

test("Stop before a start response persists intent by message identity, including a lost response", async () => {
  const abort = new AbortController();
  const actions: string[] = [];
  await expect(withAcceptanceCancellation({ signal: abort.signal,
    start: async () => { actions.push("accepting"); abort.abort(); throw new Error("response lost"); },
    cancel: async () => { actions.push("persist-stop"); }, logger,
  }, {})).rejects.toThrow("response lost");
  expect(actions).toEqual(["accepting", "persist-stop", "persist-stop"]);
});

test("a cancel that rejects while the stop beats acceptance is swallowed, and the start result still wins", async () => {
  const abort = new AbortController();
  const cancels: string[] = [];
  const result = await withAcceptanceCancellation({ signal: abort.signal,
    start: async () => { abort.abort(); return "accepted"; },
    cancel: async () => { cancels.push("persist-stop"); throw new Error("daemon unreachable"); }, logger,
  }, {});
  await Promise.resolve();
  expect(result).toBe("accepted"); expect(cancels).toEqual(["persist-stop", "persist-stop"]);
});

test("an accepted turn that is never stopped never asks the daemon to cancel it", async () => {
  const abort = new AbortController();
  let cancels = 0;
  const result = await withAcceptanceCancellation({ signal: abort.signal, start: async () => 7, cancel: async () => { cancels++; }, logger }, {});
  abort.abort();
  expect(result).toBe(7); expect(cancels).toBe(0);
  expect(await withAcceptanceCancellation({ start: async () => "no signal", cancel: async () => { cancels++; }, logger }, {})).toBe("no signal");
  expect(cancels).toBe(0);
});

test("a 409 that is not CHAT_RUN_BUSY, or whose body is not JSON, is returned instead of retried", async () => {
  for (const body of ['{"code":"VERSION_CONFLICT"}', "not json"]) {
    let waits = 0;
    const response = await startQueuedDaemonRun({ body: {}, ports: {
      post: async () => new Response(body, { status: 409 }), wait: async () => { waits++; }, readRefusal,
    } }, {});
    expect(response.status).toBe(409); expect(await response.text()).toBe(body); expect(waits).toBe(0);
  }
});

test("a turn already stopped before dispatch never posts", async () => {
  const abort = new AbortController(); abort.abort();
  let posts = 0;
  await expect(startQueuedDaemonRun({ body: {}, signal: abort.signal, ports: {
    post: async () => { posts++; return new Response("{}", { status: 201 }); }, wait: async () => {}, readRefusal,
  } }, {})).rejects.toMatchObject({ name: "AbortError" });
  expect(posts).toBe(0);
});

test("browser queued-start ports POST the same-origin JSON body to /api/runs", async () => {
  const requests: [string, RequestInit][] = [];
  const ports = browserQueuedStartPorts({ orFallback }, { request: async (url, init) => { requests.push([String(url), init!]); return new Response("{}", { status: 201 }); } });
  const response = await ports.post({ body: { assistantMessageId: "answer" } }, {});
  expect(response.status).toBe(201);
  expect(requests).toEqual([["/api/runs", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: '{"assistantMessageId":"answer"}' }]]);
});

test("browser queued-start backoff waits one second, and a Stop during it cancels the timer and rejects", async () => {
  const timers: { work: () => void; delayMs: number; cancelled: boolean }[] = [];
  const ports = browserQueuedStartPorts({ orFallback }, { schedule: ({ work, delayMs }) => {
    const timer = { work, delayMs, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; };
  } });
  const abort = new AbortController();
  const waited = ports.wait({ signal: abort.signal }, {});
  expect(timers.map((timer) => timer.delayMs)).toEqual([1_000]);
  timers[0]!.work();
  await expect(waited).resolves.toBeUndefined();
  abort.abort();
  expect(timers[0]!.cancelled).toBe(false);

  const stopping = new AbortController();
  const stopped = ports.wait({ signal: stopping.signal }, {});
  stopping.abort();
  await expect(stopped).rejects.toMatchObject({ name: "AbortError", message: "The queued turn was stopped." });
  expect(timers[1]!.cancelled).toBe(true);

  await expect(ports.wait({ signal: stopping.signal }, {})).rejects.toMatchObject({ name: "AbortError" });
  expect(timers).toHaveLength(2);
});

test("default browser queued-start ports use the real one-second timer, cleared on Stop", async () => {
  vi.useFakeTimers();
  try {
    let resolved = false;
    const waited = browserQueuedStartPorts({ orFallback }).wait({}, {}).then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(999); expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await waited; expect(resolved).toBe(true);
    const abort = new AbortController();
    const stopped = browserQueuedStartPorts({ orFallback }).wait({ signal: abort.signal }, {});
    expect(vi.getTimerCount()).toBe(1);
    abort.abort();
    await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

test("browser durable ports delegate scheduling, and the defaults use EventSource and a cancellable timer", () => {
  const scheduled: number[] = [];
  const cancel = () => {};
  const injected = createBrowserPorts({ runPath: ({ runId }) => `/api/runs/${encodeURIComponent(runId)}`, request: fetch, open: url => new EventSource(url), schedule: ({ delayMs }) => { scheduled.push(delayMs); return cancel; } });
  expect(injected.schedule({ work: () => {}, delayMs: 250 }, {})).toBe(cancel);
  expect(scheduled).toEqual([250]);

  const constructed: string[] = [];
  class FakeEventSource { readyState = 0; constructor(url: string) { constructed.push(url); } addEventListener() {} close() {} }
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.useFakeTimers();
  try {
    const defaults = browserDurableSubscriptionPorts();
    defaults.stream({ runId: "r", cursor: "", frame: () => {}, dropped: () => {} }, {});
    expect(constructed).toEqual(["/api/runs/r/events"]);
    let ran = 0;
    defaults.schedule({ work: () => { ran++; }, delayMs: 100 }, {});
    const stop = defaults.schedule({ work: () => { ran += 10; }, delayMs: 100 }, {});
    stop();
    vi.advanceTimersByTime(100);
    expect(ran).toBe(1);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

test("a missing durable row releases the host's page-stream activity and completes observation; stopping still releases it", async () => {
  let ended = 0;
  const done: unknown[] = [];
  const handlers: TrackedRunHandlers = { onEvent: () => {}, onDone: (events) => done.push(events), onError: () => {}, [subscriptionEnded]: () => { ended++; } };
  let poll: (() => void) | undefined;
  const stop = followDurableRun({ runId: "gone", binding: { messageId: "answer", conversationId: "chat" }, handlers, ports: {
    read: async () => "gone", stream: () => () => {}, schedule: ({ work }) => { poll = work; return () => { poll = undefined; }; },
  } }, {});
  poll?.();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(ended).toBe(1); expect(done).toEqual([[]]);
  stop(); expect(ended).toBe(2);
});
