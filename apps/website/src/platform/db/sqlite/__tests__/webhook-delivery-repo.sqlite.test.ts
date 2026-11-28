import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { openContentDb } from "../content-db.js";
import { InMemoryDeliveryEnvelopeStore, InMemoryWebhookDeliveryRepo, InMemoryWebhookSubscriptionRepo } from "@jini-ai/integrations/webhooks/site/repo.memory";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { processDueDeliveries } from "@jini-ai/integrations/webhooks/site/delivery";
import { TOVU_WEBHOOK_HEADERS } from "#src/features/webhooks/wire-headers";
import { createFixedSecretSigner } from "@jini-ai/integrations/webhooks/site/signing";
import { createSubscription } from "@jini-ai/integrations/webhooks/site/subscriptions";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { webhookDeliveriesOn } from "#src/platform/db/__tests__/webhook-adapters";
import { SqliteWebhookDeliveryRepo } from "../webhook-repo.sqlite.js";
import type { DeliveryEnvelopeStorePort as DeliveryEnvelopeStore, WebhookDeliveryRepoPort } from "@jini-ai/integrations/webhooks";
import type { HttpClientPort } from "#src/platform/http/ports";
import type { WebhookDeliveryRecord, WebhookEventEnvelope } from "@jini-ai/integrations/webhooks";

/**
 * @file Shared `WebhookDeliveryRepoPort` contract-test suite (ADR-PIPE-015 Phase 2 T021), incl.
 * the `payload_json` round-trip (GAP-12) and a restart-simulated fresh-repo-instance read —
 * proving `SqliteWebhookDeliveryRepo` persists across process boundaries, unlike the in-memory
 * adapter (whose "restart" test is necessarily a same-process no-op, included for parity only).
 * Relocated from `integrations/__tests__/repo.delivery.contract.test.ts` (2026-08-17,
 * architecture SCC cut) alongside the adapter it exercises.
 */

function makeDelivery(overrides: Partial<WebhookDeliveryRecord> = {}): WebhookDeliveryRecord {
  return {
    id: "delivery-1",
    workspaceId: "workspace-1",
    subscriptionId: "sub-1",
    eventId: "event-1",
    topic: "post.published",
    status: "pending",
    attempts: 0,
    nextAttemptAt: "2026-07-10T00:00:00.000Z",
    lastResponseStatus: null,
    lastError: null,
    signedWithVersion: null,
    createdAt: "2026-07-10T00:00:00.000Z",
    deliveredAt: null,
    deadAt: null,
    ...overrides,
  };
}

function makeEnvelope(overrides: Partial<WebhookEventEnvelope> = {}): WebhookEventEnvelope {
  return {
    deliveryId: "delivery-1",
    eventId: "event-1",
    topic: "post.published",
    workspaceId: "workspace-1",
    occurredAt: "2026-07-10T00:00:00.000Z",
    data: { entryId: "post-1", nested: { ok: true, count: 3 } },
    ...overrides,
  };
}

