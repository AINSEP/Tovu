import type { ChatMessage, ChatTransport, RunHandlers, StartRunInput } from "@jini-ai/chat/core";
import { DEFAULT_NOTIFICATIONS_PREFERENCES } from "@jini-ai/ui";
import { expect, test, vi } from "vitest";
import { alertRunFinished, withRunAlerts } from "../assistant-run-alerts";
import { followDurableRun } from "../durable-run-subscription";

/** The run's saved row, as the durable subscription reads it. */
function saved(runStatus: ChatMessage["runStatus"]): ChatMessage {
  return { id: "answer", role: "assistant", content: "Done", runId: "run-1", runStatus, events: [] };
}

function chatHandlers(): RunHandlers {
  return { onCheckpoint: vi.fn(), onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
}

/** Tovu's real durable follower behind the transport seam; only the server is faked. `rows` are the
 *  successive reads of the saved run, one per `tick`. */
function durableTransport(rows: Array<ChatMessage | "gone">) {
  const timers: Array<() => void> = [];
  const drops: Array<() => void> = [];
  const follow = (runId: string, handlers: RunHandlers, signal?: AbortSignal) => {
    followDurableRun({ runId, handlers, ...(signal ? { signal } : {}), ports: {
      read: async () => rows.shift() ?? null,
      stream: ({ dropped }) => { drops.push(() => dropped()); return () => {}; },
      schedule: ({ work }) => { timers.push(work); return () => {}; },
    } }, {});
  };
  const transport: ChatTransport = {
    startRun: async (input, handlers) => { follow("run-1", handlers, input.signal); return { runId: "run-1" }; },
    reattachRun: async (runId, handlers, options) => { follow(runId, handlers, options?.signal); },
    fetchRunStatus: async () => null,
    stopRun: async () => {},
  };
  const tick = async () => {
    timers.pop()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { transport, tick, drop: () => drops.at(-1)?.() };
}

function startInput(signals: { signal?: AbortSignal; cancelSignal?: AbortSignal } = {}): StartRunInput {
  return { history: [], signal: signals.signal ?? new AbortController().signal, ...(signals.cancelSignal ? { cancelSignal: signals.cancelSignal } : {}) };
}

test.each(["succeeded", "failed"] as const)("a run that ends %s alerts once with that outcome", async (status) => {
  const server = durableTransport([saved("running"), saved(status)]);
  const alert = vi.fn();
  await withRunAlerts({ transport: server.transport }, { alert }).startRun(startInput(), chatHandlers());
  await server.tick();
  await server.tick();
  expect(alert.mock.calls).toEqual([[{ status }]]);
});

test("a run the person stopped is silent", async () => {
  const server = durableTransport([saved("canceled")]);
  const alert = vi.fn();
  await withRunAlerts({ transport: server.transport }, { alert }).startRun(startInput(), chatHandlers());
  await server.tick();
  expect(alert).not.toHaveBeenCalled();
});

test("Stop before the saved row turns terminal is silent too", async () => {
  const server = durableTransport([saved("running"), saved("failed")]);
  const alert = vi.fn();
  const transport = withRunAlerts({ transport: server.transport }, { alert });
  await transport.reattachRun("run-1", chatHandlers());
  await server.tick();
  await transport.stopRun("run-1");
  await server.tick();
  expect(alert).not.toHaveBeenCalled();
});

test("reattaching to a run that had already ended never alerts", async () => {
  const server = durableTransport([saved("succeeded")]);
  const alert = vi.fn();
  const handlers = chatHandlers();
  await withRunAlerts({ transport: server.transport }, { alert }).reattachRun("run-1", handlers);
  await server.tick();
  expect(handlers.onDone).toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});

test("a run that no longer exists ends the subscription without an alert", async () => {
  const server = durableTransport(["gone"]);
  const alert = vi.fn();
  await withRunAlerts({ transport: server.transport }, { alert }).startRun(startInput(), chatHandlers());
  await server.tick();
  expect(alert).not.toHaveBeenCalled();
});

test("a dropped stream and a second subscription to the same run alert once", async () => {
  const server = durableTransport([saved("running"), saved("succeeded"), saved("running"), saved("succeeded")]);
  const alert = vi.fn();
  const transport = withRunAlerts({ transport: server.transport }, { alert });
  await transport.startRun(startInput(), chatHandlers());
  await server.tick();
  server.drop();
  await server.tick();
  await transport.reattachRun("run-1", chatHandlers());
  await server.tick();
  await server.tick();
  expect(alert.mock.calls).toEqual([[{ status: "succeeded" }]]);
});

/** A provider-key or AG-UI turn has no saved row: the handlers report the end themselves. */
function directTransport(play: (handlers: RunHandlers) => void): ChatTransport {
  return {
    startRun: async (_input, handlers) => { queueMicrotask(() => play(handlers)); return { runId: "byok:1" }; },
    reattachRun: async () => {},
    fetchRunStatus: async () => null,
    stopRun: async () => {},
  };
}

test.each([
  ["a reply", (handlers: RunHandlers) => handlers.onDone([{ kind: "text", text: "Hi" }]), [[{ status: "succeeded" }]]],
  ["an error", (handlers: RunHandlers) => { handlers.onError(new Error("no key")); handlers.onDone([]); }, [[{ status: "failed" }]]],
  ["a cancel", (handlers: RunHandlers) => { handlers.onTurnState?.("canceled"); handlers.onDone([{ kind: "text", text: "Hi" }]); }, []],
])("a turn with no saved row that ends in %s", async (_name, play, calls) => {
  const alert = vi.fn();
  await withRunAlerts({ transport: directTransport(play) }, { alert }).startRun(startInput(), chatHandlers());
  await Promise.resolve();
  expect(alert.mock.calls).toEqual(calls);
});

test("a turn whose Stop signal fired is silent", async () => {
  const cancel = new AbortController();
  cancel.abort();
  const alert = vi.fn();
  const transport = directTransport((handlers) => handlers.onDone([{ kind: "text", text: "Hi" }]));
  await withRunAlerts({ transport }, { alert }).startRun(startInput({ cancelSignal: cancel.signal }), chatHandlers());
  await Promise.resolve();
  expect(alert).not.toHaveBeenCalled();
});

const on = { ...DEFAULT_NOTIFICATIONS_PREFERENCES, soundEnabled: true, desktopEnabled: true };

test("plays the chosen sound and notifies when the page is out of view", async () => {
  const play = vi.fn();
  const notify = vi.fn(async () => "shown" as const);
  await alertRunFinished({ status: "failed" }, { load: async () => on, play, notify, inView: () => false });
  expect(play).toHaveBeenCalledWith({ id: on.failureSoundId });
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", title: "Assistant could not finish" }));
});

test("a page in view gets the sound only", async () => {
  const play = vi.fn();
  const notify = vi.fn(async () => "shown" as const);
  await alertRunFinished({ status: "succeeded" }, { load: async () => on, play, notify, inView: () => true });
  expect(play).toHaveBeenCalledWith({ id: on.successSoundId });
  expect(notify).not.toHaveBeenCalled();
});

test("switched off means silent, and each run reads the settings again", async () => {
  const play = vi.fn();
  const notify = vi.fn(async () => "shown" as const);
  const rows = [DEFAULT_NOTIFICATIONS_PREFERENCES, on];
  const load = async () => rows.shift() ?? on;
  await alertRunFinished({ status: "succeeded" }, { load, play, notify, inView: () => false });
  expect(play).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  await alertRunFinished({ status: "succeeded" }, { load, play, notify, inView: () => false });
  expect(play).toHaveBeenCalledTimes(1);
});

test("a failure to raise the alert never rejects", async () => {
  const logger = { warn: vi.fn() };
  await alertRunFinished({ status: "succeeded" }, { load: async () => { throw new Error("offline"); }, logger });
  expect(logger.warn).toHaveBeenCalled();
});

test("desktop sends only the outcome after strictly more than a minute and never doubles the browser alert", async () => {
  const finished = vi.fn(async () => false);
  const notify = vi.fn();
  const clock = vi.spyOn(Date, "now").mockReturnValue(90_000);
  vi.stubGlobal("tovuRunAlerts", { finished });
  try {
    const ports = { load: async () => on, play: vi.fn(), notify, inView: () => false };
    for (const started of [30_001, 30_000, 29_999]) {
      await alertRunFinished({ status: "succeeded" }, { ...ports, timing: { started, conversationId: "chat" } });
    }
    expect(finished.mock.calls).toEqual([[false]]);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    vi.unstubAllGlobals();
  }
});
