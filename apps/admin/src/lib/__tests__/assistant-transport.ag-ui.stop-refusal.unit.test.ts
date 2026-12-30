import { afterEach, expect, test, vi } from "vitest";
import { cancelAcceptedRunOverHttp, cancelPendingRunOverHttp } from "../assistant-transport-ag-ui";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const accepted = { runId: "run-1", messageId: "msg-1", conversationId: "conv-1" };

test.each([
  ["accepted", () => cancelAcceptedRunOverHttp(accepted)],
  ["pending", () => cancelPendingRunOverHttp(accepted)],
])("a refused Stop (%s run) shows the server's own sentence", async (_name, stop) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "CONFLICT", message: "This run belongs to another chat." } }), { status: 409 })));
  await expect(stop()).rejects.toThrow("This run belongs to another chat.");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
  await expect(stop()).rejects.toThrow("Stopping the assistant failed (HTTP 502).");
});

test("a refused Stop on an accepted run releases a stalled response at the diagnostic deadline", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start: controller => { source = controller; }, cancel });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 502 })));

  let failure: unknown;
  const result = cancelAcceptedRunOverHttp(accepted).catch((error: unknown) => { failure = error; });
  try {
    await vi.waitFor(() => expect(body.locked, "Stop is reading the refusal body").toBe(true));
    deadline.abort(new DOMException("Diagnostic deadline elapsed", "TimeoutError"));
    await vi.waitFor(() => expect(failure, "Stop reports the refusal even when its body stalls")
      .toEqual(Object.assign(new Error("Stopping the assistant failed (HTTP 502)."), { status: 502, errorId: undefined })));
    expect(cancel, "Stop releases the stalled body").toHaveBeenCalledOnce();
  } finally {
    if (body.locked) source.close();
    await result;
  }
});
