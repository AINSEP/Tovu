import assert from "node:assert/strict";
import test from "node:test";
import type { PublishHistoryEntry } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { freshSqliteContentKernel } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { SqlPublishHistoryStore } from "#src/platform/db/repos/publish-history-repo";
import { listSavedHostingHosts } from "../domain-dns-adapters.js";

test("BUG Q-TB01-14: frequent publishes do not hide another target's last confirmed DNS host", async t => {
  const kernel = freshSqliteContentKernel();
  t.after(() => kernel.close());
  const workspaceId = "dns-history";
  const publishedAt = "2026-11-01T00:00:00.000Z";
  await kernel.run(db => db.insertInto("workspaces").values({
    id: workspaceId, name: "DNS history", slug: workspaceId, created_at: publishedAt,
  }).execute());
  const history = new SqlPublishHistoryStore(kernel);
  const publish = (target: PublishHistoryEntry["target"], url: string) => history.recordSuccess({
    workspaceId, entry: { target, url, reachable: true, status: "ready", projectName: "site",
      publishedAt, triggeredBy: "admin_ui", configFields: { project: "site" } },
  });
  await publish("github-pages", "https://store-example.github.io/site/");
  for (let index = 0; index < 100; index++) await publish("vercel", "https://site-primary.vercel.app/");

  const hosts = await listSavedHostingHosts({ workspaceId, publishHistoryStore: history,
    publishContentPeerRepo: { listByWorkspace: async () => [] } });
  assert.deepEqual(hosts, ["site-primary.vercel.app", "store-example.github.io"]);
});
