import { mintToken } from "#src/__tests__/support/confirmation-token";
import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  ConfirmationTokenRecord,
  TokenAlreadyRedeemedError,
  TokenExpiredError,
  isRedeemable,
  redeemToken,
  expireToken,
} from "@jini-ai/core/gated-mutations";
import {
  InMemoryTokenStore,
  adaptTokenStore,
} from "../../token.js";

/** SPEC-016: Jini lifecycle over Tovu's real storage translation, including atomicity and expiry failures. */

const NOW = "2026-07-15T00:00:00.000Z";
const TEN_MIN_LATER = "2026-07-15T00:10:00.000Z";
const TEN_MIN_ONE_SEC_LATER = "2026-07-15T00:10:01.000Z";

function baseMintParams(overrides: Partial<Parameters<typeof mintToken>[0]> = {}) {
  return {
    planId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    planHash: "sha256:" + "a".repeat(64),
    scopeId: "workspace-1",
    confirmerPrincipalId: "user-1",
    now: NOW,
    ...overrides,
  };
}

test("AC-14: mintToken sets expiresAt to exactly createdAt + 600 seconds, no jitter", () => {
  const record = mintToken(baseMintParams());
  assert.equal(record.createdAt, NOW);
  assert.equal(record.expiresAt, TEN_MIN_LATER);
  assert.equal(record.status, "minted");
});

test("AC-14: mintToken binds (planHash, scopeId, confirmerPrincipalId) exactly as given", () => {
  const params = baseMintParams();
  const record = mintToken(params);
  assert.equal(record.planHash, params.planHash);
  assert.equal(record.scopeId, params.scopeId);
  assert.equal(record.confirmerPrincipalId, params.confirmerPrincipalId);
});

test("behavior.spec.md §4: token redemption limit is exactly 1 — isRedeemable false once status !== 'minted'", () => {
  const minted = mintToken(baseMintParams());
  assert.equal(isRedeemable({ record: minted, now: NOW }), true);

  const redeemed: ConfirmationTokenRecord = { ...minted, status: "redeemed" };
  assert.equal(isRedeemable({ record: redeemed, now: NOW }), false);

  const expired: ConfirmationTokenRecord = { ...minted, status: "expired" };
  assert.equal(isRedeemable({ record: expired, now: NOW }), false);
});

test("EC (§7): execute() at exact TTL boundary — redeemable at expiresAt itself, not redeemable one second after", () => {
  const minted = mintToken(baseMintParams());
  assert.equal(isRedeemable({ record: minted, now: TEN_MIN_LATER }), true, "boundary instant itself must still be valid");
  assert.equal(isRedeemable({ record: minted, now: TEN_MIN_ONE_SEC_LATER }), false, "one second past the boundary must be expired");
});

test("INV-03: redeemToken on an already-redeemed token throws TokenAlreadyRedeemedError, never re-succeeds", async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);

  const first = await redeemToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: NOW });
  assert.equal(first.status, "redeemed");

  await assert.rejects(
    redeemToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: NOW }),
    (err: unknown) => {
      assert.ok(err instanceof TokenAlreadyRedeemedError);
      return true;
    }
  );
});

test("redeemToken on an expired token throws TokenExpiredError", async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);

  await assert.rejects(
    redeemToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: TEN_MIN_ONE_SEC_LATER }),
    (err: unknown) => {
      assert.ok(err instanceof TokenExpiredError);
      return true;
    }
  );
});

test("REQ-11 / AC-35: redeemToken on a confirmationToken string never minted by this contract throws TokenExpiredError, never a distinct code", async () => {
  const store = new InMemoryTokenStore();

  await assert.rejects(
    redeemToken({ store: adaptTokenStore({ store }), token: "forged-or-garbage-token-string", now: NOW }),
    (err: unknown) => {
      assert.ok(err instanceof TokenExpiredError, "an unrecognized token must be indistinguishable from an expired one");
      assert.ok(!(err instanceof TokenAlreadyRedeemedError));
      return true;
    }
  );
});

test("no un-redeeming: expireToken never transitions a redeemed token back toward mintable/expired-only-from-minted", async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);
  await redeemToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: NOW });

  await expireToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: TEN_MIN_ONE_SEC_LATER });
  const record = await store.findByToken({ token: minted.confirmationToken });
  assert.equal(record?.status, "redeemed", "expireToken must never overwrite an already-redeemed token's status");
});

test("U-003-B1 / INV-03 (property): under N concurrent redemption attempts on one minted token, exactly one succeeds and N-1 fail with TokenAlreadyRedeemedError", async () => {
  for (const concurrency of [2, 5, 10]) {
    const store = new InMemoryTokenStore();
    const minted = mintToken(baseMintParams({ planId: `plan-${concurrency}` }));
    await store.save(minted);

    const attempts = Array.from({ length: concurrency }, () =>
      redeemToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: NOW })
    );
    const settled = await Promise.allSettled(attempts);

    const succeeded = settled.filter((r) => r.status === "fulfilled");
    const failed = settled.filter((r) => r.status === "rejected");

    assert.equal(succeeded.length, 1, `expected exactly 1 success under ${concurrency}-way concurrent redemption`);
    assert.equal(failed.length, concurrency - 1);
    for (const failure of failed as PromiseRejectedResult[]) {
      assert.ok(
        failure.reason instanceof TokenAlreadyRedeemedError,
        "every losing concurrent redemption attempt must fail with TokenAlreadyRedeemedError, never silently succeed"
      );
    }
  }
});

test("TokenStorePort.tryRedeem itself reports which single caller performed the transition (contract test, C-005)", async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);

  const [a, b] = await Promise.all([
    store.tryRedeem({ token: minted.confirmationToken, now: NOW }),
    store.tryRedeem({ token: minted.confirmationToken, now: NOW }),
  ]);

  const redeemedCount = [a, b].filter((r) => r.redeemed).length;
  assert.equal(redeemedCount, 1, "tryRedeem must be a single atomic conditional operation, never letting two callers both win");
});

// F6.2/F6.4: expiry must persist the transition, rather than leave every token minted.
test('expireToken persists expired for a minted token past its TTL', async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);
  assert.equal((await store.findByToken({ token: minted.confirmationToken }))?.status, 'minted');
  await expireToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: TEN_MIN_ONE_SEC_LATER });
  const expired = await store.findByToken({ token: minted.confirmationToken });
  assert.ok(expired);
  assert.equal(expired.status, 'expired');
  assert.equal(isRedeemable({ record: expired, now: TEN_MIN_ONE_SEC_LATER }), false);
});

test('expireToken reports missing atomic expiry without changing the minted token', async () => {
  const store = new InMemoryTokenStore();
  const minted = mintToken(baseMintParams());
  await store.save(minted);
  // A legacy store can satisfy the other operations while lacking atomic expiry at runtime.
  Object.defineProperty(store, "expire", { value: undefined });

  await assert.rejects(expireToken({ store: adaptTokenStore({ store }), token: minted.confirmationToken, now: NOW }), {
    name: "Error",
    message: "atomic confirmation-token expiry is not configured",
  });
  assert.deepEqual(await store.findByToken({ token: minted.confirmationToken }), minted);
});
