import "../../../site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { type FormDeliveryPlan, planFormDeliveries } from "@jini-ai/cms/forms";
import type { FormDeliveryBinding } from "@jini-ai/core/contracts/site/cms-forms";
import { describeEachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { schemaErasedKernel, type ContentKernel } from "../../content-kernel.js";
import { SqlFormPullLeaseRepo, type SqlFormDeliveryRepo } from "@jini-ai/cms/forms/sql";
import { createSiteFormDeliveryRepo } from "#src/platform/db/repos/form-delivery-binding";
import { outboxOn } from "#src/platform/db/__tests__/events-adapters";
import { outboxEventValues } from "@jini-ai/db/events";
import { composeTrashStores } from "#src/server/runtime/composition/site-deps/trash-stores";
import { readOutboxTraceParent, withoutOutboxTraceParent } from "#src/contracts/core/events/outbox-trace-parent";

/**
 * @file Security pins for form delivery persistence (migration 0019) on SQLite and PGlite:
 * workspace isolation of plans, status reads and pull leases; status reads expose only
 * allowlisted error codes; a pull lease can only be released by the token that holds it.
 * Plan-once/replay/child-job behaviour is proven by the delivery vertical slice, not here.
 */

const T0 = "2026-10-20T12:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

function binding(bindingId: string): FormDeliveryBinding {
  return { bindingId, adapterId: `adapter-${bindingId}`, connectionRef: `conn-${bindingId}`, enabled: true, config: {} };
}

/**
 * A real plan from the Jini planner, so the stored rows have the shape production writes. Job ids
 * are `<workspace>-job-<n>` for submission `s1` and `<workspace>-<submission>-job-<n>` otherwise;
 * `nowIso` is the jobs' created time (the order `recentUnfinished` lists them in).
 */
function plan(
  make: { repo: SqlFormDeliveryRepo }, workspaceId: string, bindingIds: readonly string[],
  optional: { submissionId?: string; nowIso?: string } = {},
): Promise<FormDeliveryPlan> {
  const { submissionId = "s1", nowIso = T0 } = optional;
  const prefix = submissionId === "s1" ? workspaceId : `${workspaceId}-${submissionId}`;
  let next = 0;
  return planFormDeliveries({
    workspaceId, submissionId, formId: `form-${workspaceId}`,
    deps: {
      plans: make.repo,
      bindings: async () => bindingIds.map(binding),
      snapshot: async () => ({ form: { slug: "contact", fields: [{ name: "email", required: true }] },
        submission: { id: submissionId, answers: { email: "a@example.com" }, submittedAt: nowIso } }),
      newId: () => `${prefix}-job-${(next += 1)}`,
      nowIso: () => nowIso,
    },
  });
}

/** Queued payloads from the old writer remain supported and must still be scrubbed on purge. */
async function legacyPlan(ctx: { repo: SqlFormDeliveryRepo; kernel: ContentKernel }, workspaceId: string, bindingIds: readonly string[]) {
  const result = await plan(ctx, workspaceId, bindingIds);
  for (const job of result.jobs) {
    if (!("submissionRef" in job.payload)) throw new Error("expected reference job from current planner");
    const { binding, form, idempotencyKey } = job.payload;
    const event = { ...job, payload: { binding, idempotencyKey, snapshot: { form,
      submission: { id: "s1", answers: { email: "a@example.com" }, submittedAt: T0 } } } };
    await ctx.kernel.run(db => db.updateTable("outbox_events").set({ event_json: JSON.stringify(event) }).where("id", "=", job.id).execute());
  }
}

describeEachDialect(
  "form delivery repo security",
  {
    tables: ["form_delivery_plans", "form_delivery_jobs", "form_receiver_pulls", "outbox_events"],
    make: (kernel: ContentKernel) => ({ kernel, repo: createSiteFormDeliveryRepo({ kernel }), leases: new SqlFormPullLeaseRepo({ kernel: schemaErasedKernel({ store: kernel }), table: "form_receiver_pulls" }), outbox: outboxOn({ kernel }) }),
  },
  (make) => {
    test("composed delivery jobs persist each producer's current trace parent atomically with the plan", async () => {
      const ctx = make();
      const first = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
      const second = "00-11111111111111111111111111111111-2222222222222222-01";
      let parent: string | undefined = first;
      const { formDeliveryRepo: repo } = composeTrashStores({ kernel: ctx.kernel, workspaceId: "wa", outbox: ctx.outbox,
        clock: { nowIso: () => T0, nowMs: () => Date.parse(T0) }, idGen: { newId: () => "unused" } },
      { activeTraceparent: () => parent });
      const a = await plan({ repo }, "wa", ["b1", "b2"]);
      parent = second;
      const b = await plan({ repo }, "wa", ["b1"], { submissionId: "s2" });
      parent = undefined;
      const c = await plan({ repo }, "wa", ["b1"], { submissionId: "s3" });
      for (const [result, expected] of [[a, first], [b, second], [c, undefined]] as const) {
        for (const job of result.jobs) {
          const row = await ctx.kernel.run(db => db.selectFrom("outbox_events").select("event_json").where("id", "=", job.id).executeTakeFirstOrThrow());
          const stored = JSON.parse(row.event_json) as typeof job;
          assert.equal(readOutboxTraceParent({ event: stored }), expected);
          assert.deepEqual(withoutOutboxTraceParent({ event: stored }), job);
          assert.equal(readOutboxTraceParent({ event: job }), undefined, "the persisted plan remains transport-free");
        }
      }
      parent = first;
      await assert.rejects(plan({ repo }, "wa", ["b1", "b1"], { submissionId: "rollback" }));
      assert.deepEqual(await repo.forSubmission({ workspaceId: "wa", submissionId: "rollback" }), []);
      assert.equal((await ctx.kernel.run(db => db.selectFrom("outbox_events").select("id").execute())).length, 4);
    });

    test("reference jobs store no answers, replay unchanged and stop after purge", async () => {
      const ctx = make();
      const first = await plan(ctx, "wa", ["b1", "b2"]);
      await plan(ctx, "wb", ["b3"]);
      const rows = () => ctx.kernel.run(db => db.selectFrom("outbox_events").select(["id", "event_json", "status", "last_error"]).orderBy("id").execute());
      const before = await rows();
      assert.ok(!JSON.stringify(before).includes("a@example.com"));
      assert.ok(!JSON.stringify(before).includes("answers"));
      assert.deepEqual(await ctx.repo.once({ workspaceId: "wa", submissionId: "s1", build: async () => { throw new Error("must reuse"); } }), first);
      await ctx.repo.scrubPurged({ workspaceId: "wa", purged: { submissionId: "s1" } });
      const after = await rows();
      assert.deepEqual(after.filter(row => row.id.startsWith("wa")).map(row => [row.status, row.last_error]), [["failed", "delivery-failed"], ["failed", "delivery-failed"]]);
      assert.deepEqual(after.map(row => row.event_json), before.map(row => row.event_json));
      assert.deepEqual(after.find(row => row.id.startsWith("wb")), before.find(row => row.id.startsWith("wb")));
    });

    test("notification summary isolates workspace and submission and returns counts only", async () => {
      const ctx = make();
      for (const [id, workspaceId] of [['forms:notify:s1:a@example.com', 'wa'], ['forms:notify:s10:a@example.com', 'wa'], ['forms:notify:s1:b@example.com', 'wb']]) {
        await ctx.outbox.enqueue({ id, name: 'form.notification.deliver', workspaceId, aggregateId: 's1', occurredAt: T0, payload: { private: 'never exposed' } });
      }
      await ctx.kernel.run(db => db.updateTable('outbox_events').set({ status: 'failed', last_error: 'provider echoed secret' }).where('id', '=', 'forms:notify:s1:a@example.com').execute());
      assert.deepEqual(await ctx.repo.notificationSummary({ workspaceId: 'wa', submissionId: 's1' }), { failed: 1, pending: 0 });
      assert.deepEqual(await ctx.repo.notificationSummary({ workspaceId: 'wb', submissionId: 's1' }), { failed: 0, pending: 1 });
    });

    test("a plan for workspace B never returns or reuses workspace A's plan for the same submission id", async () => {
      const ctx = make();
      const a = await plan(ctx, "wa", ["b1"]);
      const b = await plan(ctx, "wb", ["b2", "b3"]);
      assert.equal(b.workspaceId, "wb");
      assert.deepEqual(b.jobs.map(job => [job.id, job.workspaceId]), [["wb-job-1", "wb"], ["wb-job-2", "wb"]]);
      const replayA = await ctx.repo.once({ workspaceId: "wa", submissionId: "s1", build: () => Promise.reject(new Error("must not rebuild")) });
      assert.deepEqual(replayA, a, "workspace A still reads its own stored plan");
    });

    /** Each job row of `workspaceId`: id, outbox status, last error and the frozen answers. */
    const jobRows = async (ctx: { kernel: ContentKernel }, workspaceId: string) =>
      (await ctx.kernel.run(db => db.selectFrom("outbox_events").select(["id", "status", "last_error", "event_json"]).where("workspace_id", "=", workspaceId).orderBy("id").execute()))
        .map(row => [row.id, row.status, row.last_error, (JSON.parse(row.event_json) as { payload: { snapshot: { submission: { answers: unknown } } } }).payload.snapshot.submission.answers]);

    test("a purged submission's jobs lose their answers and the unfinished ones fail, in its own workspace only", async () => {
      const ctx = make();
      await legacyPlan(ctx, "wa", ["b1", "b2"]);
      await legacyPlan(ctx, "wb", ["b3"]);
      await ctx.outbox.markDelivered({ id: "wa-job-1" });
      await ctx.repo.scrubPurged({ workspaceId: "wa", purged: { submissionId: "s1" } });
      assert.deepEqual(await jobRows(ctx, "wa"), [["wa-job-1", "delivered", null, {}], ["wa-job-2", "failed", "delivery-failed", {}]]);
      assert.deepEqual(await jobRows(ctx, "wb"), [["wb-job-1", "pending", null, { email: "a@example.com" }]], "the same submission id in another workspace is untouched");
    });

    // F9C: the outbox used to settle a row by id alone, so the outcome of an attempt that was in flight
    // when the purge failed the job set it back to pending, and the retry sent the blanked answers.
    test("a purge during an in-flight attempt is final: the attempt's retryable failure neither revives the job nor resends it", async () => {
      const ctx = make();
      await legacyPlan(ctx, "wa", ["b1"]);
      const [inFlight] = await ctx.outbox.claimPending({ batchSize: 10, nowIso: at(1) });
      await ctx.repo.scrubPurged({ workspaceId: "wa", purged: { submissionId: "s1" } });
      await ctx.outbox.markFailed({ id: inFlight.id, error: "rate-limited", nextAttemptAt: at(60_000), nextStatus: "pending" });
      assert.deepEqual(await jobRows(ctx, "wa"), [["wa-job-1", "failed", "delivery-failed", {}]]);
      assert.deepEqual(await ctx.outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" }), []);
    });

    test("a purge during an in-flight attempt is final: the attempt's success does not mark the purged job delivered", async () => {
      const ctx = make();
      await legacyPlan(ctx, "wa", ["b1"]);
      const [inFlight] = await ctx.outbox.claimPending({ batchSize: 10, nowIso: at(1) });
      await ctx.repo.scrubPurged({ workspaceId: "wa", purged: { submissionId: "s1" } });
      await ctx.outbox.markDelivered({ id: inFlight.id });
      assert.deepEqual(await jobRows(ctx, "wa"), [["wa-job-1", "failed", "delivery-failed", {}]]);
    });

    test("a purged form scrubs the jobs of every submission planned for it", async () => {
      const ctx = make();
      await legacyPlan(ctx, "wa", ["b1"]);
      await legacyPlan(ctx, "wb", ["b3"]);
      await ctx.repo.scrubPurged({ workspaceId: "wb", purged: { formId: "form-wb" } });
      assert.deepEqual(await jobRows(ctx, "wb"), [["wb-job-1", "failed", "delivery-failed", {}]]);
      assert.deepEqual(await jobRows(ctx, "wa"), [["wa-job-1", "pending", null, { email: "a@example.com" }]]);
    });

    test("status reads for workspace B list only workspace B's jobs", async () => {
      const ctx = make();
      await plan(ctx, "wa", ["b1"]);
      await plan(ctx, "wb", ["b2"]);
      const bySubmission = await ctx.repo.forSubmission({ workspaceId: "wb", submissionId: "s1" });
      assert.deepEqual(bySubmission, [{ bindingId: "b2", adapterId: "adapter-b2", formId: "form-wb", submissionId: "s1",
        status: "pending", attempts: 0, nextRetryAt: null, errorCode: null }]);
      assert.deepEqual((await ctx.repo.recentUnfinished({ workspaceId: "wb" })).map(row => row.bindingId), ["b2"]);
      assert.deepEqual(await ctx.repo.forSubmission({ workspaceId: "wc", submissionId: "s1" }), []);
    });

    test("a built plan or child job naming another workspace is refused and nothing is stored", async () => {
      const ctx = make();
      const foreign = await plan(ctx, "wa", ["b1"]);
      await assert.rejects(ctx.repo.once({ workspaceId: "wb", submissionId: "s1", build: async () => foreign }),
        /Form delivery plan refused: the built plan is for workspace wa, submission s1, not workspace wb, submission s1/);
      const smuggled = { ...foreign, workspaceId: "wb", jobs: foreign.jobs.map(job => ({ ...job, id: "smuggled" })) };
      await assert.rejects(ctx.repo.once({ workspaceId: "wb", submissionId: "s1", build: async () => smuggled }),
        /Form delivery plan refused: child job smuggled is for workspace wa, submission s1, not workspace wb, submission s1/);
      assert.deepEqual(await ctx.repo.forSubmission({ workspaceId: "wb", submissionId: "s1" }), []);
      const rebuilt = await plan(ctx, "wb", []);
      assert.deepEqual(rebuilt.jobs, [], "the refused attempts left no plan behind, so a correct build is stored");
    });

    test("a built plan or child job for another submission of the same workspace is refused", async () => {
      const ctx = make();
      const forS1 = await plan(ctx, "wa", ["b1"]);
      await assert.rejects(ctx.repo.once({ workspaceId: "wa", submissionId: "s2", build: async () => forS1 }),
        /Form delivery plan refused: the built plan is for workspace wa, submission s1, not workspace wa, submission s2/);
      const smuggled = { ...forS1, submissionId: "s2", jobs: forS1.jobs.map(job => ({ ...job, id: "smuggled" })) };
      await assert.rejects(ctx.repo.once({ workspaceId: "wa", submissionId: "s2", build: async () => smuggled }),
        /Form delivery plan refused: child job smuggled is for workspace wa, submission s1, not workspace wa, submission s2/);
      assert.deepEqual(await ctx.repo.forSubmission({ workspaceId: "wa", submissionId: "s2" }), []);
    });

    test("a per-submission status read lists only that submission's bindings, ordered by binding id", async () => {
      const ctx = make();
      await plan(ctx, "wa", ["b2", "b1"]);
      await plan(ctx, "wa", ["b3"], { submissionId: "s2" });
      assert.deepEqual((await ctx.repo.forSubmission({ workspaceId: "wa", submissionId: "s1" })).map(row => [row.submissionId, row.bindingId]),
        [["s1", "b1"], ["s1", "b2"]]);
    });

    test("the recent listing leaves out completed deliveries, lists the newest first and honours its limit", async () => {
      const ctx = make();
      await plan(ctx, "wa", ["b1", "b2"]);
      await plan(ctx, "wa", ["b3"], { submissionId: "s2", nowIso: at(1_000) });
      await ctx.outbox.markDelivered({ id: "wa-job-1" });
      assert.deepEqual((await ctx.repo.recentUnfinished({ workspaceId: "wa" })).map(row => row.bindingId), ["b3", "b2"]);
      assert.deepEqual((await ctx.repo.recentUnfinished({ workspaceId: "wa" }, { limit: 1 })).map(row => row.bindingId), ["b3"]);
    });

    test("the default recent limit returns the newest 50 of 51 jobs and an explicit limit returns two", async () => {
      const ctx = make();
      for (let index = 0; index < 51; index += 1) {
        await plan(ctx, "wa", [`b${index}`], { submissionId: `s${index}`, nowIso: at(index * 1_000) });
      }
      assert.deepEqual((await ctx.repo.recentUnfinished({ workspaceId: "wa" })).map(row => row.bindingId),
        Array.from({ length: 50 }, (_, index) => `b${50 - index}`));
      assert.deepEqual((await ctx.repo.recentUnfinished({ workspaceId: "wa" }, { limit: 2 })).map(row => row.bindingId), ["b50", "b49"]);
    });

    test("a duplicate binding with distinct job IDs rolls back the plan, job index and outbox", async () => {
      const ctx = make();
      await assert.rejects(plan(ctx, "wa", ["b1", "b1"]));
      assert.deepEqual(await ctx.kernel.run(db => db.selectFrom("form_delivery_plans").selectAll().execute()), []);
      assert.deepEqual(await ctx.kernel.run(db => db.selectFrom("form_delivery_jobs").selectAll().execute()), []);
      assert.deepEqual(await ctx.kernel.run(db => db.selectFrom("outbox_events").selectAll().execute()), []);
    });

    test("the injected outbox mapper receives planned jobs in order and supplies the stored rows", async () => {
      const ctx = make();
      const calls: Parameters<typeof outboxEventValues>[0][] = [];
      const nextAttemptAt = at(123_000);
      const repo = createSiteFormDeliveryRepo({ kernel: ctx.kernel }, { outboxRow: event => {
        calls.push(event);
        return { ...outboxEventValues(event), next_attempt_at: nextAttemptAt };
      } });
      const planned = await plan({ repo }, "wa", ["b2", "b1"]);
      assert.deepEqual(calls, planned.jobs);
      for (const job of planned.jobs) {
        const row = await ctx.kernel.run(db => db.selectFrom("outbox_events").select(["id", "next_attempt_at"]).where("id", "=", job.id).executeTakeFirstOrThrow());
        assert.deepEqual(row, { id: job.id, next_attempt_at: nextAttemptAt });
      }
    });

    test("a status read returns only an allowlisted error code, never the raw outbox error text", async () => {
      const ctx = make();
      await plan(ctx, "wa", ["b1"]);
      const [claimed] = await ctx.outbox.claimPending({ batchSize: 10, nowIso: at(1) });
      const leaked = "token " + "abc" + " leaked";
      await ctx.outbox.markFailed({ id: claimed.id, error: leaked, nextAttemptAt: at(60_000), nextStatus: "pending" });
      const [row] = await ctx.repo.forSubmission({ workspaceId: "wa", submissionId: "s1" });
      assert.deepEqual(row, { bindingId: "b1", adapterId: "adapter-b1", formId: "form-wa", submissionId: "s1",
        status: "retrying", attempts: 1, nextRetryAt: at(60_000), errorCode: "delivery-failed" });
      const [recent] = await ctx.repo.recentUnfinished({ workspaceId: "wa" });
      assert.equal(recent.errorCode, "delivery-failed");
      assert.doesNotMatch(JSON.stringify([row, recent]), /abc|a@example\.com/);
    });

    test("a lease held in workspace A neither blocks workspace B nor can be released by B's token", async () => {
      const { leases } = make();
      const claim = { receiverKey: "host:https://r.example", nowIso: T0, recentMs: 0, leaseMs: 60_000 };
      assert.deepEqual(await leases.claim({ ...claim, workspaceId: "wa", token: "ta" }), { claimed: true });
      assert.deepEqual(await leases.claim({ ...claim, workspaceId: "wb", token: "tb" }), { claimed: true });
      await leases.release({ workspaceId: "wb", receiverKey: claim.receiverKey, token: "ta" });
      assert.deepEqual(await leases.claim({ ...claim, workspaceId: "wa", token: "tc", nowIso: at(1) }), { claimed: false, reason: "already-running" });
    });

    test("release is fenced by token: a stale holder cannot clear a newer holder's lease", async () => {
      const { leases } = make();
      const key = { workspaceId: "wa", receiverKey: "host:https://r.example" };
      assert.deepEqual(await leases.claim({ ...key, token: "stale", nowIso: T0, recentMs: 0, leaseMs: 1_000 }), { claimed: true });
      assert.deepEqual(await leases.claim({ ...key, token: "newer", nowIso: at(2_000), recentMs: 0, leaseMs: 60_000 }), { claimed: true },
        "an expired lease is free again (crash recovery)");
      await leases.release({ ...key, token: "stale" });
      assert.deepEqual(await leases.claim({ ...key, token: "third", nowIso: at(2_001), recentMs: 0, leaseMs: 60_000 }), { claimed: false, reason: "already-running" });
      await leases.release({ ...key, token: "newer" });
      assert.deepEqual(await leases.claim({ ...key, token: "third", nowIso: at(2_002), recentMs: 0, leaseMs: 60_000 }), { claimed: true });
    });

    test("a claim says why it refused: a live lease is already-running, a recent start is recent", async () => {
      const { leases } = make();
      const key = { workspaceId: "wa", receiverKey: "host:https://r.example" };
      await leases.claim({ ...key, token: "t1", nowIso: T0, recentMs: 60_000, leaseMs: 30_000 });
      assert.deepEqual(await leases.claim({ ...key, token: "t2", nowIso: at(1), recentMs: 0, leaseMs: 30_000 }), { claimed: false, reason: "already-running" });
      await leases.release({ ...key, token: "t1" });
      assert.deepEqual(await leases.claim({ ...key, token: "t2", nowIso: at(59_999), recentMs: 60_000, leaseMs: 30_000 }), { claimed: false, reason: "recent" });
      assert.deepEqual(await leases.claim({ ...key, token: "t2", nowIso: at(59_999), recentMs: 0, leaseMs: 30_000 }), { claimed: true }, "manual bypasses recent");
    });

    test("a lease that would already be over (leaseMs <= 0) is refused before anything is stored", async () => {
      const { leases } = make();
      const key = { workspaceId: "wa", receiverKey: "host:https://r.example" };
      await assert.rejects(leases.claim({ ...key, token: "t1", nowIso: T0, recentMs: 0, leaseMs: 0 }),
        { name: "RangeError", message: "Form pull lease refused: nowIso must be an ISO time and leaseMs a positive finite number (got 0); pass the pull's bounded duration." });
      assert.deepEqual(await leases.claim({ ...key, token: "t2", nowIso: T0, recentMs: 60_000, leaseMs: 1_000 }), { claimed: true }, "no start was recorded");
    });

    test("a manual claim is not refused as recent when the clock moved back past the last start", async () => {
      const { leases } = make();
      const key = { workspaceId: "wa", receiverKey: "host:https://r.example" };
      await leases.claim({ ...key, token: "t1", nowIso: at(10_000), recentMs: 0, leaseMs: 1_000 });
      await leases.release({ ...key, token: "t1" });
      assert.deepEqual(await leases.claim({ ...key, token: "t2", nowIso: T0, recentMs: 0, leaseMs: 1_000 }), { claimed: true });
    });
  }
);
