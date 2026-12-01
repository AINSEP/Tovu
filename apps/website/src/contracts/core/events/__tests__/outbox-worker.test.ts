import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { computeDomainOutboxBackoffMs as computeOutboxBackoffMs } from "@jini-ai/infra/events/domain-outbox";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { MAX_OUTBOX_ATTEMPTS } from "@jini-ai/infra/events/outbox";
import { processOutbox } from "../outbox-worker.js";
import { DEFAULT_OUTBOX_CLAIM_LEASE_MS, DEFAULT_OUTBOX_DELIVERY_TIMEOUT_MS } from "@jini-ai/infra/events/outbox";

/** Copied from `outbox-drainer.test.ts:20-37` — never import test-only helpers across test files. */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(5);
  }
  return predicate();
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Fails every publish with a distinct, countable message — used by the backoff/cap tests below. */
function alwaysFailingBus(onPublish?: () => void): InMemoryEventBus {
  const bus = new InMemoryEventBus();
  void bus.subscribe({ eventName: "fail.event", handler: async () => {
    onPublish?.();
    throw new Error("handler failed to execute");
  } });
  return bus;
}

test("processOutbox publishes pending events and marks delivered", async () => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const clock = { nowMs: () => Date.parse("2026-02-21T00:00:00.000Z") };

  let handled = 0;
  await bus.subscribe({ eventName: "demo.event", handler: async () => {
    handled += 1;
  } });

  await outbox.enqueue({
    id: "evt-1",
    name: "demo.event",
    occurredAt: "2026-02-21T00:00:00.000Z",
    workspaceId: "workspace-1",
    payload: { ok: true },
  });

  const processed = await processOutbox({ outbox, bus, clock });
  assert.equal(processed, 1);
  assert.equal(handled, 1);
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" }), []);
});

test("processOutbox respects optional batchSize", async () => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const clock = { nowMs: () => Date.parse("2026-02-21T00:00:00.000Z") };

  await outbox.enqueue({
    id: "evt-1",
    name: "demo.event",
    occurredAt: "2026-02-21T00:00:00.000Z",
    workspaceId: "workspace-1",
    payload: { n: 1 },
  });
  await outbox.enqueue({
    id: "evt-2",
    name: "demo.event",
    occurredAt: "2026-02-21T00:00:00.000Z",
    workspaceId: "workspace-1",
    payload: { n: 2 },
  });

  const processed = await processOutbox({ outbox, bus, clock }, { batchSize: 1 });
  assert.equal(processed, 1);
});

test("processOutbox catches Error during publish and marks row failed", async () => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const clock = { nowMs: () => Date.parse("2026-02-21T12:00:00.000Z") };

  await bus.subscribe({ eventName: "fail.event", handler: async () => {
    throw new Error("handler failed to execute");
  } });

  await outbox.enqueue({
    id: "evt-fail",
    name: "fail.event",
    occurredAt: "2026-02-21T00:00:00.000Z",
    workspaceId: "workspace-1",
    payload: {},
  });

  const processed = await processOutbox({ outbox, bus, clock });
  assert.equal(processed, 1);

  // Failed rows become eligible only after backoff; exhausted rows stay unclaimable even decades later.
  const immediateReclaim = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-21T12:00:00.000Z" });
  assert.equal(immediateReclaim.length, 0);

  // A day later (comfortably past MAX_BACKOFF_STEP_MS) it is eligible again, with the error and
  // id preserved — this is a retryable backoff, not a permanent exclusion.
  const pendingAgain = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-22T12:00:00.000Z" });
  assert.equal(pendingAgain.length, 1);
  assert.equal(pendingAgain[0].id, "evt-fail");
  // lastError is the fixed class label, never the message: the Jini worker records describeErrorForLog (infra outbox/worker.ts, bc545d4d); the original goes to the logger.
  assert.equal(pendingAgain[0].lastError, "Error");
});

