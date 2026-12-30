import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file Covers the 15 Newsletter tools: catalog completeness (including the 4 deliberately
 * withheld send/schedule/resume operations and the card-gated import), published contracts, risk cross-check, the
 * ADR-021 authorization half (explicit-handler style — none of Newsletter's domain functions call
 * `authorize()` themselves; see `http/admin/newsletter.ts`'s own file header), and a multi-tool
 * workflow test proving the tools compose correctly in sequence.
 *
 * Uses the REAL in-memory Newsletter repo adapters and the real `saveCampaign`/`cancelCampaign`/
 * `pauseCampaign`/`saveList`/`archiveList`/`saveSubscription`/`unsubscribeSubscription`/
 * `issueConfirmationToken` domain functions, so "nothing was written" / "the campaign is actually
 * in draft" is asserted against real repo state, not a spy.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";

import { type AgentToolDefinition } from "@jini-ai/core";
import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import {
  InMemoryNewsletterAudienceSnapshotRepo,
  InMemoryNewsletterCampaignRepo,
  InMemoryNewsletterConfirmationTokenRepo,
  InMemoryNewsletterListRepo,
  InMemoryNewsletterSendRepo,
  InMemoryNewsletterSubscriptionRepo,
} from "@jini-ai/user-management/newsletter/repo.memory";
import type { CampaignRecord, NewsletterListRow, SubscriptionRow } from "@jini-ai/user-management/newsletter/types";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeNewsletterTools } from "../../features/newsletter/tool-registrations.js";
import { contributeNewsletterImportTools, newsletterImportCatalog } from "../../features/newsletter/import-tool.js";
import { TOOL_APPROVAL_POLICY } from "../../contracts/headless/index.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { approvedToolExchange } from "./fixtures/approved-tool-exchange.js";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeNewsletterTools() });
contributions.contributors.register({ contribution: contributeNewsletterImportTools() });

const WORKSPACE_ID = "ws-newsletter-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function counterIdGen() {
  let n = 0;
  return { newId: () => `id-${++n}` };
}