function runContractSuite(
  adapterName: string,
  makeRepo: () => WebhookDeliveryRepoPort & DeliveryEnvelopeStore
) {
  test(`[${adapterName}] enqueue + findById round-trips`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    const found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    assert.deepEqual(found, makeDelivery());
  });

  test(`[${adapterName}] enqueue is idempotent on (workspace_id, subscription_id, event_id)`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    // A second enqueue for the same (workspace, subscription, event) must not throw or duplicate.
    await repo.enqueue({ record: makeDelivery({ id: "delivery-duplicate" }) });

    const rows = await repo.listBySubscription({ workspaceId: "workspace-1", subscriptionId: "sub-1", limit: 10 });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows, [makeDelivery()]);
    assert.equal(await repo.findById({ workspaceId: "workspace-1", id: "delivery-duplicate" }), null);
  });

  test(`[${adapterName}] claimPending claims due rows, sets delivering, and increments attempts`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    const future = makeDelivery({ id: "delivery-future", eventId: "event-future", nextAttemptAt: "2099-01-01T00:00:00.000Z" });
    await repo.enqueue({ record: future });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: future.id }), future);
    assert.ok(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }));
    for (const status of ["delivering", "delivered", "dead"] as const) {
      await repo.enqueue({ record: makeDelivery({ id: `delivery-${status}`, eventId: `event-${status}`, status }) });
    }

    const claimed = await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:00:01.000Z" });
    assert.deepEqual(
      claimed.map((r) => r.id),
      ["delivery-1"]
    );
    assert.equal(claimed[0].status, "delivering");
    assert.equal(claimed[0].attempts, 1);
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery({ status: "delivering", attempts: 1 }));
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: future.id }), future);
    assert.deepEqual(await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:00:01.000Z" }), []);
  });

  test(`[${adapterName}] claimPending orders multiple due rows oldest-nextAttemptAt-first`, async () => {
    const repo = makeRepo();
    await repo.enqueue(
      { record: makeDelivery({
        id: "delivery-newer",
        eventId: "event-newer",
        nextAttemptAt: "2026-07-10T00:00:03.000Z",
      }) }
    );
    await repo.enqueue(
      { record: makeDelivery({
        id: "delivery-oldest",
        eventId: "event-oldest",
        nextAttemptAt: "2026-07-10T00:00:01.000Z",
      }) }
    );
    await repo.enqueue(
      { record: makeDelivery({
        id: "delivery-middle",
        eventId: "event-middle",
        nextAttemptAt: "2026-07-10T00:00:02.000Z",
      }) }
    );

    const claimed = await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:00:05.000Z" });

    assert.deepEqual(
      claimed.map((r) => r.id),
      ["delivery-oldest", "delivery-middle", "delivery-newer"],
      "rows must come back sorted by nextAttemptAt ascending regardless of insertion order"
    );
  });

  test(`[${adapterName}] claimPending respects batchSize and leaves the rest claimable`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    await repo.enqueue({ record: makeDelivery({ id: "delivery-2", eventId: "event-2", nextAttemptAt: "2026-07-10T00:00:01.000Z" }) });
    const input = { batchSize: 1, nowIso: "2026-07-10T00:00:02.000Z" };
    assert.deepEqual((await repo.claimPending(input)).map((row) => row.id), ["delivery-1"]);
    assert.deepEqual((await repo.claimPending(input)).map((row) => row.id), ["delivery-2"]);
    assert.deepEqual(await repo.claimPending(input), []);
  });

  test(`[${adapterName}] markDelivered and markFailed refuse another workspace's row`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    await repo.markDelivered({ workspaceId: "workspace-2", id: "delivery-1", responseStatus: 200, deliveredAtIso: "2026-07-10T00:05:00.000Z" });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery());
    await repo.markFailed({ workspaceId: "workspace-2", id: "delivery-1", error: "wrong workspace", responseStatus: 500, nextStatus: "dead", nextAttemptAt: "2026-07-10T00:10:00.000Z" }, { deadAtIso: "2026-07-10T00:11:00.000Z" });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery());
  });

  test(`[${adapterName}] markDelivered clears lastError and stamps deliveredAt`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery({ lastError: "prior failure" }) });
    await repo.markDelivered({
      workspaceId: "workspace-1",
      id: "delivery-1",
      responseStatus: 200,
      deliveredAtIso: "2026-07-10T00:05:00.000Z",
    });

    const found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    assert.equal(found?.status, "delivered");
    assert.equal(found?.lastResponseStatus, 200);
    assert.equal(found?.deliveredAt, "2026-07-10T00:05:00.000Z");
    assert.equal(found?.lastError, null);
  });

  test(`[${adapterName}] markFailed re-enters pending, or dead when nextStatus is dead`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });

    await repo.markFailed({
      workspaceId: "workspace-1",
      id: "delivery-1",
      error: "timeout",
      responseStatus: null,
      nextStatus: "failed",
      nextAttemptAt: "2026-07-10T00:10:00.000Z",
    });
    let found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    assert.equal(found?.status, "pending");
    assert.equal(found?.lastError, "timeout");
    assert.equal(found?.lastResponseStatus, null);
    assert.equal(found?.nextAttemptAt, "2026-07-10T00:10:00.000Z");
    assert.deepEqual(await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:09:59.999Z" }), []);
    assert.deepEqual((await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:10:00.000Z" })).map((row) => row.id), ["delivery-1"]);

    await repo.markFailed({ workspaceId: "workspace-1", id: "delivery-1", error: "exhausted", responseStatus: 500, nextStatus: "dead", nextAttemptAt: "2026-07-10T00:10:00.000Z" }, { deadAtIso: "2026-07-10T00:11:00.000Z" });
    found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    assert.equal(found?.status, "dead");
    assert.equal(found?.deadAt, "2026-07-10T00:11:00.000Z");
    assert.equal(found?.lastResponseStatus, 500);
    assert.equal(found?.nextAttemptAt, "2026-07-10T00:10:00.000Z");
  });

  test(`[${adapterName}] markFailed on a non-existent row is a silent no-op`, async () => {
    const repo = makeRepo();

    // Must not throw, and must not create a row -- nothing was enqueued for this id.
    await repo.markFailed({
      workspaceId: "workspace-1",
      id: "does-not-exist",
      error: "timeout",
      responseStatus: null,
      nextStatus: "failed",
      nextAttemptAt: "2026-07-10T00:10:00.000Z",
    });

    assert.equal(await repo.findById({ workspaceId: "workspace-1", id: "does-not-exist" }), null);
  });

  test(`[${adapterName}] marking dead WITHOUT deadAtIso keeps the row's existing deadAt rather than clearing it`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });

    // First: mark dead WITH deadAtIso, so the row has a real deadAt to test the fallback against.
    await repo.markFailed({ workspaceId: "workspace-1", id: "delivery-1", error: "first failure", responseStatus: 500, nextStatus: "dead", nextAttemptAt: "2026-07-10T00:10:00.000Z" }, { deadAtIso: "2026-07-10T00:11:00.000Z" });

    // Second: mark dead again, this time WITHOUT deadAtIso -- must fall back to the existing deadAt,
    // not overwrite it with undefined/null.
    await repo.markFailed({
      workspaceId: "workspace-1",
      id: "delivery-1",
      error: "second failure",
      responseStatus: 500,
      nextStatus: "dead",
      nextAttemptAt: "2026-07-10T00:20:00.000Z",
    });

    const found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    assert.equal(found?.status, "dead");
    assert.equal(found?.deadAt, "2026-07-10T00:11:00.000Z", "deadAt must carry over from the first mark-dead");
    assert.equal(found?.lastError, "second failure");
  });

  test(`[${adapterName}] listBySubscription scopes by workspace + subscription and respects limit`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery({ id: "d-1" }) });
    await repo.enqueue({ record: makeDelivery({ id: "d-2", eventId: "event-other" }) });
    await repo.enqueue({ record: makeDelivery({ id: "d-3", subscriptionId: "sub-2", eventId: "event-2" }) });
    await repo.enqueue({ record: makeDelivery({ id: "d-4", workspaceId: "workspace-2", eventId: "event-3" }) });

    const all = await repo.listBySubscription({ workspaceId: "workspace-1", subscriptionId: "sub-1", limit: 10 });
    assert.deepEqual(all.map((row) => row.id).sort(), ["d-1", "d-2"]);

    const rows = await repo.listBySubscription({ workspaceId: "workspace-1", subscriptionId: "sub-1", limit: 1 });
    assert.equal(rows.length, 1);
    assert.ok(["d-1", "d-2"].includes(rows[0]!.id));
  });

  test(`[${adapterName}] listBySubscription orders newest-first with descending id ties before limiting`, async () => {
    const repo = makeRepo();
    const oldest = makeDelivery({ id: "d-oldest", eventId: "event-oldest" });
    const middle = makeDelivery({ id: "d-middle", eventId: "event-middle", createdAt: "2026-07-10T01:00:00.000Z" });
    const tiedA = makeDelivery({ id: "d-tied-a", eventId: "event-tied-a", createdAt: "2026-07-10T02:00:00.000Z" });
    const tiedB = makeDelivery({ id: "d-tied-b", eventId: "event-tied-b", createdAt: tiedA.createdAt });
    // Older and equal-time rows arrive in the opposite order to the requested page. Sorting
    // the already-limited result cannot fix either mistake (F1761).
    for (const row of [oldest, tiedA,
      makeDelivery({ id: "d-other-workspace", workspaceId: "workspace-2", createdAt: "2026-07-10T03:00:00.000Z" }),
      makeDelivery({ id: "d-other-subscription", subscriptionId: "sub-2", createdAt: "2026-07-10T03:00:00.000Z" }),
      tiedB, middle]) {
      await repo.enqueue({ record: row });
    }
    const required = { workspaceId: "workspace-1", subscriptionId: "sub-1" };
    assert.deepEqual(await repo.listBySubscription({ ...required, limit: 1 }), [tiedB]);
    assert.deepEqual(await repo.listBySubscription({ ...required, limit: 2 }), [tiedB, tiedA]);
    assert.deepEqual(await repo.listBySubscription({ ...required, limit: 10 }), [tiedB, tiedA, middle, oldest]);
  });

  test(`[${adapterName}] payload_json round-trip: enqueue -> save -> claim -> findById byte-identical envelope (INV-P4)`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    await repo.save({ deliveryId: "delivery-1", envelope: makeEnvelope() });

    await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:00:01.000Z" });

    const envelope = await repo.find({ deliveryId: "delivery-1" });
    assert.deepEqual(envelope, makeEnvelope());
  });

  test(`[${adapterName}] find returns null when no envelope was ever saved`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    assert.equal(await repo.find({ deliveryId: "delivery-1" }), null);
  });

  test(`[${adapterName}] with a claim lease, claimPending persists the lease and reclaims only expired delivering rows`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery() });
    await repo.enqueue({ record: makeDelivery({ id: "delivery-2", eventId: "event-2" }) });
    const [first] = await repo.claimPending({ batchSize: 1, nowIso: "2026-07-10T00:00:01.000Z" }, { claimLeaseMs: 60_000 });
    assert.deepEqual(first, makeDelivery({ status: "delivering", attempts: 1, nextAttemptAt: "2026-07-10T00:01:01.000Z" }));
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), first);

    // Inside the lease only the still-pending row is claimable; without a lease delivering rows never are.
    const live = await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:01:00.999Z" }, { claimLeaseMs: 60_000 });
    assert.deepEqual(live.map((row) => row.id), ["delivery-2"]);
    assert.deepEqual(await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:05:00.000Z" }), []);

    const recovered = await repo.claimPending({ batchSize: 1, nowIso: "2026-07-10T00:01:01.000Z" }, { claimLeaseMs: 60_000 });
    assert.deepEqual(recovered, [makeDelivery({ status: "delivering", attempts: 2, nextAttemptAt: "2026-07-10T00:02:01.000Z" })]);
  });

  test(`[${adapterName}] outcomes fenced on claimedAttempts leave a newer claim alone`, async () => {
    const repo = makeRepo();
    await repo.enqueue({ record: makeDelivery({ status: "delivering", attempts: 2 }) });
    await repo.markDelivered({ workspaceId: "workspace-1", id: "delivery-1", responseStatus: 200, deliveredAtIso: "2026-07-10T00:00:02.000Z" }, { claimedAttempts: 1 });
    await repo.markFailed({ workspaceId: "workspace-1", id: "delivery-1", error: "stale", responseStatus: 500, nextStatus: "dead", nextAttemptAt: "2026-07-10T00:00:02.000Z" }, { claimedAttempts: 1, deadAtIso: "2026-07-10T00:00:02.000Z" });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery({ status: "delivering", attempts: 2 }));

    await repo.markFailed({ workspaceId: "workspace-1", id: "delivery-1", error: "boom", responseStatus: 500, nextStatus: "failed", nextAttemptAt: "2026-07-10T00:10:00.000Z" }, { claimedAttempts: 2 });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery({ status: "pending", attempts: 2, lastError: "boom", lastResponseStatus: 500, nextAttemptAt: "2026-07-10T00:10:00.000Z" }));
    await repo.markDelivered({ workspaceId: "workspace-1", id: "delivery-1", responseStatus: 204, deliveredAtIso: "2026-07-10T00:11:00.000Z" }, { claimedAttempts: 2 });
    assert.equal((await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }))?.status, "delivered");
  });

  test(`[${adapterName}] releaseClaim returns an unattempted claim to pending with its attempt undone, fenced`, async () => {
    const repo = makeRepo();
    assert.ok(repo.releaseClaim);
    await repo.enqueue({ record: makeDelivery({ attempts: 3 }) });
    await repo.enqueue({ record: makeDelivery({ id: "delivery-done", eventId: "event-done", status: "delivered", attempts: 1 }) });
    await repo.claimPending({ batchSize: 10, nowIso: "2026-07-10T00:00:01.000Z" }, { claimLeaseMs: 60_000 });

    await repo.releaseClaim({ workspaceId: "workspace-1", id: "delivery-1", claimedAttempts: 3, nextAttemptAt: "2026-07-10T00:00:01.000Z" });
    assert.equal((await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }))?.status, "delivering", "a stale fence releases nothing");
    await repo.releaseClaim({ workspaceId: "workspace-1", id: "delivery-done", claimedAttempts: 1, nextAttemptAt: "2026-07-10T00:00:01.000Z" });
    assert.equal((await repo.findById({ workspaceId: "workspace-1", id: "delivery-done" }))?.status, "delivered", "only a delivering row is released");
    await repo.releaseClaim({ workspaceId: "workspace-2", id: "delivery-1", claimedAttempts: 4, nextAttemptAt: "2026-07-10T00:00:01.000Z" });
    await repo.releaseClaim({ workspaceId: "workspace-1", id: "missing", claimedAttempts: 4, nextAttemptAt: "2026-07-10T00:00:01.000Z" });
    assert.equal((await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }))?.status, "delivering", "another workspace's release is refused");

    await repo.releaseClaim({ workspaceId: "workspace-1", id: "delivery-1", claimedAttempts: 4, nextAttemptAt: "2026-07-10T00:00:01.000Z" });
    assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery({ attempts: 3, nextAttemptAt: "2026-07-10T00:00:01.000Z" }));
  });
}