test("processOutbox catches non-Error during publish and marks row failed with fallback message", async () => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  await bus.subscribe({ eventName: "str.event", handler: async () => { throw "literal string error"; } });
  const clock = { nowMs: () => Date.parse("2026-02-21T12:00:00.000Z") };

  await outbox.enqueue({
    id: "evt-str-fail",
    name: "str.event",
    occurredAt: "2026-02-21T00:00:00.000Z",
    workspaceId: "workspace-1",
    payload: {},
  });

  const processed = await processOutbox({ outbox, bus, clock });
  assert.equal(processed, 1);

  // Same immediate-reclaim proof as the Error-path test above, for the fallback-message branch.
  const immediateReclaim = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-21T12:00:00.000Z" });
  assert.equal(immediateReclaim.length, 0);

  const pendingAgain = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-22T12:00:00.000Z" });
  assert.equal(pendingAgain.length, 1);
  // A non-Error throw is recorded as its typeof, not a fabricated message (same contract).
  assert.equal(pendingAgain[0].lastError, "string");
});

test("processOutbox returns 0 when outbox has no pending records", async () => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const clock = { nowMs: () => Date.parse("2026-02-21T00:00:00.000Z") };

  const processed = await processOutbox({ outbox, bus, clock });
  assert.equal(processed, 0);
});

test("processOutbox schedules the exact deterministic backoff delay for a first failure", async () => {
  const outbox = new InMemoryOutbox();
  const startIso = "2026-02-21T12:00:00.000Z";
  const bus = alwaysFailingBus();
  const clock = { nowMs: () => Date.parse(startIso) };

  await outbox.enqueue({
    id: "evt-fail",
    name: "fail.event",
    occurredAt: startIso,
    workspaceId: "workspace-1",
    payload: {},
  });

  // random: () => 0 pins the jitter to its lower bound so the resulting nextAttemptAt is an exact,
  // reproducible value rather than "some time later" — asserting the concrete delay, not just that
  // one exists.
  await processOutbox({ outbox, bus, clock }, { random: () => 0 });

  const expectedDelayMs = 15_000;
  const expectedNextAttemptAt = new Date(Date.parse(startIso) + expectedDelayMs).toISOString();

  const justBefore = new Date(Date.parse(expectedNextAttemptAt) - 1).toISOString();
  assert.equal((await outbox.claimPending({ batchSize: 10, nowIso: justBefore })).length, 0, "must not be eligible one ms early");

  const claimedAtBackoff = await outbox.claimPending({ batchSize: 10, nowIso: expectedNextAttemptAt });
  assert.equal(claimedAtBackoff.length, 1);
  assert.equal(claimedAtBackoff[0].nextAttemptAt, expectedNextAttemptAt);
});

test("MAX_OUTBOX_ATTEMPTS is a positive, finite cap (2026-09-06 fix)", () => {
  assert.equal(MAX_OUTBOX_ATTEMPTS, 6);
});

test("the claim lease outlasts a full default batch whose every delivery runs to the delivery timeout (2026-09-14)", async () => {
  let claimedBatchSize = 0;
  const outbox = new InMemoryOutbox();
  await processOutbox({
    outbox: {
      enqueue: outbox.enqueue.bind(outbox),
      markDelivered: outbox.markDelivered.bind(outbox),
      markFailed: outbox.markFailed.bind(outbox),
      claimPending: async ({ batchSize }) => { claimedBatchSize = batchSize; return []; },
    },
    bus: new InMemoryEventBus(),
    clock: { nowMs: () => Date.parse("2026-02-21T00:00:00.000Z") },
  });
  assert.ok(claimedBatchSize > 0);
  assert.equal(DEFAULT_OUTBOX_DELIVERY_TIMEOUT_MS, 60_000);
  assert.equal(DEFAULT_OUTBOX_CLAIM_LEASE_MS, 30 * 60_000);
  assert.ok(DEFAULT_OUTBOX_CLAIM_LEASE_MS > claimedBatchSize * DEFAULT_OUTBOX_DELIVERY_TIMEOUT_MS);
});