function seedCampaign(overrides: Partial<CampaignRecord> = {}): CampaignRecord {
  return {
    id: overrides.id ?? "campaign-1",
    workspaceId: WORKSPACE_ID,
    status: "draft",
    subject: "Original subject",
    preheader: null,
    fromName: "Ops",
    fromEmail: "ops@example.test",
    replyTo: "ops@example.test",
    listId: overrides.listId ?? "list-1",
    scheduledAt: null,
    sendStartedAt: null,
    audienceSnapshotId: null,
    counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 },
    version: 1,
    createdByPrincipal: PRINCIPAL_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function seedList(overrides: Partial<NewsletterListRow> = {}): NewsletterListRow {
  return {
    id: overrides.id ?? "list-1",
    workspaceId: WORKSPACE_ID,
    name: "All subscribers",
    slug: "all-subscribers",
    isDefault: false,
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function seedSubscription(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    id: overrides.id ?? "subscription-1",
    workspaceId: WORKSPACE_ID,
    listId: overrides.listId ?? "list-1",
    subscriberId: overrides.subscriberId ?? "subscriber-1",
    status: "pending",
    source: "admin",
    consentRevisionIdAtSubscribe: null,
    subscribedAt: null,
    unsubscribedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const newsletterCampaignRepo = new InMemoryNewsletterCampaignRepo();
  const newsletterListRepo = new InMemoryNewsletterListRepo();
  const newsletterSubscriptionRepo = new InMemoryNewsletterSubscriptionRepo();
  const newsletterAudienceSnapshotRepo = new InMemoryNewsletterAudienceSnapshotRepo();
  const newsletterSendRepo = new InMemoryNewsletterSendRepo();
  const newsletterConfirmationTokenRepo = new InMemoryNewsletterConfirmationTokenRepo();

  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW };
  const idGen = counterIdGen();

  const authorizeCalls: Array<Record<string, unknown>> = [];
  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };

  const sentMail: unknown[] = [];
  const mailer = {
    capabilities: () => ({ maxBatchSize: 1 }),
    send: async (message: unknown) => {
      sentMail.push(message);
      return { accepted: true };
    },
    sendBatch: async () => [],
  };

  const contacts = new Map<string, { subscriberId: string; workspaceId: string; email: string; emailDeliverable: boolean }>([
    ["subscriber-1", { subscriberId: "subscriber-1", workspaceId: WORKSPACE_ID, email: "subscriber1@example.test", emailDeliverable: true }],
  ]);
  const newsletterSubscriberDirectory = {
    getContact: async (required: { subscriberId: string }) => contacts.get(required.subscriberId) ?? null,
    getContacts: async () => [],
  };

  const originRegistry = {
    canonicalOrigin: async () => ({ scheme: "https" as const, host: "example.test", verifiedAt: NOW, source: "manual" as const }),
    isSameOriginOrAllowed: () => true,
  };

  const deps = {
    workspaceId: WORKSPACE_ID,
    clock,
    idGen,
    authorize,
    newsletterReady: Promise.resolve(),
    newsletterCampaignRepo,
    newsletterListRepo,
    newsletterSubscriptionRepo,
    newsletterAudienceSnapshotRepo,
    newsletterSendRepo,
    newsletterConfirmationTokenRepo,
    newsletterSubscriberDirectory,
    mailer,
    // The fake reports no non-delivering driver, so a send needs the site's configured sender.
    mailSenderIdentity: { resolve: async () => ({ email: "hello@example.test", name: "Example Site" }) },
    membersConsentCapability: null,
    originRegistry,
  };

  return {
    deps: deps as unknown as RegistryDepsWithoutLimiter,
    newsletterCampaignRepo,
    newsletterListRepo,
    newsletterSubscriptionRepo,
    newsletterSendRepo,
    newsletterConfirmationTokenRepo,
    authorizeCalls,
    sentMail,
  };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

/** Before resends required approval, ordinary opt-in acknowledgement ran directly.
 * Subscriber privacy and token supersession are the newsletter owner's responsibility,
 * independent of approval transport. These assertions exercise delivery after the operator answers. */
async function resendAfterApproval(deps: RegistryDepsWithoutLimiter, subscriptionId: string): Promise<unknown> {
  const toolId = "newsletter_resend_confirmation";
  const { surfaces, confirm } = approvedToolExchange({ principalId: PRINCIPAL_ID, toolId });
  const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces, options: { contributions } })
    .find(r => r.descriptor.id === toolId);
  assert.ok(tool, "expected 'newsletter_resend_confirmation' to be wired");
  const result = await tool.handler(executionContext({ subscriptionId }), { emitSurface: confirm });
  assert.equal(surfaces.surfaceExchanges.size(), 0);
  return result;
}

/** Creating a subscription sends mail, so the host asks first; answer the card as the operator would.
 * Every other tool here runs as wired, without a card channel. */
async function invokeWired(toolId: string, deps: RegistryDepsWithoutLimiter, ctx: ToolExecutionContext): Promise<unknown> {
  if (toolId !== "newsletter_create_subscription") return wired(newsletterWiredId(toolId), deps).handler(ctx);
  const { surfaces, confirm } = approvedToolExchange({ principalId: PRINCIPAL_ID, toolId });
  const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces, options: { contributions } })
    .find(r => r.descriptor.id === toolId);
  assert.ok(tool, "expected 'newsletter_create_subscription' to be wired");
  return tool.handler(ctx, { emitSurface: confirm });
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = [...newsletterImportCatalog, ...newsletterAgentToolCatalog].find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

// newsletter_get_campaign/newsletter_list_campaigns merge into content_read.newsletter_campaign,
// and newsletter_list_lists collapses 1:1 into content_read.newsletter_list (2026-09-08, see
// assistant/content-read-tool.ts). newsletter_list_subscriptions/newsletter_list_send_log are Tier 2
// (need a required parent-scoping filter) and are DELIBERATELY untouched by that collapse.
const NEWSLETTER_COLLAPSED_ID: Readonly<Record<string, string>> = {
  newsletter_get_campaign: "content_read.newsletter_campaign",
  newsletter_list_campaigns: "content_read.newsletter_campaign",
  newsletter_list_lists: "content_read.newsletter_list",
};

