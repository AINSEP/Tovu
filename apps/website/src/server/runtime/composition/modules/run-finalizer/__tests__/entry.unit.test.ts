import assert from "node:assert/strict";
import test from "node:test";
import { end, ended, text, liveStream, recordingLedger, runningMessage, until } from "../../../../../__tests__/run-finalizer-characterization.fixture.js";
import { assistantRunFinalizerFor } from "../shared.js";

test("only the last settled watch starts the quiet clock", async () => {
  const one = liveStream(), two = liveStream();
  const { ledger } = recordingLedger();
  let idle = 0;
  const finalizer = assistantRunFinalizerFor({ ledger,
    daemon: { openEvents: async ({ runId }) => (runId === "one" ? one : two).response, runStatus: async () => 200 },
  });
  assistantRunFinalizerFor({ ledger, onBecameIdle: () => { idle++; } });
  for (const id of ["one", "two"]) finalizer.watch({ principalId: "owner", conversationId: "chat", message: runningMessage(id) });
  one.push(end("one"));
  await until(() => finalizer.activeCount() === 1, "first watch settled");
  assert.equal(finalizer.activeCount(), 1);
  assert.equal(idle, 0);
  two.push(end("two"));
  await finalizer.idle();
  assert.equal(idle, 1);
});

test("a reconnect resumes after the applied cursor and saves only the turn events", async () => {
  const { ledger } = recordingLedger();
  const cursors: Array<string | undefined> = [];
  const saved: unknown[] = [];
  const finalizer = assistantRunFinalizerFor({
    ledger: { ...ledger, settle: async input => { saved.push(input.events); return true; } },
    reconnectDelayMs: 0,
    daemon: {
      openEvents: async ({ runId }, options) => {
        cursors.push(options?.afterCursor);
        return cursors.length === 1 ? ended("id: 17\n", text(runId, "hello")) : ended(end(runId));
      },
      runStatus: async () => 200,
    },
  });
  finalizer.watch({ principalId: "owner", conversationId: "chat", message: runningMessage() });
  await finalizer.idle();
  assert.deepEqual(cursors, [undefined, "17"]);
  assert.deepEqual(saved, [[{ kind: "text", text: "hello" }]], "no timing event");
});