test("computeOutboxBackoffMs stays within [half, full] of the exponential step and respects the cap", () => {
  const lower = computeOutboxBackoffMs({ attempts: 1 }, { random: () => 0 });
  const upper = computeOutboxBackoffMs({ attempts: 1 }, { random: () => 1 });
  assert.ok(lower > 0);
  assert.ok(upper > lower);
  for (const [index, step] of [30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000].entries()) {
    assert.equal(computeOutboxBackoffMs({ attempts: index + 1 }, { random: () => 0 }), step / 2);
    assert.equal(computeOutboxBackoffMs({ attempts: index + 1 }, { random: () => 0.5 }), step * 0.75);
    assert.equal(computeOutboxBackoffMs({ attempts: index + 1 }, { random: () => 1 }), step);
  }

  // At a high attempt count the exponential step is clamped, so the lower/upper bounds stop
  // growing — proves the cap is real, not just a large-but-still-exponential number. With
  // BASE_BACKOFF_MS=30s and MAX_BACKOFF_STEP_MS=30min, the step first hits the cap at attempts=7
  // (30s * 2^6 = 960s < 1800s cap is attempts=6 still uncapped; attempts=7 -> 1920s, clamped).
  const cappedLower = computeOutboxBackoffMs({ attempts: 20 }, { random: () => 0 });
  const cappedUpper = computeOutboxBackoffMs({ attempts: 20 }, { random: () => 1 });
  assert.equal(cappedLower, 900_000);
  assert.equal(cappedLower, computeOutboxBackoffMs({ attempts: 7 }, { random: () => 0 }));
  assert.equal(cappedUpper, 1_800_000);
  assert.equal(cappedUpper, computeOutboxBackoffMs({ attempts: 7 }, { random: () => 1 }));
});

test("processOutbox stops retrying and permanently excludes a row once MAX_OUTBOX_ATTEMPTS is reached", async () => {
  const outbox = new InMemoryOutbox();
  let currentIso = "2026-02-21T00:00:00.000Z";
  let attemptsMade = 0;
  const bus = alwaysFailingBus(() => {
    attemptsMade += 1;
  });
  const clock = { nowMs: () => Date.parse(currentIso) };

  await outbox.enqueue({
    id: "evt-fail",
    name: "fail.event",
    occurredAt: currentIso,
    workspaceId: "workspace-1",
    payload: {},
  });

  // Advance the clock by 2 days between rounds -- comfortably past MAX_BACKOFF_STEP_MS (30
  // minutes) regardless of jitter, so every round that still has retry budget reclaims the row.
  // Loop a couple of rounds past the cap to prove attempts genuinely STOP, not merely slow down.
  for (let round = 0; round < MAX_OUTBOX_ATTEMPTS + 2; round++) {
    await processOutbox({ outbox, bus, clock });
    currentIso = new Date(Date.parse(currentIso) + 2 * 24 * 60 * 60 * 1000).toISOString();
  }

  assert.equal(attemptsMade, MAX_OUTBOX_ATTEMPTS, "the handler must be invoked exactly the cap's worth of times, no more");

  // Even decades in the future, an exhausted row must never be claimed again.
  const farFuture = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
  assert.equal(farFuture.length, 0);
});


// ---------------------------------------------------------------------------
// Retry time must be measured from the FAILURE, not from the
// instant the batch was claimed. Every other test in this file holds the clock fixed for the whole
// call, which cannot tell the two apart; this one advances it while delivery is in flight.
// ---------------------------------------------------------------------------

