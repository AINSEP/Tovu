import { mintToken } from "#src/__tests__/support/confirmation-token";
import "../../../site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { describeEachDialect, freshSqliteContentKernel } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { createSqliteTokenStore } from "../../sqlite/gated-mutation-token-repo.sqlite.js";
import { sqliteConnectionOf } from "../../kernel/drivers/sqlite.js";

/**
 * @file SPEC-022 durability fix — `SqlTokenStore` coverage. Same lifecycle
 * `contracts/core/gated-mutations/__tests__/unit/token.unit.test.ts` already exercises against
 * `InMemoryTokenStore`, run here against the one Kysely body on a real, migrated content database
 * on every dialect (SQLite + PGlite): single-use redemption and expiry must hold on both.
 */

test("tryRedeem() refuses redemption when the database skips the status update", async () => {
  const kernel = freshSqliteContentKernel();
  try {
    const store = createSqliteTokenStore({ store: kernel });
    const record = mintToken({ planId: "plan-1", planHash: "hash-1", scopeId: "scope-1", confirmerPrincipalId: "user-1", now: "2026-08-31T00:00:00.000Z" });
    await store.save({ record });
    // A real skipped UPDATE exercises the defensive result check even while the token lock holds.
    await kernel.execute(sql`CREATE TRIGGER skip_token_redemption BEFORE UPDATE ON gated_mutation_tokens BEGIN SELECT RAISE(IGNORE); END`);
    const input = { token: record.confirmationToken, now: "2026-08-31T00:01:00.000Z" };

    assert.deepEqual(await store.tryRedeem(input), { redeemed: false, record });
    assert.deepEqual(await store.findByToken({ token: record.confirmationToken }), record);

    await kernel.execute(sql`DROP TRIGGER skip_token_redemption`);
    const redeemed = { ...record, status: "redeemed" as const };
    assert.deepEqual(await store.tryRedeem(input), { redeemed: true, record: redeemed });
    assert.deepEqual(await store.findByToken({ token: record.confirmationToken }), redeemed);
  } finally { sqliteConnectionOf({ kernel })?.close(); }
});