runContractSuite("InMemory", () => {
  const deliveryRepo = new InMemoryWebhookDeliveryRepo();
  const envelopeStore = new InMemoryDeliveryEnvelopeStore();
  return Object.assign(deliveryRepo, {
    save: envelopeStore.save.bind(envelopeStore),
    find: envelopeStore.find.bind(envelopeStore),
  });
});

runContractSuite("SqliteWebhookDeliveryRepo", () => new SqliteWebhookDeliveryRepo({ store: openContentDb({ filePath: ":memory:" }) }));

test("ADR-046 fold-in item 5 (GAP-05/GAP-12): SqliteWebhookDeliveryRepo.enqueue()'s optional envelope argument is durably readable BEFORE any separate save() call ever runs", async () => {
  const db = openContentDb({ filePath: ":memory:" });
  const repo = new SqliteWebhookDeliveryRepo({ store: db });

  // The envelope rides into enqueue() itself — save() is never called in this test at all. If
  // this were the old two-step design (enqueue() always leaves payload_json NULL, only save()
  // fills it in), find() would return null here.
  await repo.enqueue({ record: makeDelivery() }, { envelope: makeEnvelope() });

  const envelope = await repo.find({ deliveryId: "delivery-1" });
  assert.deepEqual(envelope, makeEnvelope(), "the envelope must be durably present immediately after enqueue(), with no separate write required");
});