test("processOutbox schedules the retry from the failure instant — a slow batch never leaves nextAttemptAt in the past", async () => {
  const outbox = new InMemoryOutbox();
  await outbox.enqueue({
    id: "evt-slow",
    name: "fail.event",
    occurredAt: "2026-02-21T12:00:00.000Z",
    workspaceId: "workspace-1",
    payload: {},
  });

  // The clock advances by an hour between `claimPending` and the failure being recorded — far more
  // than the ~15s minimum backoff, so a retry anchored to the batch's own start instant lands
  // BEFORE the row is even marked, and the next tick re-claims it with no backoff at all.
  const instants = ["2026-02-21T12:00:00.000Z", "2026-02-21T13:00:00.000Z"];
  let read = 0;
  const clock = { nowMs: () => Date.parse(instants[Math.min(read++, instants.length - 1)]!) };
  await processOutbox({ outbox, bus: alwaysFailingBus(), clock }, { random: () => 0 });

  const dueImmediately = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-21T13:00:00.000Z" });
  assert.equal(dueImmediately.length, 0, "a just-failed row must not be immediately due again");

  const dueAfterBackoff = await outbox.claimPending({ batchSize: 10, nowIso: "2026-02-21T13:01:00.000Z" });
  assert.equal(dueAfterBackoff.length, 1, "and it must become due once the backoff measured from the failure elapses");
});

// ---------------------------------------------------------------------------
// An expired claim lease makes a `processing` row claimable again. A row whose
// claimer keeps dying (a handler that crashes the process, say) must not be reclaimed forever: past
// MAX_OUTBOX_ATTEMPTS claims it is sealed as "failed" without running its handlers again.
// ---------------------------------------------------------------------------

