import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureCommerceSetting } from "@jini-ai/commerce";
import { migrateCommercePayments, sqlPaymentsLedger } from "@jini-ai/commerce/payments/ledger/sql";
import { InMemorySettingsRepo } from "@jini-ai/core/settings";
import { runMigrations } from "@jini-ai/db/migrate";
import { openMemorySqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { composeCommerce } from "../commerce.js";

test("BUG Q-TB01-13: other sites' payments cannot crowd out this site's attention list", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "commerce-site-attention-"));
  const kernel = openMemorySqliteKernel<unknown>();
  let runtime: ReturnType<typeof composeCommerce> | undefined;
  t.after(async () => {
    await runtime?.close();
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(path.join(directory, "activations.json"), JSON.stringify({ schemaVersion: 1,
    plugins: { commerce: { enabled: false, origin: "bundled", updatedAt: "2026-11-01T00:00:00.000Z", updatedBy: "owner" } } }));
  const workspaceId = "workspace", siteId = "current-site";
  const clock = { nowMs: () => 1_800_000_000_000 };
  let nextId = 0;
  const idGen = { newId: () => `id-${++nextId}` };
  const settingsRepo = new InMemorySettingsRepo();
  await ensureCommerceSetting({ deps: { settingsRepo, clock, ids: idGen, principals: { findActiveById: async () => null } }, systemPrincipalId: "owner" });
  await migrateCommercePayments({ kernel, runMigrations });
  await sqlPaymentsLedger({ kernel }).transaction({ fn: async tx => {
    for (let i = 0; i <= 10; i++) {
      const local = i === 10;
      await tx.insertPayment({ payment: { id: `payment-${i}`, workspaceId, siteId: local ? siteId : "previous-site",
        providerId: "lipay", providerAccountId: "shop", mode: "test", idempotencyKey: `key-${i}`,
        reference: local ? "current-order" : `previous-order-${i}`, partyId: null, currency: "USD",
        amountMinor: 1200, capturedMinor: 0, refundedMinor: 0, refundHeldMinor: 0, disputedMinor: 0,
        intentStatus: "unknown", status: "unknown", providerRef: null, nextActionJson: null,
        feeCurrency: null, feeMinor: null, netCurrency: null, netMinor: null, settlementCurrency: null,
        settlementMinor: null, createdAt: 1000 + i, updatedAt: 1000 + i } });
    }
  } });

  runtime = composeCommerce({ kernel, workspaceId, siteId, workspaceRoot: directory, workerDirectory: directory,
    workerOwner: false, settingsRepo, settingsReady: Promise.resolve(), clock, idGen,
    providers: { paymentProviders: () => [] },
    providerConfig: { scope: "site", read: async () => null,
      readSettings: async () => assert.fail("unexpected provider settings read"),
      usage: async () => assert.fail("unexpected provider usage read"), write: async () => assert.fail("unexpected provider write") },
    httpClient: { send: async () => assert.fail("status must not call a provider") },
  }, { warn: () => {} });
  assert.deepEqual((await runtime.commerce.status()).needsAttention, ["current-order"]);
});
