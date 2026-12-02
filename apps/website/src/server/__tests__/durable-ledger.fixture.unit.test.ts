import assert from "node:assert/strict";
import test from "node:test";
import { recoveryLedgerFixture } from "./durable-ledger.fixture.js";
import { runningMessage } from "./run-finalizer-characterization.fixture.js";

// These checks protect the stateful fake used by recovery/race suites from becoming more
// permissive than storage. Production storage has separate run-ledger.dialects.test.ts tests.
test("recovery fixture treats a message without run status as inactive and snapshots missing events as an empty list", async () => {
  const message = runningMessage("run-1");
  delete message.runStatus;
  delete message.events;
  const { ledger, snapshot } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
  assert.deepEqual(snapshot().message.events, []);
  assert.equal(await ledger.hasActiveRuns({}, {}), false);
  const before = { ...message };
  assert.equal(await ledger.checkpoint({ conversationId: "chat", messageId: message.id, runId: "run-1", content: "Unexpected", events: [] }, {}), false);
  assert.deepEqual(message, before);
});

test("recovery fixture checkpoints reject stale generations and shorter answers without changing the saved row", async () => {
  const message = runningMessage("run-1", { content: "Saved", events: [{ kind: "text", text: "Saved" }] });
  const { ledger } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
  const input = { conversationId: "chat", messageId: message.id, runId: "run-1", content: "Saved more", events: [{ kind: "text" as const, text: "Saved more" }] };
  const before = { ...message, events: [...message.events!] };
  assert.equal(await ledger.checkpoint({ ...input, runId: "stale" }, {}), false);
  assert.equal(await ledger.checkpoint({ ...input, content: "Less" }, {}), false);
  assert.deepEqual(message, before);
  assert.equal(await ledger.checkpoint(input, {}), true);
  input.events.push({ kind: "text", text: "caller-only" });
  assert.equal(message.content, "Saved more");
  assert.deepEqual(message.events, [{ kind: "text", text: "Saved more" }]);
  assert.equal(message.runStatus, "running");
});

test("recovery fixture settlement preserves longer content and absorbs late progress and terminal writes", async () => {
  const message = runningMessage("run-1", { content: "Saved answer", events: [] });
  const { ledger } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
  const input = { conversationId: "chat", messageId: message.id, runId: "run-1", content: "Short", events: [], status: "succeeded" as const, endedAt: 4567 };
  assert.equal(await ledger.settle({ ...input, runId: "stale" }, {}), false);
  assert.equal(message.runStatus, "running");
  assert.equal(await ledger.hasActiveRuns({}, {}), true);
  assert.equal(await ledger.settle(input, {}), true);
  const saved = { ...message };
  assert.equal(saved.content, "Saved answer");
  assert.equal(saved.runStatus, "succeeded");
  assert.equal(saved.endedAt, 4567);
  assert.equal(await ledger.hasActiveRuns({}, {}), false);
  assert.equal(await ledger.checkpoint({ ...input, content: "Late progress that is longer" }, {}), false);
  assert.equal(await ledger.settle({ ...input, content: "Late terminal replacement", status: "failed" }, {}), false);
  assert.deepEqual(message, saved);
});

test("recovery fixture advancement consumes one continuation and fences the previous attempt", async () => {
  const message = runningMessage("run-1");
  const { ledger, snapshot } = recoveryLedgerFixture({ message, now: () => 1234 }, { recoveryCount: 2 });
  const durable = ledger.durable!;
  const run = snapshot();
  const events = [{ kind: "text" as const, text: "Preserved" }];
  assert.equal(await durable.advance({ run, nextRunId: "run-2", now: 5678, events }, {}), true);
  const advanced = await durable.load({ messageId: message.id }, {});
  assert.equal(advanced?.runId, "run-2");
  assert.equal(advanced?.recoveryCount, 3);
  assert.equal(advanced?.attemptStartedAt, 5678);
  assert.deepEqual(advanced?.attemptBase, [{ kind: "text", text: "Preserved" }]);
  assert.equal(message.runStatus, "queued");
  assert.equal(await durable.find({ runId: "run-1" }, {}), null);
  assert.equal((await durable.find({ runId: "run-2" }, {}))?.message.runId, "run-2");
  assert.equal(await durable.advance({ run, nextRunId: "run-3", now: 6789, events: [] }, {}), false);
  assert.equal(snapshot().runId, "run-2");
  assert.equal(snapshot().recoveryCount, 3);
  events.push({ kind: "text", text: "caller-only" });
  assert.deepEqual(message.events, [{ kind: "text", text: "Preserved" }]);
});

test("recovery fixture refuses continuation independently for cancellation and terminal status", async () => {
  for (const reason of ["canceled", "terminal"] as const) {
    const message = runningMessage("run-1");
    const { ledger, snapshot } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
    if (reason === "canceled") await ledger.durable!.cancel({ runId: "run-1", reason: "user" }, {});
    else await ledger.settle({ conversationId: "chat", messageId: message.id, runId: "run-1", content: "", events: [], status: "succeeded", endedAt: 4567 }, {});
    const before = snapshot();
    assert.equal(before.cancelReason, reason === "canceled" ? "user" : null);
    assert.equal(await ledger.durable!.advance({ run: before, nextRunId: "run-2", now: 5678, events: [] }, {}), false);
    assert.deepEqual(snapshot(), before);
  }
});

test("recovery fixture pauses the budget clock and resumes only the unspent time", async () => {
  const message = runningMessage("run-1");
  const { ledger, snapshot } = recoveryLedgerFixture({ message, now: () => 0 }, {});
  const durable = ledger.durable!;
  await durable.recoveryClock({ runId: "stale", active: true, now: 1000 }, {});
  assert.equal(snapshot().recoveryDeadline, null);
  await durable.recoveryClock({ runId: "run-1", active: false, now: 1000 }, {});
  await durable.recoveryClock({ runId: "run-1", active: true, now: 1000 }, {});
  assert.equal(snapshot().recoveryDeadline, 301000);
  await durable.recoveryClock({ runId: "run-1", active: true, now: 2000 }, {});
  assert.equal(snapshot().recoveryDeadline, 301000);
  await durable.recoveryClock({ runId: "run-1", active: false, now: 11000 }, {});
  assert.equal(snapshot().recoveryDeadline, null);
  await durable.recoveryClock({ runId: "run-1", active: false, now: 20000 }, {});
  await durable.recoveryClock({ runId: "run-1", active: true, now: 100000 }, {});
  assert.equal(snapshot().recoveryDeadline, 390000);
});

test("recovery fixture reconciliation awaits the recovery decision and passes owner and conversation identity", async () => {
  const message = runningMessage("run-1");
  const { ledger } = recoveryLedgerFixture({ message, now: () => 1234 }, {});
  assert.equal(await ledger.reconcileInterrupted({}, {}), 0);
  for (const recovered of [false, true]) {
    const calls: unknown[] = [];
    const count = await ledger.reconcileInterrupted({}, { recover: async (input) => {
      calls.push(input);
      return recovered;
    } });
    assert.deepEqual(calls, [{ principalId: "owner", conversationId: "chat", message }]);
    assert.equal(count, recovered ? 1 : 0);
  }
  const failure = new Error("recovery storage unavailable");
  await assert.rejects(ledger.reconcileInterrupted({}, { recover: async () => { throw failure; } }),
    { name: "Error", message: "recovery storage unavailable" });
});