test("processOutbox seals a row claimed past MAX_OUTBOX_ATTEMPTS without publishing it and still delivers a fresh row", async () => {
  const leaseMs = 60_000;
  const outbox = new InMemoryOutbox({ claimLeaseMs: leaseMs });
  const startIso = "2026-02-21T00:00:00.000Z";
  await outbox.enqueue({ id: "evt-crasher", name: "crash.event", occurredAt: startIso, workspaceId: "workspace-1", payload: {} });

  // MAX_OUTBOX_ATTEMPTS claimers each die mid-delivery: every claim expires without an outcome.
  let nowMs = Date.parse(startIso);
  for (let claim = 1; claim <= MAX_OUTBOX_ATTEMPTS; claim++) {
    const [row] = await outbox.claimPending({ batchSize: 10, nowIso: new Date(nowMs).toISOString() });
    assert.ok(row, `claim #${claim} must return the stranded row`);
    assert.equal(row.attempts, claim, `claim #${claim} must reclaim the stranded row`);
    nowMs += leaseMs;
  }

  let published = 0;
  const bus = new InMemoryEventBus();
  await bus.subscribe({ eventName: "crash.event", handler: async () => {
    published += 1;
  } });
  const failures: Array<[string, string, string, string]> = [];
  const recordingOutbox = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: outbox.markDelivered.bind(outbox),
    markFailed: async ({ id, error, nextAttemptAt, nextStatus }: { id: string; error: string; nextAttemptAt: string; nextStatus: "pending" | "failed" }) => {
      failures.push([id, error, nextAttemptAt, nextStatus]);
      return outbox.markFailed({ id: id, error: error, nextAttemptAt: nextAttemptAt, nextStatus: nextStatus });
    },
  };
  const sealIso = new Date(nowMs).toISOString();

  const processed = await processOutbox({ outbox: recordingOutbox, bus, clock: { nowMs: () => Date.parse(sealIso) } });

  assert.equal(processed, 1);
  assert.equal(published, 0, "a row that already had its full attempt budget must not run its handlers again");
  assert.deepEqual(failures, [
    ["evt-crasher", `claimed ${MAX_OUTBOX_ATTEMPTS + 1} times; the last claim expired with no recorded outcome (its claimer likely died mid-delivery)`, sealIso, "failed"],
  ]);
  assert.equal((await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" })).length, 0);
  await outbox.enqueue({ id: "evt-fresh", name: "crash.event", occurredAt: sealIso, workspaceId: "workspace-1", payload: {} });
  assert.equal(await processOutbox({ outbox: recordingOutbox, bus, clock: { nowMs: () => Date.parse(sealIso) } }), 1);
  assert.equal(published, 1, "sealing one exhausted row must not disable delivery of fresh rows");
  assert.equal(failures.length, 1, "the fresh row must succeed rather than inherit the exhausted row's failure");
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" }), []);
});

// ---------------------------------------------------------------------------
// A handler that never settles must not stall processOutbox, and with it the
// background drainer and every inline route drain. Each delivery gets a bounded time; one that runs
// out is recorded as a retryable failure and is never marked delivered.
// ---------------------------------------------------------------------------

test("processOutbox gives up on a delivery whose handler never settles, records the timeout and defers its retry to the claim-lease horizon, and delivers the row behind it", async (t) => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  let releaseStuckHandler!: () => void;
  const stuck = new Promise<void>((resolve) => {
    releaseStuckHandler = resolve;
  });
  t.after(() => releaseStuckHandler());
  const handled: string[] = [];
  await bus.subscribe({ eventName: "stuck.event", handler: () => stuck });
  await bus.subscribe({ eventName: "ok.event", handler: async (event) => {
    handled.push(event.id);
  } });
  const nowIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-stuck", name: "stuck.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });
  await outbox.enqueue({ id: "evt-ok", name: "ok.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });
  const delivered: string[] = [];
  const failures: Array<[string, string, string, string]> = [];
  const recordingOutbox = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: async ({ id }: { id: string }) => {
      delivered.push(id);
      return outbox.markDelivered({ id: id });
    },
    markFailed: async ({ id, error, nextAttemptAt, nextStatus }: { id: string; error: string; nextAttemptAt: string; nextStatus: "pending" | "failed" }) => {
      failures.push([id, error, nextAttemptAt, nextStatus]);
      return outbox.markFailed({ id: id, error: error, nextAttemptAt: nextAttemptAt, nextStatus: nextStatus });
    },
  };
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<"stalled">((resolve) => {
    stallTimer = setTimeout(resolve, 2_000, "stalled");
  });
  t.after(() => clearTimeout(stallTimer));

  const outcome = await Promise.race([
    processOutbox({ outbox: recordingOutbox, bus, clock: { nowMs: () => Date.parse(nowIso) } }, { deliveryTimeoutMs: 20 }),
    stalled,
  ]);

  assert.equal(outcome, 2, "processOutbox stalled behind a handler that never settles");
  assert.deepEqual({ handled, delivered }, { handled: ["evt-ok"], delivered: ["evt-ok"] });
  const retryAt = new Date(Date.parse(nowIso) + DEFAULT_OUTBOX_CLAIM_LEASE_MS).toISOString();
  assert.deepEqual(failures, [
    ["evt-stuck", 'delivery of outbox event "stuck.event" (evt-stuck) timed out after 20ms', retryAt, "pending"],
  ]);
});

// ---------------------------------------------------------------------------
// An overrunning delivery must not be published again while its own handler is still
// running: the claim lease exists precisely to stop that (see this file's `DEFAULT_OUTBOX_CLAIM_LEASE_MS`
// doc). Timeout retries must respect that lease instead of using ordinary backoff.
// ---------------------------------------------------------------------------

