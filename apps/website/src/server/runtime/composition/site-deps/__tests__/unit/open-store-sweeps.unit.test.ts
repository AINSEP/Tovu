import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { openCompositionStore } from "../../open-store.js";

test("mail retention reports the original purge failure, drains, and never runs on a client", async t => {
  const dbPath = ":memory:";
  const real = await openCompositionStore({ dbPath }, { overrides: { storeRole: "client" } });
  t.after(real.release);
  const failure = Object.assign(new Error("database down"), { code: "SQLITE_BUSY" });
  const records: Array<Parameters<ErrorReporter["record"]>[0]> = [];
  const reporter = { record(input: Parameters<ErrorReporter["record"]>[0]) {
    records.push(input);
    return { errorId: "ERR-1111-2222-3333-4444" };
  } };
  const transaction = t.mock.fn(async () => { throw failure; });
  const supplied = { ...real.store, content: { ...real.store.content, transaction } };
  const owner = await openCompositionStore({ dbPath }, { overrides: { store: supplied }, sweepReporter: reporter });
  await owner.release();
  assert.deepEqual(records.filter(input => input.operation === "mail.retention"), [
    { error: failure, operation: "mail.retention", step: "Purge expired mail activity" },
  ]);
  assert.equal(transaction.mock.callCount(), 1);
  const scheduled = t.mock.method(globalThis, "setInterval");
  const client = await openCompositionStore({ dbPath }, { overrides: { store: supplied, storeRole: "client" }, sweepReporter: reporter });
  await client.release();
  assert.equal(scheduled.mock.callCount(), 0);
  assert.equal(transaction.mock.callCount(), 1);
});
