import assert from "node:assert/strict";
import test from "node:test";
import { createAdminAgUiApprovals, type AnswerAdminExchange } from "../admin-ag-ui-approvals.js";

const CARD = { exchangeId: "exchange-73", toolId: "content_post_delete", message: "Move the draft to trash?" };
const RUN = { owner: "owner-4", threadId: "thread-2", runId: "segment-6", daemonRunId: "daemon-9" };
const RESUME = { owner: "owner-4", threadId: "thread-2", parentRunId: "segment-6", decision: "deny" as const };
const CHECKPOINT = { threadId: "thread-2", parentRunId: "segment-6", daemonRunId: "daemon-9" };

function fixture({ accepted = true }: { accepted?: boolean } = {}) {
  let now = 1_000;
  let id = 0;
  const timers = new Map<object, { at: number; callback: () => void }>();
  const answers: Parameters<AnswerAdminExchange>[0][] = [];
  const approvals = createAdminAgUiApprovals({
    nowMs: () => now,
    newInterruptId: () => `interrupt-${++id}`,
    scheduler: {
      schedule({ delayMs, callback }) {
        const key = {};
        timers.set(key, { at: now + delayMs, callback });
        return () => { timers.delete(key); };
      },
    },
    answerExchange: async (answer) => {
      answers.push(answer);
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
  return { ...approvals, redeem, advanceTo, answers, deadlines: () => [...timers.values()].map(timer => timer.at) };
}

test("the card's earlier deadline removes its checkpoint without answering the daemon", async () => {
  const f = fixture();
  assert.equal(f.parkAdminApproval({ ...RUN, cursor: "evt-17", card: { ...CARD, expiresAtMs: 1_250 } }), "interrupt-1");
  const key = { interruptId: "interrupt-1" };
  f.advanceTo(1_249);
  assert.deepEqual(f.deadlines(), [1_250]);
  assert.deepEqual(f.answers, []);
  f.advanceTo(1_250);
  assert.equal(await f.redeem({ ...RESUME, ...key }), "expired");
  assert.deepEqual(f.answers, []);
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
  assert.deepEqual(f.answers, []);
});

test("a daemon refusal consumes the approval, clears its timer and cannot be retried", async () => {
  const f = fixture({ accepted: false });
  const key = { interruptId: "interrupt-1" };
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), key.interruptId);
  assert.equal(await f.redeem({ ...RESUME, ...key }), "expired");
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

test("shutdown forgets every owner's checkpoint and cancels timers without answering the daemon", async () => {
  const f = fixture();
  assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), "interrupt-1");
  assert.equal(f.parkAdminApproval({ ...RUN, owner: "owner-5", card: CARD }), "interrupt-2");
  assert.deepEqual(f.deadlines(), [901_000, 901_000]);

  f.shutdownAdminApprovals();

  assert.deepEqual(f.deadlines(), []);
  assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-1" }), "expired");
  assert.equal(await f.redeem({ ...RESUME, owner: "owner-5", interruptId: "interrupt-2" }), "expired");
  assert.deepEqual(f.answers, []);
});

test("a distant card deadline cannot extend the fifteen-minute approval lifetime", async () => {
  const f = fixture();
  assert.equal(f.parkAdminApproval({ ...RUN, card: { ...CARD, expiresAtMs: 3_601_000 } }), "interrupt-1");
  f.advanceTo(900_999);
  assert.deepEqual(f.deadlines(), [901_000]);
  f.advanceTo(901_000);
  assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-1", decision: "allow" }), "expired");
  assert.deepEqual(f.deadlines(), []);
  assert.deepEqual(f.answers, []);
});

test("foreign owners and mismatched resume coordinates cannot answer a parked exchange", async () => {
  for (const mismatch of [{ owner: "other-owner" }, { threadId: "other-thread" }, { parentRunId: "other-run" }]) {
    const f = fixture();
    assert.equal(f.parkAdminApproval({ ...RUN, card: CARD }), "interrupt-1");
    assert.equal(await f.redeem({ ...RESUME, interruptId: "interrupt-1", ...mismatch }), "expired");
    assert.deepEqual(f.answers, []);
    f.shutdownAdminApprovals();
    assert.deepEqual(f.deadlines(), []);
  }
});
