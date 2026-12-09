import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { webhookSubscriptionCreatorKind, WEBHOOK_SUBSCRIPTION_CREATOR_KIND_ID, WEBHOOK_SUBSCRIPTION_CREATOR_KIND_STATEMENTS } from "../0043_webhook_subscription_creator_kind.js";
import { runMigrations } from "../runner.js";

test("0043 bootstrap keeps unattributed webhooks nullable and a repeated upgrade reports its DDL error", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  assert.equal(WEBHOOK_SUBSCRIPTION_CREATOR_KIND_ID, "0043_webhook_subscription_creator_kind");
  await kernel.execute(sql`CREATE TABLE webhook_subscriptions (id text PRIMARY KEY, endpoint text NOT NULL)`);
  await kernel.execute(sql`INSERT INTO webhook_subscriptions VALUES ('legacy','https://owner.test/webhook')`);
  for (const statement of WEBHOOK_SUBSCRIPTION_CREATOR_KIND_STATEMENTS) await kernel.execute(sql.raw(statement));
  await kernel.execute(sql`INSERT INTO webhook_subscriptions VALUES ('agent','https://agent.test/webhook','agent')`);
  const step = webhookSubscriptionCreatorKind({ checksum: "e".repeat(64) }, {});
  assert.equal(step.id, "0043_webhook_subscription_creator_kind");
  assert.equal(step.checksum, "e".repeat(64));
  await assert.rejects(step.up(kernel, { note: assert.fail }), { code: "SQLITE_ERROR", message: "duplicate column name: created_by_kind" });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM webhook_subscriptions ORDER BY id`), [
    { id: "agent", endpoint: "https://agent.test/webhook", created_by_kind: "agent" },
    { id: "legacy", endpoint: "https://owner.test/webhook", created_by_kind: null },
  ]);
});

test("0043 preserves legacy webhooks without attributing them to an agent", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE webhook_subscriptions (id TEXT PRIMARY KEY, label TEXT NOT NULL)`);
  await kernel.execute(sql`INSERT INTO webhook_subscriptions VALUES ('legacy', 'Existing endpoint')`);
  const steps = [webhookSubscriptionCreatorKind({ checksum: "a".repeat(64) })];
  assert.deepEqual((await runMigrations({ kernel, steps })).applied, ["0043_webhook_subscription_creator_kind"]);
  await kernel.execute(sql`INSERT INTO webhook_subscriptions (id, label, created_by_kind)
    VALUES ('agent-created', 'New agent endpoint', 'agent')`);
  await kernel.execute(sql`INSERT INTO webhook_subscriptions (id, label) VALUES ('unspecified', 'New unattributed endpoint')`);
  assert.deepEqual(await kernel.query(sql`SELECT id, label, created_by_kind FROM webhook_subscriptions ORDER BY id`), [
    { id: "agent-created", label: "New agent endpoint", created_by_kind: "agent" },
    { id: "legacy", label: "Existing endpoint", created_by_kind: null },
    { id: "unspecified", label: "New unattributed endpoint", created_by_kind: null },
  ]);
  assert.deepEqual((await runMigrations({ kernel, steps })).applied, []);
});