function newsletterWiredId(toolId: string): string {
  return NEWSLETTER_COLLAPSED_ID[toolId] ?? toolId;
}

function newsletterRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("newsletter_") || Object.values(NEWSLETTER_COLLAPSED_ID).includes(r.descriptor.id))
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const resolvedId = newsletterWiredId(toolId);
  const found = newsletterRegistrations(deps).get(resolvedId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

// The 14 DESIGNED tools, keyed by their OLD id — still the source for permission declarations
// (catalogEntry) and for authorize()-loop coverage below. `newsletterWiredId` maps the 3 collapsed
// ones (newsletter_get_campaign/newsletter_list_campaigns/newsletter_list_lists) onto their new,
// shared or 1:1 content_read id when actually calling `wired(...)`.
const EXPECTED_TOOL_IDS = [
  "newsletter_archive_list",
  "newsletter_cancel_campaign",
  "newsletter_create_campaign",
  "newsletter_create_list",
  "newsletter_create_subscription",
  "newsletter_get_campaign",
  "newsletter_import_subscriptions",
  "newsletter_list_campaigns",
  "newsletter_list_lists",
  "newsletter_list_send_log",
  "newsletter_list_subscriptions",
  "newsletter_pause_campaign",
  "newsletter_remove_subscription",
  "newsletter_resend_confirmation",
  "newsletter_update_campaign",
].sort();

// The distinct ids actually WIRED: 15 designed tools, with get+list sharing one content_read id = 14.
const EXPECTED_WIRED_IDS = [...new Set(EXPECTED_TOOL_IDS.map(newsletterWiredId))].sort();

const WITHHELD_TOOL_IDS = [
  "newsletter_send_campaign",
  "newsletter_send_test_campaign",
  "newsletter_schedule_campaign",
  "newsletter_resume_campaign",
];

// ---------------------------------------------------------------------------
// 1. Catalog completeness — exactly 14 tools, the 4 send/schedule/resume ones absent
// ---------------------------------------------------------------------------

test("exactly the 15 designed Newsletter tools are wired", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...newsletterRegistrations(deps).keys()].sort(), EXPECTED_WIRED_IDS);
  assert.equal(EXPECTED_TOOL_IDS.length, 15, "14 package catalog entries plus the import, which the host's own tool replaces");
  assert.equal(EXPECTED_WIRED_IDS.length, 14, "14 distinct wired ids: 15 minus the get+list merge (-1)");
});

test("none of the 4 withheld send/schedule/resume operations are wired OR even catalogued", () => {
  const { deps } = fakeRouteDeps();
  const wiredIds = new Set(newsletterRegistrations(deps).keys());
  const catalogueIds = new Set(newsletterAgentToolCatalog.map((tool) => tool.name));
  for (const id of WITHHELD_TOOL_IDS) {
    assert.equal(wiredIds.has(id), false, `'${id}' must not be wired — real-world send/launch side effect`);
    assert.equal(catalogueIds.has(id), false, `'${id}' must not even be catalogued — an unwired-but-catalogued entry is still advertised by the ADR-014 tool filter`);
  }
});

test("no wired tool description implies it can send/schedule/resume a real campaign send", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of newsletterRegistrations(deps)) {
    if (id === "newsletter_pause_campaign") continue; // legitimately describes HALTING a send
    assert.ok(registration.descriptor.description, `${id} must publish a description`);
    const claim = registration.descriptor.description.replace(/\b(never|no|not|cannot|nothing)\b[^.;—]*/gi, "");
    assert.equal(/\bsends? (the )?campaign\b|\bschedules? (the )?campaign\b|\bresumes? sending\b/i.test(claim), false, `'${id}' must not claim to send/schedule/resume a real campaign send`);
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts + risk metadata
// ---------------------------------------------------------------------------

test("every wired Newsletter registration publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  // Collapsed content_read.* ids excluded: their catalog entry lives in assistant/content-read-tool.ts,
  // not newsletterAgentToolCatalog — already cross-checked against ITS OWN catalog at construction time.
  for (const [id, registration] of newsletterRegistrations(deps)) {
    if (id.startsWith("content_read.")) continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).inputSchema);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).description);
  }
});

