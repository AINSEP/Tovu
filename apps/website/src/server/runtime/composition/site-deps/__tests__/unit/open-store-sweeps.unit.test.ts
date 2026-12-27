import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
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

// Bug 2737: the ledger can now hold a failure message (migration 0052), so the retention pass must clear it
// with the rest of a row's send detail. A row created long ago but updated just now survives the delete.
test("mail retention clears the ledger's stored failure text along with its error code", async t => {
  const real = await openCompositionStore({ dbPath: ":memory:" }, { overrides: { storeRole: "client" } });
  t.after(real.release);
  const kernel = real.store.content;
  const old = "2020-01-01T00:00:00.000Z";
  await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w-ledger', 'W', 'w-ledger', ${old})`);
  await kernel.execute(sql`INSERT INTO mail_send_ledger (workspace_id, idempotency_key, recipient, payload_hash, lane, provider_id, outcome, error_code, error_message, created_at, updated_at, activity_id)
    VALUES ('w-ledger', 'mail:old', 'a@example.com', 'hash', 'transactional', 'smtp', 'failed', 'rejected', 'The sender domain is not verified.', ${old}, ${new Date().toISOString()}, 'activity-1')`);
  const reporter = { record: () => ({ errorId: "ERR-1111-2222-3333-4444" }) };
  const owner = await openCompositionStore({ dbPath: ":memory:" }, { overrides: { store: real.store }, sweepReporter: reporter });
  await owner.release();
  assert.deepEqual(await kernel.query(sql`SELECT outcome, error_code, error_message, activity_retained FROM mail_send_ledger`),
    [{ outcome: "failed", error_code: null, error_message: null, activity_retained: 0 }]);
});
