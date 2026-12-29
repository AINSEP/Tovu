import assert from "node:assert/strict";
import test from "node:test";
import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { createAdminAgUiApprovals, type AnswerAdminExchange } from "../admin-ag-ui-approvals.js";

const CARD = { exchangeId: "exchange-73", toolId: "content_post_delete", message: "Move the draft to trash?" };
const RUN = { owner: "owner-4", threadId: "thread-2", runId: "segment-6", daemonRunId: "daemon-9" };
const RESUME = { owner: "owner-4", threadId: "thread-2", parentRunId: "segment-6", decision: "deny" as const };
const CHECKPOINT = { threadId: "thread-2", parentRunId: "segment-6", daemonRunId: "daemon-9" };

function fixture(
  { accepted = true, failure, unavailable = false, transport }: {
    accepted?: boolean; failure?: Error; unavailable?: boolean; transport?: AnswerAdminExchange;
  } = {},
) {
  let now = 1_000;
  let id = 0;
  const timers = new Map<object, { at: number; callback: () => void }>();
  const answers: Parameters<AnswerAdminExchange>[0][] = [];
  // Real ids in the host shape, never the all-zero placeholder: an incident the owner cannot look up
  // is the defect these tests guard.
  const incidents = createRecordingReporter({ iso: "2026-01-01T00:00:00.000Z",
    ids: Array.from({ length: 32 }, (_, index) => `ERR-7E57-0000-0000-${index.toString(16).toUpperCase().padStart(4, "0")}`) });
  const approvals = createAdminAgUiApprovals({
    nowMs: () => now,
    newInterruptId: () => `interrupt-${++id}`,
    reportError: unavailable ? { record: () => ({ errorId: UNAVAILABLE_ERROR_ID }) } : incidents.reporter,
    scheduler: {
      schedule({ delayMs, callback }) {
        const key = {};
        timers.set(key, { at: now + delayMs, callback });
        return () => { timers.delete(key); };
      },
    },
    answerExchange: async (answer, options) => {
      answers.push(answer);
      if (transport) return transport(answer, options);
      if (failure) throw failure;
      return accepted;
    },
  });
  const advanceTo = (time: number) => {
    now = time;
    for (const [key, timer] of timers) {
      if (timer.at > now) continue;
      timers.delete(key);
      timer.callback();
    }
  };
  function redeem({ owner, threadId, parentRunId, interruptId, decision }: Omit<typeof RESUME, "decision"> & {
    interruptId: string; decision: "allow" | "deny";
  }) {
    return approvals.redeemAgUiApproval({ owner, input: { runId: "resume-segment", threadId, parentRunId,
      messages: [], state: {}, tools: [], context: [], forwardedProps: {}, resume: [{ interruptId, status: "resolved", payload: decision }] } });
  }
  return { ...approvals, redeem, advanceTo, answers, incidents, deadlines: () => [...timers.values()].map(timer => timer.at) };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test("the card's earlier deadline removes its checkpoint and denies the parked exchange once", async () => {
  const f = fixture();
  assert.equal(f.parkAdminApproval({ ...RUN, cursor: "evt-17", card: { ...CARD, expiresAtMs: 1_500 } }), "interrupt-1");
  const key = { interruptId: "interrupt-1" };
  f.advanceTo(1_249);
  assert.deepEqual(f.deadlines(), [1_250]);
  assert.deepEqual(f.answers, []);
  f.advanceTo(1_250);
  await flush();
  assert.deepEqual(f.answers, [{ owner: RUN.owner, toolId: CARD.toolId, exchangeId: CARD.exchangeId, allow: false }],
    "the held call is released instead of waiting out the exchange TTL");
  assert.equal(await f.redeem({ ...RESUME, ...key, owner: "other" }), "expired");
  assert.equal(await f.redeem({ ...RESUME, ...key, parentRunId: "other" }), "expired");
  assert.equal(await f.redeem({ ...RESUME, ...key, threadId: "other" }), "expired");
  assert.deepEqual(await f.redeem({ ...RESUME, ...key }), { kind: "timed-out", errorId: f.incidents.entries[0]?.meta?.errorId });
  assert.equal(await f.redeem({ ...RESUME, ...key }), "expired");
  assert.deepEqual(f.answers, [{ owner: RUN.owner, toolId: CARD.toolId, exchangeId: CARD.exchangeId, allow: false }]);
  assert.deepEqual(f.deadlines(), []);
});

test("an approval timeout records one real incident, never the all-zero placeholder", async () => {
  const f = fixture();
  f.parkAdminApproval({ ...RUN, card: CARD });
  f.advanceTo(901_000);
  await flush();

  assert.equal(f.incidents.entries.length, 1, "exactly one incident for one timeout");
  const meta = f.incidents.entries[0]?.meta as { errorId: string; step?: string };
  assert.match(meta.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  assert.notEqual(meta.errorId, "ERR-0000-0000-0000-0000");
  assert.ok(JSON.stringify(f.incidents.entries[0]).includes(CARD.toolId));
  f.advanceTo(1_801_000);
  assert.deepEqual(f.deadlines(), []);
  assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-1" }), "expired");
  assert.equal(f.answers.length, 1);
  assert.equal(f.incidents.entries.length, 1);
});

test("an unavailable reporter leaves timeout and delivery refusals free of placeholder IDs", async () => {
  const f = fixture({ accepted: false, unavailable: true });
  const interruptId = f.parkAdminApproval({ ...RUN, card: CARD });
  assert.ok(interruptId);
  assert.deepEqual(await f.redeem({ ...RESUME, interruptId }), { kind: "answer-failed" });
  const late = f.parkAdminApproval({ ...RUN, card: CARD });
  assert.ok(late);
  f.advanceTo(901_000);
  // The automatic deny holds its delivery timer until the exchange answers.
  await flush();
  assert.equal(await f.redeem({ ...RESUME, interruptId: late }), "expired");
  assert.deepEqual(f.deadlines(), []);
  assert.equal(f.answers.length, 2);
});

test("a deny the exchange refuses records the failure too, so a stuck approval is never silent", async () => {
  const f = fixture({ accepted: false });
  f.parkAdminApproval({ ...RUN, card: CARD });
  f.advanceTo(901_000);
  await flush();

  assert.equal(f.answers.length, 1);
  assert.equal(f.incidents.entries.length, 2, "the timeout and the failed deny are two faults");
  const ids = f.incidents.entries.map(entry => (entry.meta as { errorId: string }).errorId);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.match(id, /^ERR-7E57-/);
  assert.deepEqual(await f.redeem({ ...RESUME, interruptId: "interrupt-1" }), { kind: "timed-out", errorId: ids[0] });
});

test("stalled expiry denials stop at the card deadline or on shutdown", async () => {
  const signals: AbortSignal[] = [];
  const f = fixture({ transport: (_answer, options) => {
    assert.ok(options?.signal);
    signals.push(options.signal);
    return new Promise<boolean>(() => {});
  } });
  const first = f.parkAdminApproval({ ...RUN, card: { ...CARD, expiresAtMs: 1_500 } });
  assert.ok(first);
  f.advanceTo(1_250);
  assert.deepEqual(f.deadlines(), [1_500, 901_250]);
  f.advanceTo(1_499);
  assert.equal(signals[0]?.aborted, false);
  f.advanceTo(1_500);
  await flush();
  assert.equal(signals[0]?.aborted, true);
  assert.equal(f.incidents.entries[1]?.meta?.step, "assistant.approval-deny");

  const second = f.parkAdminApproval({ ...RUN, card: { ...CARD, exchangeId: "second", expiresAtMs: 2_000 } });
  assert.ok(second);
  f.advanceTo(1_750);
  assert.equal(signals[1]?.aborted, false);
  await f.shutdownAdminApprovals();
  assert.equal(signals[1]?.aborted, true);
  assert.deepEqual(f.deadlines(), []);
  assert.deepEqual(f.answers.map(({ exchangeId, allow }) => [exchangeId, allow]), [[CARD.exchangeId, false], ["second", false]]);
  assert.equal(await f.redeem({ ...RESUME, interruptId: second }), "expired");
  assert.equal(f.incidents.entries.length, 3);
});

test("a full timeout history reports overflow and retains the four earlier late claims", async () => {
  const f = fixture();
  for (let index = 1; index <= 5; index++) {
    const interruptId = f.parkAdminApproval({ ...RUN, card: { ...CARD, exchangeId: `exchange-${index}`, expiresAtMs: 1_500 + index * 1_000 } });
    assert.equal(interruptId, `interrupt-${index}`);
    f.advanceTo(1_000 + index * 1_000);
    await flush();
  }
  assert.deepEqual(f.incidents.entries.map(entry => entry.meta?.step), [
    ...Array(5).fill("assistant.approval-timeout"), "assistant.approval-timeout-history-full",
  ]);
  assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-5" }), "expired");
  for (let index = 1; index <= 4; index++) {
    const interruptId = `interrupt-${index}`;
    assert.deepEqual(await f.redeem({ ...RESUME, interruptId }), {
      kind: "timed-out", errorId: f.incidents.entries[index - 1]?.meta?.errorId,
    });
    assert.equal(await f.redeem({ ...RESUME, interruptId }), "expired");
  }
  assert.deepEqual(f.answers.map(({ exchangeId, allow }) => [exchangeId, allow]),
    [1, 2, 3, 4, 5].map(index => [`exchange-${index}`, false]));
  assert.deepEqual(f.deadlines(), []);
});

test("redemption returns the parked server checkpoint, not the resume segment address", async () => {
  const f = fixture();
  const interruptId = f.parkAdminApproval({ ...RUN, cursor: "evt-17", card: CARD });
  assert.ok(interruptId);
  assert.deepEqual(await f.redeem({ ...RESUME, interruptId }), {
    kind: "resumed", checkpoint: { ...CHECKPOINT, owner: RUN.owner, cursor: "evt-17" }, runId: "resume-segment",
  });
  assert.deepEqual(f.deadlines(), []);
});

test("one owner cannot fill another owner's slots and expiry reopens a slot", () => {
  const f = fixture();
  for (let n = 1; n <= 4; n++) {
    assert.equal(f.parkAdminApproval({ ...RUN, runId: `segment-${n}`, card: { ...CARD, exchangeId: `exchange-${n}` } }), `interrupt-${n}`);
  }
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), undefined);
  assert.equal(f.parkAdminApproval({ ...RUN, owner: "owner-5", card: CARD }), "interrupt-6");
  assert.deepEqual(f.deadlines(), Array(5).fill(901_000), "caps do not allocate timers, and cards without a deadline get fifteen minutes");
  f.advanceTo(901_000);
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), "interrupt-7");
  assert.equal(f.answers.length, 5, "each expired approval was denied once");
  assert.equal(f.incidents.entries.length, 5, "each timeout is one recorded incident");
});