test("the real Newsletter catalog and tool-registrations' independent risk classification agree", () => {
  const { deps } = fakeRouteDeps();
  for (const id of newsletterRegistrations(deps).keys()) {
    if (id.startsWith("content_read.")) continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a Newsletter catalog entry cannot downgrade its own risk", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "newsletter_create_campaign", catalogEntry: { ...catalogEntry("newsletter_create_campaign"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every Newsletter registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of newsletterRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 3. Authorization — every tool checks its declared permission before any effect
// ---------------------------------------------------------------------------

function toolInputs(fixtures: { listId: string; campaignId: string; subscriptionId: string }): Record<string, Record<string, unknown>> {
  return {
    newsletter_list_campaigns: {},
    newsletter_get_campaign: { campaignId: fixtures.campaignId },
    newsletter_list_lists: {},
    newsletter_list_subscriptions: { listId: fixtures.listId },
    newsletter_list_send_log: { campaignId: fixtures.campaignId },
    newsletter_create_campaign: { subject: "Hello", fromName: "Ops", fromEmail: "ops@example.test", replyTo: "ops@example.test", listId: fixtures.listId },
    newsletter_update_campaign: { campaignId: fixtures.campaignId, subject: "Updated subject" },
    newsletter_cancel_campaign: { campaignId: fixtures.campaignId },
    newsletter_pause_campaign: { campaignId: fixtures.campaignId },
    newsletter_create_list: { name: "VIP", slug: "vip" },
    newsletter_archive_list: { listId: fixtures.listId },
    newsletter_create_subscription: { listId: fixtures.listId, subscriberId: "subscriber-1" },
    newsletter_import_subscriptions: { listId: fixtures.listId, subscriberIds: ["subscriber-1"] },
    newsletter_remove_subscription: { listId: fixtures.listId, subscriptionId: fixtures.subscriptionId },
    newsletter_resend_confirmation: { subscriptionId: fixtures.subscriptionId },
  };
}

test("every wired Newsletter tool has an input fixture — a newly wired tool must be added here", () => {
  const { deps } = fakeRouteDeps();
  const fixtures = { listId: "list-1", campaignId: "campaign-1", subscriptionId: "subscription-1" };
  assert.deepEqual(
    [...newsletterRegistrations(deps).keys()].sort(),
    [...new Set(Object.keys(toolInputs(fixtures)).map(newsletterWiredId))].sort(),
  );
});

for (const toolId of EXPECTED_TOOL_IDS) {
  test(`${toolId}: calls authorize() with its catalog's declared permission before any effect`, async () => {
    const { deps, newsletterCampaignRepo, newsletterListRepo, newsletterSubscriptionRepo, authorizeCalls } = fakeRouteDeps();
    await newsletterCampaignRepo.saveCampaignRow(seedCampaign());
    await newsletterListRepo.save(seedList());
    await newsletterSubscriptionRepo.save(seedSubscription());
    authorizeCalls.length = 0;

    const fixtures = { listId: "list-1", campaignId: "campaign-1", subscriptionId: "subscription-1" };
    await invokeWired(toolId, deps, executionContext(toolInputs(fixtures)[toolId]))
      .catch(() => undefined); // a domain-level rejection past the gate is not this test's concern

    assert.equal(authorizeCalls.length, 1, "exactly one authorization evaluation");
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0].permission, catalogEntry(toolId).authorization.permission);
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  });

  test(`${toolId}: a denied principal is refused with the real reason and writes nothing`, async () => {
    const { deps, newsletterCampaignRepo, newsletterListRepo, newsletterSubscriptionRepo, newsletterConfirmationTokenRepo, sentMail } = fakeRouteDeps({ allow: false });
    await newsletterCampaignRepo.saveCampaignRow(seedCampaign());
    await newsletterListRepo.save(seedList());
    await newsletterSubscriptionRepo.save(seedSubscription());

    const tokenWrites: unknown[] = [];
    const saveToken = newsletterConfirmationTokenRepo.save.bind(newsletterConfirmationTokenRepo);
    newsletterConfirmationTokenRepo.save = async (row) => { tokenWrites.push(row); await saveToken(row); };
    const beforeTokens = await newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "subscription-1" });
    const beforeCampaigns = await newsletterCampaignRepo.list({ workspaceId: WORKSPACE_ID });
    const beforeLists = await newsletterListRepo.list({ workspaceId: WORKSPACE_ID });
    const beforeSubs = await newsletterSubscriptionRepo.list({ workspaceId: WORKSPACE_ID, listId: "list-1" });

    const fixtures = { listId: "list-1", campaignId: "campaign-1", subscriptionId: "subscription-1" };
    await assert.rejects(
      () => invokeWired(toolId, deps, executionContext(toolInputs(fixtures)[toolId])),
      (error: unknown) => {
        // `withModelFacingErrors` (tool-registrations.ts) reclassifies the kit's `ForbiddenError`
        // into a `ToolInputError` prefixed `NEWSLETTER_FORBIDDEN:` so the real reason reaches the
        // model instead of the SEC-005-redacted `INTERNAL_ERROR` a non-`ToolInputError` collapses
        // into — the 2026-09-16 "always say the real reason" sweep, matching what
        // `tool-registrations.widgets-authorization.test.ts` already pins for Widgets. The
        // behavioural guarantee this test exists for is unchanged and still asserted below: the
        // call is refused and nothing is written.
        assert.ok(error instanceof ToolInputError, `expected ToolInputError (ForbiddenError wrapped), got ${String(error)}`);
        assert.match((error as Error).message, /^NEWSLETTER_FORBIDDEN: /);
        assert.match((error as Error).message, new RegExp(PRINCIPAL_ID));
        return true;
      },
    );

    assert.deepEqual(tokenWrites, [], "denied tools must not mint or supersede confirmation tokens");
    assert.deepEqual(await newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "subscription-1" }), beforeTokens);
    assert.deepEqual(sentMail, []);
    assert.deepEqual(await newsletterCampaignRepo.list({ workspaceId: WORKSPACE_ID }), beforeCampaigns);
    assert.deepEqual(await newsletterListRepo.list({ workspaceId: WORKSPACE_ID }), beforeLists);
    assert.deepEqual(await newsletterSubscriptionRepo.list({ workspaceId: WORKSPACE_ID, listId: "list-1" }), beforeSubs);
  });
}

