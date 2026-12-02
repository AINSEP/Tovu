import type { CountedTokenStore } from "#src/contracts/core/gated-mutations/token";
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConfirmationTokenRecord } from "@jini-ai/core/gated-mutations";
import { recordingKernel } from "#src/__tests__/lane-su-pins/support/recording-kernel";
import { createSqliteTokenStore } from "../gated-mutation-token-repo.sqlite.js";

/**
 * @file S5b binding test: the SQLite binding uses the injected Jini port directly.
 */

const record: ConfirmationTokenRecord = {
  confirmationToken: "ctok_1", planHash: "hash", scopeId: "scope", confirmerPrincipalId: "user",
  status: "minted", createdAt: "2026-11-18T00:00:00.000Z", expiresAt: "2026-11-18T00:10:00.000Z",
};

test("the SQLite binding uses the injected port and preserves its operation inputs", async () => {
  const calls: Array<[string, unknown]> = [];
  const inner: CountedTokenStore = {
    save: async (required) => { calls.push(["save", required]); },
    findByToken: async (required) => { calls.push(["findByToken", required]); return record; },
    tryRedeem: async (required) => { calls.push(["tryRedeem", required]); return { redeemed: true, record }; },
    expire: async (required) => { calls.push(["expire", required]); },
    count: async (required) => { calls.push(["count", required]); return 3; },
  };
  const store = createSqliteTokenStore({ store: recordingKernel().kernel }, { inner });
  assert.equal(store, inner);
  await store.save({ record });
  assert.equal(await store.count({}), 3);
  assert.equal(await store.findByToken({ token: "ctok_1" }), record);
  assert.deepEqual(await store.tryRedeem({ token: "ctok_1", now: "n" }), { redeemed: true, record });
  await store.expire({ token: "ctok_1" });
  assert.equal((calls[0]?.[1] as { record: unknown }).record, record);
  assert.deepEqual(calls.slice(1), [["count", {}], ["findByToken", { token: "ctok_1" }], ["tryRedeem", { token: "ctok_1", now: "n" }], ["expire", { token: "ctok_1" }]]);
});