test("an overrunning delivery is not published again while its handler still runs, and its late success marks the row delivered", async (t) => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const gate = deferred();
  t.after(() => gate.resolve());
  let runs = 0;
  await bus.subscribe({ eventName: "slow.event", handler: async () => {
    runs += 1;
    await gate.promise;
  } });
  const startIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-slow", name: "slow.event", occurredAt: startIso, workspaceId: "workspace-1", payload: {} });
  const delivered: string[] = [];
  const wrapped = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: async ({ id }: { id: string }) => {
      delivered.push(id);
      return outbox.markDelivered({ id: id });
    },
    markFailed: outbox.markFailed.bind(outbox),
  };

  const first = await processOutbox({ outbox: wrapped, bus, clock: { nowMs: () => Date.parse(startIso) } }, { deliveryTimeoutMs: 20 });
  assert.equal(first, 1);

  // 31s later: comfortably past the old ~15-30s backoff retry window, comfortably inside the new
  // 30-minute claim-lease horizon.
  const laterIso = new Date(Date.parse(startIso) + computeOutboxBackoffMs({ attempts: 1 }, { random: () => 1 }) + 1_000).toISOString();
  const again = await processOutbox({ outbox: wrapped, bus, clock: { nowMs: () => Date.parse(laterIso) } }, { deliveryTimeoutMs: 20 });
  assert.equal(again, 0, "the row must not be due again while its first handler is still running");
  assert.equal(runs, 1, "the handler was started again while its first run was still going");

  gate.resolve();
  assert.ok(await waitFor(() => delivered.length === 1), "the late success was never recorded");
  assert.deepEqual(delivered, ["evt-slow"]);
  assert.equal((await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" })).length, 0);
});

test("an overrunning delivery whose handler later rejects is recorded as a normal backed-off failure after the timeout record", async (t) => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const gate = deferred();
  t.after(() => gate.resolve());
  await bus.subscribe({ eventName: "late.event", handler: async () => {
    await gate.promise;
    throw new Error("late handler failure");
  } });
  const nowIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-late", name: "late.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });
  const failures: Array<[string, string, string, string]> = [];
  const wrapped = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: outbox.markDelivered.bind(outbox),
    markFailed: async ({ id, error, nextAttemptAt, nextStatus }: { id: string; error: string; nextAttemptAt: string; nextStatus: "pending" | "failed" }) => {
      failures.push([id, error, nextAttemptAt, nextStatus]);
      return outbox.markFailed({ id: id, error: error, nextAttemptAt: nextAttemptAt, nextStatus: nextStatus });
    },
  };

  await processOutbox({ outbox: wrapped, bus, clock: { nowMs: () => Date.parse(nowIso) } }, { deliveryTimeoutMs: 20, random: () => 0 });
  gate.resolve();
  assert.ok(await waitFor(() => failures.length === 2), "the late failure was never recorded");

  assert.deepEqual(failures, [
    ["evt-late", 'delivery of outbox event "late.event" (evt-late) timed out after 20ms', new Date(Date.parse(nowIso) + DEFAULT_OUTBOX_CLAIM_LEASE_MS).toISOString(), "pending"],
    ["evt-late", "Error", new Date(Date.parse(nowIso) + computeOutboxBackoffMs({ attempts: 1 }, { random: () => 0 })).toISOString(), "pending"],
  ]);
});

test("a publish that settles while the timeout is being recorded is still written last, so the row ends delivered", async (t) => {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const gate = deferred();
  t.after(() => gate.resolve());
  await bus.subscribe({ eventName: "slow.event", handler: async () => {
    await gate.promise;
  } });
  const nowIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-slow", name: "slow.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });
  const writes: string[] = [];
  const wrapped = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: async ({ id }: { id: string }) => {
      writes.push("delivered");
      return outbox.markDelivered({ id: id });
    },
    markFailed: async ({ id, error, nextAttemptAt, nextStatus }: { id: string; error: string; nextAttemptAt: string; nextStatus: "pending" | "failed" }) => {
      // Lets the handler finish (and the publish settle) while the timeout record is still in
      // flight, so a correct implementation must not attach the late recorder until AFTER this
      // write settles.
      gate.resolve();
      await sleep(30);
      writes.push("failed");
      return outbox.markFailed({ id: id, error: error, nextAttemptAt: nextAttemptAt, nextStatus: nextStatus });
    },
  };

  await processOutbox({ outbox: wrapped, bus, clock: { nowMs: () => Date.parse(nowIso) } }, { deliveryTimeoutMs: 20 });
  assert.ok(await waitFor(() => writes.length === 2), "the late delivered write was never recorded");

  assert.deepEqual(writes, ["failed", "delivered"]);
  assert.equal((await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" })).length, 0);
});

