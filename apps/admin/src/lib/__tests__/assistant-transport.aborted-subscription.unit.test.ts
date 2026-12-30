import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHandlers } from "@jini-ai/chat/react";
import { createLocalCliTransport, FakeEventSource, resetFakeEventSource } from "./assistant-transport.test-helpers";
import { adminLogger } from "../shell-collaborators";

beforeEach(() => {
  resetFakeEventSource();
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => vi.unstubAllGlobals());

function handlers(): RunHandlers {
  return { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
}

describe("abandoned run subscriptions", () => {
  it("does not open an SSE connection when reattachment was already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const callbacks = handlers();

    await createLocalCliTransport().reattachRun("run-1", callbacks, { signal: controller.signal });

    expect(FakeEventSource.instances).toEqual([]);
    expect(callbacks.onEvent).not.toHaveBeenCalled();
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onDone).not.toHaveBeenCalled();
  });

  it("does not open an SSE connection when cancellation precedes a late start response", async () => {
    let resolveBody!: (value: { run: { id: string } }) => void;
    const body = new Promise<{ run: { id: string } }>((resolve) => { resolveBody = resolve; });
    const json = vi.fn(() => body);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json })));
    const controller = new AbortController();
    const callbacks = handlers();
    const started = createLocalCliTransport().startRun({
      agentId: "claude-code",
      history: [{ id: "user-1", role: "user", content: "hello" }],
      signal: controller.signal,
    }, callbacks);
    await vi.waitFor(() => expect(json).toHaveBeenCalledTimes(1));

    controller.abort();
    resolveBody({ run: { id: "late-run" } });

    expect(await started).toEqual({ runId: "late-run" });
    expect(FakeEventSource.instances).toEqual([]);
    expect(callbacks.onEvent).not.toHaveBeenCalled();
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onDone).not.toHaveBeenCalled();
  });

  it("records a refused cancel of a run that is still starting", async () => {
    const logged = vi.spyOn(adminLogger, "error").mockImplementation(() => undefined);
    let accept!: () => void;
    const pending = new Promise<void>((resolve) => { accept = resolve; });
    const json = vi.fn(async () => ({ run: { id: "late-run" } }));
    const request = vi.fn(async (url: string) => {
      if (url === "/api/runs/pending/cancel") return Response.json({
        error: "Restart the site before stopping this run.",
      }, { status: 500 });
      await pending;
      return { ok: true, json };
    });
    vi.stubGlobal("fetch", request);
    const stop = new AbortController();
    const detach = new AbortController();
    const started = createLocalCliTransport().startRun({
      agentId: "claude-code",
      history: [{ id: "user-1", role: "user", content: "hello" }],
      assistantMessageId: "assistant-1",
      signal: detach.signal,
      cancelSignal: stop.signal,
    }, handlers());
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("/api/runs", expect.anything()));

    // Acceptance ends when the POST resolves, before the client reads its body.
    stop.abort();
    detach.abort();
    expect(json).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith("/api/runs/pending/cancel", expect.objectContaining({
      body: JSON.stringify({ messageId: "assistant-1" }),
    }));
    accept();
    await started;
    expect(json).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(
      { message: "[assistant] Could not cancel the accepted run" },
      // A refused Stop keeps its HTTP status for the screen, beside the server's sentence.
      { error: Object.assign(new Error("Stopping the assistant failed (HTTP 500). Restart the site before stopping this run."),
        { status: 500, errorId: undefined }) },
    ));
    logged.mockRestore();
  });
});
