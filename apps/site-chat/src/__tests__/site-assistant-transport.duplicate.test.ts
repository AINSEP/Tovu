import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, it } from "node:test";
import { createApiErrorResponse } from "@jini-ai/protocol";
import type { RunHandlers, StartRunInput } from "@jini-ai/chat/react";
import { createSiteAssistantTransport } from "../site-assistant-transport";

const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve)); };

function fixture({ response }: { response: Response }) {
  const calls: string[] = [];
  const duplicates: unknown[] = [];
  const controller = new AbortController();
  let signal!: AbortSignal;
  let finish!: () => void;
  const settled = new Promise<void>((resolve) => { finish = resolve; });
  const handlers: RunHandlers & { onDuplicate: (outcome: unknown) => void } = {
    onEvent: () => calls.push("event"), onError: () => calls.push("error"),
    onDone: () => { calls.push("done"); finish(); },
    onDuplicate: (outcome) => { duplicates.push(outcome); calls.push("duplicate"); finish(); },
  };
  const fetchChat = (async (_url: unknown, init: RequestInit) => { signal = init.signal!; return response; }) as typeof fetch;
  const frontend = { headers: async () => ({}), acceptBrowserInvocation: () => {}, finish: () => calls.push("saved") };
  const transport = createSiteAssistantTransport({}, { fetch: fetchChat, frontend, idleTimeoutMs: 100 });
  const input: StartRunInput & { userMessageId: string; attemptId: string } = {
    history: [{ id: "user-message-0001", role: "user", content: "hello" }], signal: controller.signal,
    userMessageId: "user-message-0001", attemptId: "attempt-0001",
  };
  return { transport, input, handlers, calls, duplicates, controller, settled, signal: () => signal };
}

describe("visitor duplicate settlement", () => {
  it("settles a known duplicate once without error, reply, success completion or persistence", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture({ response: Response.json({ code: "DUPLICATE_TURN", error: "Already received." }, { status: 409 }) });
    const { runId } = await f.transport.startRun(f.input, f.handlers);
    await f.settled;
    await flush();
    assert.deepEqual(f.calls, ["duplicate"]);
    assert.deepEqual(f.duplicates, [{ outcome: "duplicate", code: "DUPLICATE_TURN", turnId: "user-message-0001", attemptId: "attempt-0001" }]);
    assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
    await f.transport.stopRun(runId);
    assert.equal(f.signal().aborted, false, "settled run removed from active registry");
    f.controller.abort();
    t.mock.timers.tick(500);
    await flush();
    assert.deepEqual(f.calls, ["duplicate"], "abort, agent rejection and old idle timer stay silent");
  });

  it("settles a canonical server duplicate without a reply or an error", async () => {
    const code = "DUPLICATE_TURN";
    const body = createApiErrorResponse({ error: { code, message: "The site already received this message." } });
    const f = fixture({ response: Response.json(body, { status: 409 }) });

    await f.transport.startRun(f.input, f.handlers);
    await f.settled;
    await flush();

    assert.deepEqual(f.calls, ["duplicate"]);
    assert.deepEqual(f.duplicates, [{ outcome: "duplicate", code, turnId: "user-message-0001", attemptId: "attempt-0001" }]);
  });

  for (const [status, body] of [
    [409, { code: "OTHER_CONFLICT", error: "Conflict." }],
    [409, { error: "Conflict." }],
    [500, { code: "DUPLICATE_TURN", error: "Failure." }],
  ] as const) {
    it(`keeps HTTP ${status} / ${"code" in body ? body.code : "missing code"} as a failure`, async () => {
      const f = fixture({ response: Response.json(body, { status }) });
      await f.transport.startRun(f.input, f.handlers);
      await f.settled;
      await flush();
      assert.deepEqual(f.calls, ["error", "done"]);
    });
  }

  it("falls back to a silent terminal for callers without duplicate support", async () => {
    const f = fixture({ response: Response.json({ code: "DUPLICATE_TURN" }, { status: 409 }) });
    const { onDuplicate: _onDuplicate, ...handlers } = f.handlers;
    await f.transport.startRun(f.input, handlers);
    await f.settled;
    await flush();
    assert.deepEqual(f.calls, ["done"]);
  });

  it("ignores a duplicate acknowledgement arriving after Stop", async () => {
    let answer!: (response: Response) => void;
    const f = fixture({ response: Response.json({}) });
    const transport = createSiteAssistantTransport({}, { fetch: (() => new Promise<Response>((resolve) => { answer = resolve; })) as typeof fetch });
    const { runId } = await transport.startRun(f.input, f.handlers);
    await flush();
    await transport.stopRun(runId);
    await f.settled;
    answer(Response.json({ code: "DUPLICATE_TURN" }, { status: 409 }));
    await flush();
    assert.deepEqual(f.calls, ["done"]);
  });
});