test("a daemon refusal consumes the approval, clears its timer and cannot be retried", async () => {
  const f = fixture({ accepted: false });
  const key = { interruptId: "interrupt-1" };
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), key.interruptId);
  const refused = await f.redeem({ ...RESUME, ...key });
  assert.equal(typeof refused === "object" && refused.kind, "answer-failed");
  assert.match(String((refused as { errorId?: string }).errorId), /^ERR-7E57-/);
  assert.deepEqual(f.deadlines(), []);
  assert.equal(await f.redeem({ ...RESUME, ...key, decision: "allow" }), "expired");
  assert.deepEqual(f.answers, [{ owner: "owner-4", toolId: "content_post_delete", exchangeId: "exchange-73", allow: false }]);
});

test("Stop removes only the approval for the supplied owner and daemon run", async () => {
  const f = fixture();
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), "interrupt-1");
  assert.equal(f.parkAdminApproval({ ...RUN, owner: "owner-5", card: { ...CARD, exchangeId: "exchange-74" } }), "interrupt-2");
  assert.equal(f.parkAdminApproval({ ...RUN, runId: "segment-7", daemonRunId: "daemon-10", card: { ...CARD, exchangeId: "exchange-75" } }), "interrupt-3");

  assert.equal(f.settleAdminApprovalsOnStop({ owner: RUN.owner, daemonRunId: RUN.daemonRunId }), 1);
  assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-1" }), "expired");
  assert.deepEqual(f.answers, []);
  assert.deepEqual(await f.redeem({ ...RESUME, owner: "owner-5", interruptId: "interrupt-2" }), {
    kind: "resumed", checkpoint: { ...CHECKPOINT, owner: "owner-5" }, runId: "resume-segment",
  });
  assert.deepEqual(await f.redeem({ ...RESUME, parentRunId: "segment-7", interruptId: "interrupt-3", decision: "allow" }), {
    kind: "resumed", checkpoint: { ...CHECKPOINT, owner: RUN.owner, parentRunId: "segment-7", daemonRunId: "daemon-10" }, runId: "resume-segment",
  });
  assert.deepEqual(f.answers, [
    { owner: "owner-5", toolId: "content_post_delete", exchangeId: "exchange-74", allow: false },
    { owner: "owner-4", toolId: "content_post_delete", exchangeId: "exchange-75", allow: true },
  ]);
  assert.deepEqual(f.deadlines(), []);
});

