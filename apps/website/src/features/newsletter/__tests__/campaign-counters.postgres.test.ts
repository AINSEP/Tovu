import assert from "node:assert/strict";
import { test } from "node:test";

import { SqlNewsletterCampaignRepo } from "@jini-ai/user-management/newsletter/repo";
import type { CampaignRecord } from "@jini-ai/user-management/newsletter/types";

import { openPostgresContentionFixture, waitForPostgresLock } from "#src/platform/db/__tests__/postgres-contention";
import { newsletterSqlDeps } from "../repo.sqlite.js";

test("postgres: simultaneous campaign outcomes preserve both counter updates", async (t) => {
  const { first, second, observer } = openPostgresContentionFixture({ database: "campaign_counter_contention_fixture", t });
  const repoA = new SqlNewsletterCampaignRepo(newsletterSqlDeps({ store: first }));
  const repoB = new SqlNewsletterCampaignRepo(newsletterSqlDeps({ store: second }));
  const createdAt = "2026-12-01T00:00:00.000Z";
  const deliveredAt = "2026-12-01T00:01:00.000Z";
  const failedAt = "2026-12-01T00:02:00.000Z";
  const campaign: CampaignRecord = {
    id: "campaign-1", workspaceId: "workspace-1", status: "sending", subject: "Monthly news",
    preheader: null, fromName: "Newsletter", fromEmail: "news@example.test", replyTo: "news@example.test",
    listId: "list-1", scheduledAt: null, sendStartedAt: createdAt, audienceSnapshotId: null,
    counters: { recipients: 2, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 },
    version: 1, createdByPrincipal: "editor", createdByKind: "person", createdAt, updatedAt: createdAt,
  };
  await repoA.saveCampaignRow(campaign);

  const key = { workspaceId: campaign.workspaceId, id: campaign.id };
  const { secondUpdate } = await first.transaction(async () => {
    await repoA.incrementCounter({ ...key, counter: "delivered", updatedAt: deliveredAt });
    const secondUpdate = repoB.incrementCounter({ ...key, counter: "failed", updatedAt: failedAt });
    // Observe early rejection as well as the result after the first transaction commits.
    void secondUpdate.catch(() => {});
    await waitForPostgresLock({ observer, event: "advisory" });
    return { secondUpdate };
  });
  await secondUpdate;

  const stored = await repoB.findById(key);
  assert.deepEqual(stored?.counters, { ...campaign.counters, delivered: 1, failed: 1 });
  assert.equal(stored?.updatedAt, failedAt);
});