describeEachDialect("TokenStorePort", { tables: ["gated_mutation_tokens"], make: (kernel) => createSqliteTokenStore({ store: kernel }) }, (makeStore) => {
  test("save() then findByToken() round-trips a minted record", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
    });

    await store.save({ record });
    const found = await store.findByToken({ token: record.confirmationToken });

    assert.deepEqual(found, record);
  });

  test("findByToken() returns null for a token never saved", async () => {
    const store = makeStore();
    assert.equal(await store.findByToken({ token: "ctok_never-existed" }), null);
  });

  test("tryRedeem() atomically transitions minted -> redeemed and reports the redeemed record", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
    });
    await store.save({ record });

    const result = await store.tryRedeem({ token: record.confirmationToken, now: "2026-08-31T00:01:00.000Z" });

    assert.equal(result.redeemed, true);
    assert.equal(result.record?.status, "redeemed");

    // Persisted, not just returned in-memory.
    const found = await store.findByToken({ token: record.confirmationToken });
    assert.equal(found?.status, "redeemed");
  });

  test("tryRedeem() never double-redeems — the second call reports redeemed:false", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
    });
    await store.save({ record });

    const first = await store.tryRedeem({ token: record.confirmationToken, now: "2026-08-31T00:01:00.000Z" });
    assert.equal(first.redeemed, true);

    const second = await store.tryRedeem({ token: record.confirmationToken, now: "2026-08-31T00:02:00.000Z" });
    assert.equal(second.redeemed, false);
    assert.equal(second.record?.status, "redeemed", "the already-redeemed record is still returned, just not re-redeemed");
  });

  test("tryRedeem() concurrent callers on the same token: exactly one wins (INV-03 no double-spend)", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
    });
    await store.save({ record });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.tryRedeem({ token: record.confirmationToken, now: "2026-08-31T00:01:00.000Z" }))
    );

    const redeemedCount = results.filter((r) => r.redeemed).length;
    assert.equal(redeemedCount, 1, "exactly one concurrent tryRedeem() call may win — this is the atomicity guarantee the transaction exists for");
  });

  test("tryRedeem() reports redeemed:false for an expired (past-TTL) token, without mutating it", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
      ttlSeconds: 600,
    });
    await store.save({ record });

    const result = await store.tryRedeem({ token: record.confirmationToken, now: "2026-08-31T00:20:00.000Z" });

    assert.equal(result.redeemed, false);
    assert.equal(result.record?.status, "minted", "an expired-but-unredeemed record's status is left alone — expiry is a separate, explicit step");
  });

  test("tryRedeem() reports redeemed:false and record:null for an unrecognized token", async () => {
    const store = makeStore();
    const result = await store.tryRedeem({ token: "ctok_never-existed", now: "2026-08-31T00:00:00.000Z" });
    assert.equal(result.redeemed, false);
    assert.equal(result.record, null);
  });

  test("save() upserts — expireToken()'s save-with-mutated-status call updates the existing row, not a duplicate", async () => {
    const store = makeStore();
    const record = mintToken({
      planId: "plan-1",
      planHash: "hash-1",
      scopeId: "scope-1",
      confirmerPrincipalId: "user-1",
      now: "2026-08-31T00:00:00.000Z",
    });
    await store.save({ record });
    await store.save({ record: { ...record, status: "expired" } });

    const found = await store.findByToken({ token: record.confirmationToken });
    assert.equal(found?.status, "expired");
              assert.equal(await store.count({}), 1, "the upsert must not have created a second row");
              const now = "2026-08-31T00:00:01.000Z";
              assert.ok(now < record.expiresAt, "this refusal must depend on status, not TTL");
              const expired = { ...record, status: "expired" as const };
              assert.deepEqual(await store.tryRedeem({ token: record.confirmationToken, now }), {
                redeemed: false,
                record: expired,
              });
              assert.deepEqual(await store.findByToken({ token: record.confirmationToken }), expired);
              assert.equal(await store.count({}), 1);
  });

  test("expire() revokes only a minted token; a redeemed token stays terminal and an unknown token is a no-op", async () => {
    const store = makeStore();
    const now = "2026-08-31T00:00:00.000Z";
    const minted = mintToken({ planId: "p1", planHash: "h1", scopeId: "s1", confirmerPrincipalId: "u1", now });
    const redeemedLater = mintToken({ planId: "p2", planHash: "h2", scopeId: "s2", confirmerPrincipalId: "u2", now });
    await store.save({ record: minted });
    await store.save({ record: redeemedLater });
    assert.equal((await store.tryRedeem({ token: redeemedLater.confirmationToken, now })).redeemed, true);

    await store.expire({ token: minted.confirmationToken });
    await store.expire({ token: redeemedLater.confirmationToken });
    await store.expire({ token: "ctok_never-existed" });

    assert.deepEqual(await store.findByToken({ token: minted.confirmationToken }), { ...minted, status: "expired" });
    assert.equal((await store.findByToken({ token: redeemedLater.confirmationToken }))?.status, "redeemed");
    assert.deepEqual(await store.tryRedeem({ token: minted.confirmationToken, now }), { redeemed: false, record: { ...minted, status: "expired" } });
    assert.equal(await store.count({}), 2, "expire() never inserts a row for an unknown token");
  });

  test("count() reflects total records ever saved", async () => {
    const store = makeStore();
    assert.equal(await store.count({}), 0);

    await store.save({ record: mintToken({ planId: "p1", planHash: "h1", scopeId: "s1", confirmerPrincipalId: "u1", now: "2026-08-31T00:00:00.000Z" }) });
    await store.save({ record: mintToken({ planId: "p2", planHash: "h2", scopeId: "s2", confirmerPrincipalId: "u2", now: "2026-08-31T00:00:00.000Z" }) });

    assert.equal(await store.count({}), 2);
  });
});