test("SqliteWebhookDeliveryRepo: a fresh repo instance against the same underlying db reads persisted rows (restart simulation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-deliveries-restart-"));
  const dbPath = join(dir, "content.db");
  try {
    const writer = openContentDb({ filePath: dbPath });
    try {
      const first = new SqliteWebhookDeliveryRepo({ store: writer });
      await first.enqueue({ record: makeDelivery() });
      await first.save({ deliveryId: "delivery-1", envelope: makeEnvelope() });
    } finally { writer.$client.close(); }
    const reader = openContentDb({ filePath: dbPath });
    try {
      const rehydrated = new SqliteWebhookDeliveryRepo({ store: reader });
      assert.deepEqual(await rehydrated.findById({ workspaceId: "workspace-1", id: "delivery-1" }), makeDelivery());
      assert.deepEqual(await rehydrated.find({ deliveryId: "delivery-1" }), makeEnvelope());
    } finally { reader.$client.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function prepareWebhookReplay() {
  const dir = mkdtempSync(join(tmpdir(), "tovu-webhook-replay-"));
  const dbPath = join(dir, "content.db");
  const time = { iso: "2026-07-10T00:00:00.000Z" };
  const clock = { nowIso: () => time.iso };
  const subscriptionRepo = new InMemoryWebhookSubscriptionRepo({ assertVersionedWrite });
  for (const id of ["sub-1", "sub-2"]) {
    await createSubscription({
      deps: { repo: subscriptionRepo, clock, idGenerator: { newId: () => id }, isAllowedTarget: async () => true },
      input: { workspaceId: "workspace-1", ownerPrincipalId: "principal-1", createdByPrincipalId: "principal-1",
        label: id, targetUrl: "https://example.com/hooks", topics: ["post.published"] },
    });
  }
  const signer = createFixedSecretSigner({ secrets: new Map([
    ["sub-1", Buffer.from("shared-secret")], ["sub-2", Buffer.from("shared-secret")],
  ]) });
  return { dir, dbPath, store: openContentDb({ filePath: dbPath }), time, clock, subscriptionRepo, signer };
}

test("an accepted webhook POST replays after lost settlement with a stable ID and fenced attempts", async t => {
  const rig = await prepareWebhookReplay();
  const posts: Parameters<HttpClientPort["send"]>[0][] = []; const effects = new Set<string>();
  let staleSettlementRow: WebhookDeliveryRecord | null = null;
  const sentinel = new Error("settlement lost before writing");
  let repo = new SqliteWebhookDeliveryRepo({ store: rig.store });
  const httpClient: HttpClientPort = { async send(request) {
    posts.push(request); effects.add(`${request.url}|${request.headers["tovu-delivery-id"]}`);
    if (posts.length === 2) {
      await repo.markDelivered({ workspaceId: "workspace-1", id: "delivery-1", responseStatus: 204, deliveredAtIso: rig.clock.nowIso() }, { claimedAttempts: 1 });
      staleSettlementRow = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
    }
    return { status: 204, headers: {}, bodyText: "" };
  } };
  const deps = { deliveryRepo: repo, envelopeStore: repo, subscriptionRepo: rig.subscriptionRepo,
    signer: rig.signer, headers: TOVU_WEBHOOK_HEADERS, clock: rig.clock, httpClient };
  try {
    try {
      await repo.enqueue({ record: makeDelivery() }, { envelope: makeEnvelope() });
      t.mock.method(repo, "markDelivered", async () => { throw sentinel; });
      await assert.rejects(processDueDeliveries({ deps }, { claimLeaseMs: 1_000 }), error => error === sentinel,
        "a successful POST with a failed settlement propagates the exact storage failure");
      assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }),
        makeDelivery({ status: "delivering", attempts: 1, nextAttemptAt: "2026-07-10T00:00:01.000Z" }), "the accepted attempt remains leased and unsettled");
    } finally { rig.store.$client.close(); }
    const store = openContentDb({ filePath: rig.dbPath });
    try {
      repo = new SqliteWebhookDeliveryRepo({ store }); deps.deliveryRepo = repo; deps.envelopeStore = repo;
      rig.time.iso = "2026-07-10T00:00:01.000Z";
      await processDueDeliveries({ deps }, { claimLeaseMs: 1_000 });
      assert.deepEqual(staleSettlementRow, makeDelivery({ status: "delivering", attempts: 2, nextAttemptAt: "2026-07-10T00:00:02.000Z" }),
        "the stale attempt-one settlement leaves the reclaimed attempt-two row delivering");
      assert.deepEqual(await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" }),
        makeDelivery({ status: "delivered", attempts: 2, nextAttemptAt: "2026-07-10T00:00:02.000Z", lastResponseStatus: 204, deliveredAt: rig.clock.nowIso() }),
        "the real attempt-two settlement delivers the reclaimed row");
      assert.deepEqual(posts.map(request => [request.method, request.headers["tovu-delivery-id"]]),
        [["POST", "delivery-1"], ["POST", "delivery-1"]], "both POSTs carry the persisted delivery ID across restart");
      assert.deepEqual([...effects], ["https://example.com/hooks|delivery-1"], "the receiver applies one effect for the repeated destination and delivery ID");
      await repo.enqueue({ record: makeDelivery({ id: "delivery-2", subscriptionId: "sub-2" }) }, { envelope: makeEnvelope({ deliveryId: "delivery-2" }) });
      await processDueDeliveries({ deps }, { claimLeaseMs: 1_000 });
      assert.equal(posts[2]!.headers["tovu-delivery-id"], "delivery-2", "the second subscription receives its own persisted delivery ID");
      assert.deepEqual(posts.map(request => request.headers["tovu-event-id"]), ["event-1", "event-1", "event-1"], "both subscriptions retain the same event identity");
      assert.deepEqual([...effects], ["https://example.com/hooks|delivery-1", "https://example.com/hooks|delivery-2"], "the second subscription produces a second receiver effect");
    } finally { store.$client.close(); }
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});

