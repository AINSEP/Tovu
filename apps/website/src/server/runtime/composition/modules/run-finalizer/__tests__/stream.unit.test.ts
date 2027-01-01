import { translateRunFrame } from "#src/contracts/core/assistant-run-events";
import assert from "node:assert/strict";
import test from "node:test";

import { end, frame, text } from "../../../../../__tests__/run-finalizer-characterization.fixture.js";
import type { RunDaemonClient } from "../../run-daemon-http-client.js";
import type { Checkpointer } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/checkpointer.js";
import { createStreamReader } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/stream.js";
import { makeWatch, type Watch } from "../../../../../../../../../node_modules/@jini-ai/chat/dist/server/run-finalizer/watch-state.js";

/**
 * @file One events connection read directly: a real SSE body, a recording checkpointer, and the
 * watch the finalizer would hand the reader.
 */

const RUN = "run-1";

function watchOver(body: string): Watch {
  const daemon: RunDaemonClient = {
    openEvents: async () => new Response(body, { status: 200 }),
    runStatus: async () => { throw new Error("the stream reader never probes"); },
  };
  return makeWatch({
    principalId: "owner", conversationId: "chat", runId: RUN, daemon, attemptBase: [], now: 0, resolutionTimeoutMs: 60_000,
    message: { id: "answer", role: "assistant", content: "", events: [], runId: RUN, runStatus: "running" },
  });
}

test("an error frame before a succeeded end settles the connection as failed", async () => {
  const frames: number[] = [];
  const checkpointer: Checkpointer = { onFrame: ({ watch }) => { frames.push(watch.events.length); } };
  const watch = watchOver(frame(RUN, "error", { message: "the agent crashed" }) + end(RUN, "succeeded"));
  const result = await createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false }).read({ watch });
  assert.deepEqual(result, { kind: "ended", status: "failed" });
  assert.equal(watch.failed, true);
  assert.equal(watch.terminal, true);
  assert.equal(frames.length, 1, "only the non-terminal error frame reached the checkpointer");
});

test("an error frame before a canceled end keeps the end's own status", async () => {
  const checkpointer: Checkpointer = { onFrame: () => {} };
  const watch = watchOver(frame(RUN, "error", { message: "stopped" }) + end(RUN, "canceled"));
  assert.deepEqual(await createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false }).read({ watch }), { kind: "ended", status: "canceled" });
});

test("a stream aborted while a frame is being checkpointed applies no later frame and is dropped", async () => {
  let seen = 0;
  const checkpointer: Checkpointer = { onFrame: ({ watch }) => { seen += 1; watch.abortStream.abort(); } };
  const watch = watchOver(text(RUN, "first") + text(RUN, "second") + end(RUN, "succeeded"));
  const result = await createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false }).read({ watch });
  assert.deepEqual(result, { kind: "dropped" });
  assert.equal(seen, 1);
  assert.equal(watch.terminal, false, "the end frame after the abort never settled the watch");
  assert.equal(watch.events.length, 1, "only the first frame's event was applied");
});

test("a successful replay clears an earlier connection's failure and checkpoints only its new projection", async () => {
  const projections: unknown[] = [];
  const checkpointer: Checkpointer = { onFrame: ({ watch }) => { projections.push(structuredClone(watch.events)); } };
  const watch = watchOver(text(RUN, "replayed answer") + end(RUN, "succeeded"));
  watch.failed = true;
  watch.events = [{ kind: "text", text: "earlier partial" }];
  watch.attemptBase.push({ kind: "text", text: "saved base: " });

  assert.deepEqual(await createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false }).read({ watch }), { kind: "ended", status: "succeeded" });
  assert.deepEqual(projections, [[{ kind: "text", text: "saved base: " }, { kind: "text", text: "replayed answer" }]]);
  assert.equal(watch.failed, false);
  assert.equal(watch.terminal, true);
  assert.deepEqual(watch.retainedEvents, [{ kind: "text", text: "earlier partial" }]);
});

const at = (cursor: string, body: string): string => `id: ${cursor}\n${body}`;

/** A watch whose daemon answers each connection with the next response and records where it asked to resume. */
function watchReconnecting(...responses: Response[]): { watch: Watch; asked: (string | undefined)[] } {
  const asked: (string | undefined)[] = [];
  const watch = watchOver("");
  Object.assign(watch.daemon, {
    openEvents: async (_run: unknown, options: { afterCursor?: string } = {}) => { asked.push(options.afterCursor); return responses.shift()!; },
  });
  return { watch, asked };
}

test("a reconnect resumes after the last applied frame and checkpoints only the new frames", async () => {
  const projections: unknown[] = [];
  const checkpointer: Checkpointer = { onFrame: ({ watch }) => { projections.push(structuredClone(watch.events)); } };
  const { watch, asked } = watchReconnecting(
    new Response(at("1", text(RUN, "first ")), { status: 200 }),
    new Response(at("2", text(RUN, "second")) + at("3", end(RUN, "succeeded")), { status: 200 }),
  );
  const reader = createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false });

  assert.deepEqual(await reader.read({ watch }), { kind: "dropped" });
  assert.deepEqual(await reader.read({ watch }), { kind: "ended", status: "succeeded" });
  assert.deepEqual(asked, [undefined, "1"]);
  assert.deepEqual(watch.events, [{ kind: "text", text: "first " }, { kind: "text", text: "second" }]);
  assert.equal(projections.length, 2, "the first frame was not replayed and saved again");
});

test("a refused resume position is forgotten, so the next connection replays from the start", async () => {
  const checkpointer: Checkpointer = { onFrame: () => {} };
  const { watch, asked } = watchReconnecting(
    new Response(at("7", text(RUN, "partial")), { status: 200 }),
    new Response(null, { status: 409 }),
    new Response(at("9", text(RUN, "whole reply")) + at("10", end(RUN, "succeeded")), { status: 200 }),
  );
  const reader = createStreamReader({ checkpointer, translateRunFrame, resumeFromCursor: true, runTiming: false });

  await reader.read({ watch });
  assert.deepEqual(await reader.read({ watch }), { kind: "dropped" });
  assert.deepEqual(await reader.read({ watch }), { kind: "ended", status: "succeeded" });
  assert.deepEqual(asked, [undefined, "7", undefined]);
  assert.deepEqual(watch.events, [{ kind: "text", text: "whole reply" }]);
});