test("the process-wide approval cap is shared across owners and Stop frees a slot", () => {
  const f = fixture();
  for (let n = 1; n <= 50; n++) {
    assert.equal(f.parkAdminApproval({ ...RUN, owner: `owner-${n}`, card: CARD }), `interrupt-${n}`);
  }
  assert.equal(f.parkAdminApproval({ ...RUN, owner: "pending-owner", card: CARD }), undefined);
  assert.equal(f.deadlines().length, 50);
  assert.equal(f.settleAdminApprovalsOnStop({ owner: "owner-1", daemonRunId: "daemon-9" }), 1);
  assert.equal(f.parkAdminApproval({ ...RUN, owner: "pending-owner", card: CARD }), "interrupt-52");
  assert.equal(f.deadlines().length, 50);
  assert.deepEqual(f.answers, []);
});

test("a failed exchange answer consumes the claim and returns the recorded fault, never a private detail", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const f = fixture({ failure: new Error("private daemon detail") });
  const interruptId = f.parkAdminApproval({ ...RUN, card: CARD });
  assert.ok(interruptId);
  const failed = await f.redeem({ ...RESUME, interruptId });
  assert.equal(typeof failed === "object" && failed.kind, "answer-failed");
  const errorId = (failed as { errorId?: string }).errorId;
  assert.match(String(errorId), /^ERR-7E57-/);
  assert.equal(JSON.stringify(failed).includes("private daemon detail"), false);
  assert.equal(f.incidents.entries[0]?.meta?.errorId, errorId);
  assert.equal(await f.redeem({ ...RESUME, interruptId }), "expired");
  assert.equal(f.answers.length, 1);
  assert.deepEqual(f.deadlines(), []);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["Could not deliver the approval answer", "Error"]]);
});