/**
 * `enqueue` is `ON CONFLICT DO NOTHING` over every unique index: colliding on `id` alone (same id,
 * different workspace/subscription/event) trips the PRIMARY KEY, not the compound UNIQUE index the
 * contract-suite idempotency test uses, and must be a silent no-op too.
 */
test("SqliteWebhookDeliveryRepo.enqueue: a colliding id (PRIMARY KEY, not the unique index) is also a silent no-op", async () => {
  const db = openContentDb({ filePath: ":memory:" });
  const repo = new SqliteWebhookDeliveryRepo({ store: db });
  await repo.enqueue({ record: makeDelivery() });

  // Same id as the row above, but a different (workspaceId, subscriptionId, eventId) — this trips
  // the PRIMARY KEY index, not the compound UNIQUE index the contract-suite idempotency test uses.
  await repo.enqueue({ record: makeDelivery({ subscriptionId: "sub-2", eventId: "event-2" }) });

  const found = await repo.findById({ workspaceId: "workspace-1", id: "delivery-1" });
  assert.deepEqual(found, makeDelivery(), "the original row must be untouched -- the colliding insert must not have partially applied");
});

/** The other side: a constraint failure that is NOT a uniqueness violation at all (here, a NOT
 *  NULL failure on `topic`) must propagate, not be swallowed as "already enqueued". */
test("SqliteWebhookDeliveryRepo.enqueue: a non-uniqueness constraint violation (NOT NULL) is rethrown, not swallowed", async () => {
  const db = openContentDb({ filePath: ":memory:" });
  const repo = new SqliteWebhookDeliveryRepo({ store: db });

  // `topic` is `NOT NULL` in the schema; `WebhookTopic` itself disallows null, so this cast is the
  // only way to construct the malformed record this test needs to reach the real SQLite driver.
  const malformed = { ...makeDelivery(), topic: null } as unknown as WebhookDeliveryRecord;

  await assert.rejects(
    () => repo.enqueue({ record: malformed }),
    { message: "NOT NULL constraint failed: webhook_deliveries.topic" }
  );
});

// The one Kysely body on every dialect (storage plan §4): SQLite again through the neutral adapter, and PGlite.
for (const each of eachDialect({ tables: ["webhook_deliveries"], make: kernel => webhookDeliveriesOn({ kernel }) })) {
  runContractSuite(`kysely/${each.name}`, each.make);
}