/** A successful timeout record followed by failing late writes, without faulting the publish itself. */
async function lateRecorderFailure({ t }: { t: TestContext }, _optional = {}) {
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const gate = deferred();
  t.after(() => gate.resolve());
  await bus.subscribe({ eventName: "late.event", handler: async () => {
    await gate.promise;
  } });
  const nowIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-late", name: "late.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });
  let markFailedCalls = 0;
  const wrapped = {
    enqueue: outbox.enqueue.bind(outbox),
    claimPending: outbox.claimPending.bind(outbox),
    markDelivered: async () => {
      throw new Error("db locked");
    },
    markFailed: async ({ id, error, nextAttemptAt, nextStatus }: { id: string; error: string; nextAttemptAt: string; nextStatus: "pending" | "failed" }) => {
      markFailedCalls += 1;
      // The first call is the timeout record itself, which must succeed so the drain is never
      // stalled. Only the LATE write (after the handler settles) is made to fail here.
      if (markFailedCalls === 1) return outbox.markFailed({ id: id, error: error, nextAttemptAt: nextAttemptAt, nextStatus: nextStatus });
      throw new Error("db locked");
    },
  };

  return { wrapped, bus, gate, nowIso };
}

test("a late outcome that cannot be recorded is reported, not thrown as an unhandled rejection", async (t) => {
  const unhandled: unknown[] = [];
  const onUnhandled = unhandled.push.bind(unhandled);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => {
    process.off("unhandledRejection", onUnhandled);
  });
  const errors = t.mock.method(console, "error", () => {});

  const { wrapped, bus, gate, nowIso } = await lateRecorderFailure({ t });

  await processOutbox({ outbox: wrapped, bus, clock: { nowMs: () => Date.parse(nowIso) } }, { deliveryTimeoutMs: 20 });
  gate.resolve();
  const lateLine = '[outbox-worker] could not record the late outcome of outbox event "late.event" (evt-late)';
  // A failed markDelivered logs its delivery failure before the late recorder also fails.
  const lateReports = () => errors.mock.calls.filter(call => call.arguments[0] === lateLine);
  assert.ok(await waitFor(() => lateReports().length === 1), "the unrecordable late outcome was never reported");

  assert.deepEqual(unhandled, []);
  assert.equal(lateReports().length, 1);
  assert.equal(lateReports()[0].arguments[0], lateLine);
  assert.equal(lateReports()[0].arguments.at(-1), "Error");
  assert.equal(errors.mock.callCount(), 2);
  assert.equal(errors.mock.calls[0].arguments[0], '[outbox-worker] delivery of outbox event "late.event" failed');
  assert.equal(errors.mock.calls[1].arguments[0], lateLine);
});

test("a handler that rejects after its delivery timed out surfaces no unhandled rejection", async (t) => {
  const unhandled: unknown[] = [];
  const onUnhandled = unhandled.push.bind(unhandled);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => {
    process.off("unhandledRejection", onUnhandled);
  });
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  await bus.subscribe({ eventName: "late.event", handler: () =>
      new Promise<void>((_resolve, reject) => {
        setTimeout(() => reject(new Error("late handler failure")), 40);
      }) }
  );
  const nowIso = "2026-02-21T12:00:00.000Z";
  await outbox.enqueue({ id: "evt-late", name: "late.event", occurredAt: nowIso, workspaceId: "workspace-1", payload: {} });

  await processOutbox({ outbox, bus, clock: { nowMs: () => Date.parse(nowIso) } }, { deliveryTimeoutMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 80));

  assert.deepEqual(unhandled, []);
});
