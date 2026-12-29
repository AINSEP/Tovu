import { buildUnsubscribeDeps } from "#src/features/newsletter/deps-builders";
import assert from "node:assert/strict";
import test from "node:test";

import { toSendPipelineDeps, type NewsletterRouteDeps } from "../../../server/inbound/admin-http/routes/newsletter/deps.js";
import type { NewsletterToolDeps } from "../tool-registrations.js";
import { toNewsletterSendPipelineDeps } from "@jini-ai/user-management/newsletter/tool-registrations.deps";
import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps } from "../deps-builders.js";

/**
 * @file T33 characterization (dedupe design, `development/refactor-patterns/dedupe/dedupe-03.terra-prompt.md`).
 * Pins the two send-pipeline bindings built by `features/newsletter/deps-builders.ts`: the admin
 * route binding hard-wires the launch gate to `false`; the agent-tool binding honors
 * `newsletterSendingEnabled`. Both carry the one-click unsubscribe deps and a real `sleep`, because
 * a campaign sent through the assistant is the same bulk mail.
 */

/** Distinct sentinel per field (same pattern as `routes/newsletter/__tests__/deps.test.ts`). */
function sentinels(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const sentinel = (name: string) => ({ sentinel: name });
  return {
    newsletterCampaignRepo: sentinel("campaignRepo"),
    newsletterSubscriptionRepo: sentinel("subscriptionRepo"),
    newsletterAudienceSnapshotRepo: sentinel("audienceSnapshotRepo"),
    newsletterSendRepo: sentinel("sendRepo"),
    newsletterSubscriberDirectory: sentinel("subscriberDirectory"),
    newsletterHooks: sentinel("hooks"),
    newsletterKeyring: sentinel("keyring"),
    originRegistry: sentinel("originRegistry"),
    mailer: sentinel("mailer"),
    membersConsentCapability: null,
    outbox: sentinel("outbox"),
    bus: sentinel("bus"),
    clock: sentinel("clock"),
    idGen: sentinel("idGen"),
    ...overrides,
  };
}

const sendingOn = async (_workspaceId: string): Promise<boolean> => true;

test("admin toSendPipelineDeps: unsubscribe deps present, real sleep, launch gate always false", async () => {
  const routeDeps = sentinels({ newsletterSendingEnabled: sendingOn }) as unknown as NewsletterRouteDeps;
  const bundle = toSendPipelineDeps(routeDeps);
  assert.deepEqual(bundle.unsubscribe, buildUnsubscribeDeps({ deps: routeDeps }));
  assert.equal(typeof bundle.sleep, "function");
  assert.equal(await bundle.launchGateDeps.isSendingEnabled("ws"), false, "the admin binding ignores any sending toggle");
  assert.equal(bundle.campaignRepo, routeDeps.newsletterCampaignRepo);
  assert.equal(bundle.ids, routeDeps.idGen);
  assert.equal(bundle.launchGateDeps.mailer, routeDeps.mailer);
});

test("admin toSendPipelineDeps: sleep really waits (pending until the requested delay has elapsed)", async (t) => {
  // `typeof sleep === "function"` above would also accept a no-op `async () => {}`; the admin
  // binding's sleep is a real timer wait, so pin that under mocked timers.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bundle = toSendPipelineDeps(sentinels() as unknown as NewsletterRouteDeps);
  const sleep = bundle.sleep;
  assert.ok(sleep, "the admin binding supplies sleep");
  let settled = false;
  const pending = sleep({ ms: 250 }).then(() => { settled = true; });
  await flushMicrotasks();
  assert.equal(settled, false, "a no-op sleep would already have resolved");
  t.mock.timers.tick(249);
  await flushMicrotasks();
  assert.equal(settled, false, "still pending 1 ms before the requested delay");
  t.mock.timers.tick(1);
  await pending;
  assert.equal(settled, true);
});

/** Lets already-resolved promise chains run; only `setTimeout` is mocked, so `setImmediate` is real. */
async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("tool toNewsletterSendPipelineDeps: unsubscribe deps and sleep present, launch gate follows newsletterSendingEnabled", async () => {
  const withToggle = toNewsletterSendPipelineDeps({ ...(sentinels({ newsletterSendingEnabled: sendingOn }) as unknown as NewsletterToolDeps), catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps });
  assert.deepEqual(withToggle.unsubscribe, buildUnsubscribeDeps({ deps: sentinels() as unknown as NewsletterRouteDeps }));
  assert.equal(typeof withToggle.sleep, "function");
  assert.equal(await withToggle.launchGateDeps.isSendingEnabled("ws"), true);

  const withoutToggle = toNewsletterSendPipelineDeps({ ...(sentinels() as unknown as NewsletterToolDeps), catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps });
  assert.equal(await withoutToggle.launchGateDeps.isSendingEnabled("ws"), false);
});

test("both bindings forward the same repos and ports by identity", () => {
  const raw = sentinels();
  const admin = toSendPipelineDeps(raw as unknown as NewsletterRouteDeps);
  const tool = toNewsletterSendPipelineDeps({ ...(raw as unknown as NewsletterToolDeps), catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps });
  for (const key of ["campaignRepo", "subscriptionRepo", "audienceSnapshotRepo", "sendRepo", "subscriberDirectory", "hooks", "mailer", "outbox", "bus", "clock", "ids"] as const) {
    assert.equal(admin[key], tool[key], key);
  }
  assert.deepEqual(admin.unsubscribe, tool.unsubscribe);
  assert.deepEqual(Object.keys(admin).sort(), Object.keys(tool).sort());
  assert.deepEqual(Object.keys(admin.launchGateDeps).sort(), Object.keys(tool.launchGateDeps).sort());
});

test("confirmation token hashing returns SHA-256 hex digests independently on each call", async () => {
  const bundle = buildConfirmationDeps({ deps: sentinels() as unknown as NewsletterRouteDeps });
  // Known vectors are independent of the builder's crypto implementation.
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(await bundle.hashToken({ raw: "abc" }), abc);
  assert.equal(await bundle.hashToken({ raw: "" }), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await bundle.hashToken({ raw: "abc" }), abc);
});