test("newsletter_get_campaign: an unknown campaign id reaches the model as NEWSLETTER_CAMPAIGN_NOT_FOUND, not a redacted 500", async () => {
  const { deps } = fakeRouteDeps();
  // Was `NewsletterCampaignNotFoundError`; now the `ToolInputError` `withModelFacingErrors` wraps it
  // in, so the real reason survives the delegated-tool transport. Same failure, said out loud.
  await assert.rejects(
    () => wired("content_read.newsletter_campaign", deps).handler(executionContext({ campaignId: "nope" })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
      assert.equal((error as Error).message, "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign nope was not found");
      return true;
    },
  );
});

test("newsletter_remove_subscription: a subscriptionId belonging to a different list is refused as not-found, not cross-list removed", async () => {
  const { deps, newsletterListRepo, newsletterSubscriptionRepo } = fakeRouteDeps();
  await newsletterListRepo.save(seedList({ id: "list-1" }));
  await newsletterListRepo.save(seedList({ id: "list-2", slug: "second" }));
  await newsletterSubscriptionRepo.save(seedSubscription({ id: "sub-1", listId: "list-1" }));
  const before = await newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: "sub-1" });

  await assert.rejects(
    () => wired("newsletter_remove_subscription", deps).handler(executionContext({ listId: "list-2", subscriptionId: "sub-1" })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${String(error)}`);
      assert.equal((error as Error).message, "NEWSLETTER_SUBSCRIPTION_NOT_FOUND: subscription sub-1 was not found");
      return true;
    },
  );
  assert.deepEqual(await newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: "sub-1" }), before);
});

test("newsletter_resend_confirmation: sends the confirmation link, preserving the subscription while superseding prior tokens", async () => {
  const { deps, newsletterSubscriptionRepo, newsletterConfirmationTokenRepo, sentMail } = fakeRouteDeps();
  await newsletterSubscriptionRepo.save(seedSubscription({ id: "sub-1", subscriberId: "subscriber-1" }));

  const before = await newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: "sub-1" });
  await resendAfterApproval(deps, "sub-1");
  const [prior] = await newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "sub-1" });
  sentMail.length = 0;
  const result = await resendAfterApproval(deps, "sub-1");
  // The acknowledgement now also says mail delivery is available; see the
  // newsletter_resend_confirmation catalog description in features/newsletter/agent-tools.ts.
  assert.deepEqual(result, { delivered: true, mailDeliveryAvailable: true });
  assert.equal(sentMail.length, 1);
  const message = sentMail[0] as { to: { email: string }; from: unknown; html: string; text: string };
  assert.equal(message.to.email, "subscriber1@example.test");
  assert.deepEqual(message.from, { email: "hello@example.test", name: "Example Site" }, "the tool path must send from the site's configured sender");
  const link = message.html.match(/href="(https:\/\/example.test\/newsletter\/confirm\?token=[a-f0-9]{64})"/);
  assert.ok(link);
  assert.ok(message.text.includes(link[1]));
  assert.deepEqual(await newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: "sub-1" }), before);
  assert.equal((await newsletterConfirmationTokenRepo.findById({ workspaceId: WORKSPACE_ID, id: prior.id }))?.consumedAt, NOW);
  const tokens = await newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "sub-1" });
  assert.equal(tokens.length, 1);
  assert.notEqual(tokens[0].id, prior.id);
});

test("newsletter_resend_confirmation: unknown subscription writes no token or mail", async () => {
  const { deps, newsletterConfirmationTokenRepo, sentMail } = fakeRouteDeps();
  // An unknown subscription gets the same constant acknowledgement as a real one, so the tool is
  // not an enumeration oracle (catalog description in features/newsletter/agent-tools.ts; pinned
  // by features/newsletter/__tests__/delivery-tools.test.ts "hides missing contacts").
  assert.deepEqual(await resendAfterApproval(deps, "unknown"), { delivered: true, mailDeliveryAvailable: true });
  assert.deepEqual(await newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "unknown" }), []);
  assert.deepEqual(sentMail, []);
});

test("newsletter_resend_confirmation: an already subscribed contact retains its consent and status", async () => {
  const { deps, newsletterSubscriptionRepo } = fakeRouteDeps();
  const before = seedSubscription({ status: "subscribed", subscribedAt: NOW, consentRevisionIdAtSubscribe: "consent-1" });
  await newsletterSubscriptionRepo.save(before);
  assert.deepEqual(await resendAfterApproval(deps, before.id), { delivered: true, mailDeliveryAvailable: true });
  assert.deepEqual(await newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: before.id }), before);
});

test("newsletter list tools return only rows from the requested list or campaign", async () => {
  const { deps, newsletterSubscriptionRepo, newsletterSendRepo, newsletterCampaignRepo } = fakeRouteDeps();
  await newsletterSubscriptionRepo.save(seedSubscription());
  await newsletterSubscriptionRepo.save(seedSubscription({ id: "foreign-sub", listId: "list-2" }));
  await newsletterSubscriptionRepo.save(seedSubscription({ id: "foreign-workspace", workspaceId: "other-ws" }));
  const subscriptions = await wired("newsletter_list_subscriptions", deps).handler(executionContext({ listId: "list-1" })) as { subscriptions: { id: string }[] };
  assert.deepEqual(subscriptions.subscriptions.map(row => row.id), ["subscription-1"]);
  await newsletterCampaignRepo.saveCampaignRow(seedCampaign());
  const send = { id: "send-1", workspaceId: WORKSPACE_ID, campaignId: "campaign-1", audienceSnapshotId: "snapshot-1", subscriberId: "subscriber-1", recipientEmail: "subscriber1@example.test", status: "delivered" as const, attempts: 1, idempotencyKey: "key-1", providerMessageId: "provider-1", lastError: null, nextAttemptAt: null, createdAt: NOW, updatedAt: NOW };
  await newsletterSendRepo.save(send);
  await newsletterSendRepo.save({ ...send, id: "foreign-send", campaignId: "campaign-2", idempotencyKey: "key-2" });
  await newsletterSendRepo.save({ ...send, id: "foreign-workspace-send", workspaceId: "other-ws", idempotencyKey: "key-3" });
  const result = await wired("newsletter_list_send_log", deps).handler(executionContext({ campaignId: "campaign-1" }));
  assert.deepEqual(result, { sends: [{ id: send.id, subscriberId: send.subscriberId, recipientEmail: send.recipientEmail, status: send.status, attempts: 1, providerMessageId: send.providerMessageId, lastError: null, nextAttemptAt: null, updatedAt: NOW }], nextCursor: null, truncated: false }, "the requested campaign's single send is complete");
});

// ---------------------------------------------------------------------------
// 4. Multi-tool workflow: create a list, then create/edit/cancel a campaign against it
// ---------------------------------------------------------------------------

test("workflow: newsletter_create_list -> newsletter_create_campaign -> newsletter_update_campaign -> newsletter_get_campaign -> newsletter_cancel_campaign chains correctly", async () => {
  const { deps, newsletterCampaignRepo, newsletterListRepo } = fakeRouteDeps();

  // Step 1: create a new list (a real admin task before composing a campaign for it).
  const listResult = (await wired("newsletter_create_list", deps).handler(executionContext({ name: "Product Updates", slug: "product-updates" }))) as {
    list: { id: string; slug: string; isDefault: boolean };
  };
  assert.equal(listResult.list.slug, "product-updates");
  assert.equal(listResult.list.isDefault, false, "an admin-created list is never the default");

  // Step 2: create a campaign draft using EXACTLY the listId the create_list call returned.
  const createResult = (await wired("newsletter_create_campaign", deps).handler(
    executionContext({
      subject: "Q3 roadmap",
      fromName: "Product Team",
      fromEmail: "product@example.test",
      replyTo: "product@example.test",
      listId: listResult.list.id,
    }),
  )) as { campaign: { id: string; status: string; listId: string; version: number } };
  assert.equal(createResult.campaign.status, "draft");
  assert.equal(createResult.campaign.listId, listResult.list.id, "the campaign must target the list just created, not a hardcoded id");
  assert.equal(createResult.campaign.version, 1);

  // Step 3: edit the campaign's subject using the campaignId the create call returned — a partial
  // patch, so fromName/fromEmail/replyTo/listId must survive unchanged.
  const updateResult = (await wired("newsletter_update_campaign", deps).handler(
    executionContext({ campaignId: createResult.campaign.id, subject: "Q3 roadmap (revised)" }),
  )) as { campaign: { id: string; subject: string; listId: string; fromEmail: string; version: number } };
  assert.equal(updateResult.campaign.subject, "Q3 roadmap (revised)");
  assert.equal(updateResult.campaign.listId, listResult.list.id, "an omitted field in the patch must keep its prior value");
  assert.equal(updateResult.campaign.fromEmail, "product@example.test");
  assert.equal(updateResult.campaign.version, 2, "editing must bump the optimistic-concurrency version");

  // Step 4: re-read via get_campaign and confirm it reflects step 3's write, not stale state.
  const getResult = (await wired("content_read.newsletter_campaign", deps).handler(executionContext({ campaignId: createResult.campaign.id }))) as {
    campaign: { subject: string; version: number };
  };
  assert.equal(getResult.campaign.subject, "Q3 roadmap (revised)");
  assert.equal(getResult.campaign.version, 2);

  // Step 5: cancel the campaign — the safety/rollback action, never a send trigger.
  const cancelResult = (await wired("newsletter_cancel_campaign", deps).handler(executionContext({ campaignId: createResult.campaign.id }))) as {
    campaign: { status: string; version: number };
  };
  assert.equal(cancelResult.campaign.status, "canceled");

  // Step 6: confirm end-to-end consistency across BOTH repos the workflow touched.
  const storedCampaign = await newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: createResult.campaign.id });
  assert.equal(storedCampaign?.status, "canceled");
  assert.equal(storedCampaign?.subject, "Q3 roadmap (revised)");
  assert.equal(storedCampaign?.listId, listResult.list.id);

  const storedList = await newsletterListRepo.findById({ workspaceId: WORKSPACE_ID, id: listResult.list.id });
  assert.equal(storedList?.status, "active", "canceling the campaign must not affect the list it targeted");
});

/** The import bound to a real exchange store that answers its card with `decision`. */
async function importFixture() {
  const routes = fakeRouteDeps();
  await routes.newsletterListRepo.save(seedList());
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange-import" }, defaultChannel: "mcp-ui" });
  const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: routes.deps }), {
    surfaces: { surfaceExchanges: surfaces }, options: { contributions },
  }).find((r) => r.descriptor.id === "newsletter_import_subscriptions")!;
  const cards: string[] = [];
  const answer = (decision: "confirm" | "cancel", { subscriberIds = ["subscriber-1", "nobody"], signal }: { subscriberIds?: string[]; signal?: AbortSignal } = {}) => tool.handler({ ...executionContext({ listId: "list-1", subscriberIds }), ...(signal ? { signal } : {}) }, {
    emitSurface: async (surface: unknown) => {
      cards.push(JSON.stringify(surface));
      setImmediate(() => { surfaces.deliver({ exchangeId: "exchange-import", principalId: PRINCIPAL_ID, params: { decision } }, { toolId: "newsletter_import_subscriptions" }); });
    },
  });
  const stored = async () => (await routes.newsletterSubscriptionRepo.list({ workspaceId: WORKSPACE_ID, listId: "list-1" })).items;
  return { ...routes, answer, cards, stored };
}

test("newsletter_import_subscriptions: needs a confirmation card, and cancelling it imports and mails nothing", async () => {
  assert.deepEqual(TOOL_APPROVAL_POLICY.newsletter_import_subscriptions, { class: "escalation", confirmation: "plan" });
  const f = await importFixture();
  const result = await f.answer("cancel") as { imported: boolean };
  assert.equal(result.imported, false);
  assert.deepEqual(await f.stored(), []);
  assert.deepEqual(f.sentMail, []);
});

test("newsletter_import_subscriptions: the card states the count; confirming adds the members and reports the rest", async () => {
  const f = await importFixture();
  const result = await f.answer("confirm") as { createdCount: number; failed: { subscriberId: string; code: string }[] };
  assert.equal(f.cards.length, 1);
  assert.match(f.cards[0]!, /Subscribers to import/);
  assert.equal(result.createdCount, 1);
  assert.deepEqual(result.failed.map((row) => [row.subscriberId, row.code]), [["nobody", "NEWSLETTER_SUBSCRIBER_NOT_FOUND"]]);
  assert.equal((await f.stored()).length, 1);
  assert.equal(f.sentMail.length, 1, "one confirmation email, for the one new subscriber");
});

test("newsletter_import_subscriptions: Stop after approval ends the import and says how many ids were left", async () => {
  const f = await importFixture();
  const stop = new AbortController();
  f.deps.mailer.send = async () => { stop.abort(); return { ok: true, providerMessageId: "m-1", acceptedAt: "2026-01-01T00:00:00.000Z" }; };
  const subscriberIds = ["subscriber-1", ...Array.from({ length: 24 }, (_, index) => `nobody-${index}`)];
  const result = await f.answer("confirm", { subscriberIds, signal: stop.signal }) as { stopped: boolean; notProcessedCount: number; failed: { subscriberId: string }[] };
  assert.equal(result.stopped, true);
  assert.equal(result.notProcessedCount, 15);
  assert.deepEqual(result.failed.map((row) => row.subscriberId), subscriberIds.slice(1, 10));
});

test("newsletter_import_subscriptions: a refused confirmation email is reported, not counted as sent", async () => {
  const f = await importFixture();
  f.deps.mailer.send = async () => ({ ok: false, retryable: false, errorCode: "MAILBOX_UNAVAILABLE", message: "mailbox unavailable" });
  const result = await f.answer("confirm") as { createdCount: number; undelivered?: { subscriberId: string }[]; note?: string };
  assert.equal(result.createdCount, 1);
  assert.deepEqual(result.undelivered?.map((row) => row.subscriberId), ["subscriber-1"]);
  assert.match(result.note ?? "", /did not receive a link/);
});
