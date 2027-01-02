import { createFakeClock } from "#src/__tests__/support/fake-clock";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { processOutbox } from "#src/contracts/core/events/outbox-worker";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { urlNotifier } from "#src/features/agent-plugins/url-notifier";
import { urlNotificationSite, subscribeUrlNotifications } from "../url-notifications.js";

test("opt-in key, coalesced outbox, robots, access, removal, private DNS and transient failure", async t => {
  const deps = createRouteDeps();
  const { workspaceId, clock } = deps;
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  let host = "example.org";
  deps.seoDeps.originRegistry.canonicalOrigin = async () => ({ host, scheme: "https", source: "workspace-setting", verifiedAt: clock.nowIso() });
  assert.equal(await urlNotificationSite(deps, urlNotifier()), null);
  const set = await fetch(baseUrl + "/api/admin/v1/workspaces/" + workspaceId + "/settings/value", {
    method: "PUT", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ namespace: "site.indexnow", key: "enabled", scope: "workspace", valueJson: true }),
  });
  assert.equal(set.status, 200, await set.text());
  const site = await urlNotificationSite(deps, urlNotifier());
  assert.ok(site, "an enabled site with a public address has a key");
  assert.equal(await (await fetch(baseUrl + "/" + site.key + ".txt")).text(), site.key);
  host = "localhost";
  assert.equal(await urlNotificationSite(deps, urlNotifier()), null);
  host = "another.example.org";
  assert.notEqual((await urlNotificationSite(deps, urlNotifier()))?.key, site.key);
  host = "example.org";
  const bus = new InMemoryEventBus();
  const outbox = new InMemoryOutbox();
  const now = clock.nowIso();
  const row = (id: string) => buildPostRecord({ workspaceId, id, slug: id, kind: "page" });
  deps.seoDeps.postRepo.list = async () => [row("one"), row("two"), { ...row("draft"), status: "draft" },
    { ...row("blocked"), seoExtJson: '{"noindex":true}' }, { ...row("members"), memberAccessJson: '{"visibility":"members"}' }];
  deps.postRepo.listRevisions = async ({ postId }) => [row(postId), { ...row("never"), status: "draft" as const }].map((stateJson, i) => ({
    workspaceId, postId, stateJson, id: String(i), seq: i + 1, op: "update", actorId: "owner", recordedAt: i ? now : stateJson.updatedAt, contentHash: "",
  }));
  const requests: string[] = [];
  let address = "8.8.8.8";
  let status = 202;
  subscribeUrlNotifications({ ...deps, bus, outbox }, urlNotifier(), { send: async request => {
    assert.equal(request.url, "https://api.indexnow.org/indexnow");
    requests.push(String(request.body));
    return { status, headers: {}, bodyText: "" };
  } }, async () => [address]);
  const publish = (entryId: string, name = "entry.updated") => bus.publish({ id: entryId, workspaceId, occurredAt: now, name, payload: { entryId } });
  await publish("one", "entry.published");
  for (const id of ["one", "two", "draft", "members", "blocked"]) await publish(id);
  await publish("gone", "entry.unpublished");
  assert.equal(requests.length, 0);
  await processOutbox({ outbox, bus, clock });
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0]), { host, key: site.key, keyLocation: site.keyLocation,
    urlList: ["https://example.org/one", "https://example.org/two", "https://example.org/gone"] });
  address = "192.168.1.1";
  await publish("one");
  await processOutbox({ outbox, bus, clock });
  assert.equal(requests.length, 1);
  address = "8.8.8.8";
  status = 503;
  await publish("one");
  await processOutbox({ outbox, bus, clock });
  assert.equal(requests.length, 2);
  const later = createFakeClock({ startIso: clock.nowIso() });
  for (let round = 0; round < 7; round++) {
    later.advanceMs(86_400_000);
    await processOutbox({ outbox, bus, clock: later });
  }
  assert.equal(requests.length, 7, "one successful batch plus six attempts for the failing URL");

  status = 403;
  const warning = t.mock.method(console, "warn", () => {});
  await publish("two");
  await processOutbox({ outbox, bus, clock });
  assert.equal(warning.mock.callCount(), 1);
  const log = JSON.stringify(warning.mock.calls[0].arguments);
  assert.match(log, /403/);
  assert.ok(!log.includes(site.key), "the log never holds the key");
  const retryClock = createFakeClock({ startIso: clock.nowIso() });
  retryClock.advanceMs(86_400_000);
  assert.equal(await processOutbox({ outbox, bus, clock: retryClock }), 0);
  assert.equal(requests.length, 8);

  status = 429;
  await publish("one");
  await processOutbox({ outbox, bus, clock });
  assert.equal(warning.mock.callCount(), 2);
  const throttled = JSON.stringify(warning.mock.calls[1].arguments);
  assert.match(throttled, /429/);
  assert.ok(!throttled.includes(site.key), "the log never holds the key");
  assert.equal(await processOutbox({ outbox, bus, clock: retryClock }), 0);
  assert.equal(requests.length, 9);
});
