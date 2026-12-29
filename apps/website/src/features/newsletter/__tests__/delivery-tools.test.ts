import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps } from "../deps-builders.js";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import assert from "node:assert/strict";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import test from "node:test";
import { createContributionRegistry, ToolInputError, type ToolExecutionOptions, type ToolExecutionContext } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { MCP_UI_REDEEMABLE_TOOL_IDS } from "#src/assistant/mcp-ui-tool-calls";
import { createHookRegistry } from "@jini-ai/user-management/newsletter/hooks";
import { InMemoryNewsletterAudienceSnapshotRepo, InMemoryNewsletterCampaignRepo, InMemoryNewsletterConfirmationTokenRepo, InMemoryNewsletterListRepo, InMemoryNewsletterSendRepo, InMemoryNewsletterSubscriptionRepo } from "@jini-ai/user-management/newsletter/repo.memory";
import { newsletterDeliveryDerivedRisk } from "@jini-ai/user-management/newsletter/delivery/tool-registrations";
import { buildNewsletterDeliveryRegistrations, contributeNewsletterDeliveryTools } from "../delivery/tool-registrations.js";
import type { BoundNewsletterDeliveryToolDeps as NewsletterDeliveryToolDeps } from "@jini-ai/user-management/newsletter/delivery/tool-bindings";
import { buildNewsletterRegistrations } from "../tool-registrations.js";
import { handleSendBatchClaimed, SEND_BATCH_CLAIMED_EVENT } from "@jini-ai/user-management/newsletter/send-pipeline";
import type { SendBatchJob } from "@jini-ai/user-management/newsletter/ports";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { installFirstPartyToolContributors } from "#src/server/runtime/composition/tool-catalog-manifest";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { executeRegisteredTool } from "#src/assistant/__tests__/fixtures/execute-registered-tool";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import type { DerivedToolContributor, ToolContributor } from "#src/assistant/index";


const NOW = "2026-10-01T00:00:00.000Z";
const MAIL_OFF = "NEWSLETTER_MAIL_OFF: Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins before sending newsletters. Nothing was sent or scheduled.";

function confirmationExchangeId(surface: unknown): string {
  const card = surface as { payload: { resource: { resource: { text: string } } } };
  const id = card.payload.resource.resource.text.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
  assert.ok(id, "the rendered approval contains its exchange id");
  return id;
}

async function fixture(driver = "smtp", status = "draft") {
  let id = 0;
  const messages: unknown[] = [];
  const deps: NewsletterDeliveryToolDeps = {
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "matched" }),
    clock: { nowIso: () => NOW }, idGen: { newId: () => `id-${++id}` },
    outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(),
    mailer: { capabilities: () => ({ driver, maxBatchSize: 1, supportsAttachments: false, supportsIdempotencyKey: true, supportsWebhookFeedback: false }), sendBatch: async () => [], send: async (message) => { messages.push(message); return { ok: true, providerMessageId: "provider-1", acceptedAt: NOW }; } },
    originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "example.com", port: 443, verifiedAt: NOW, source: "workspace-setting" }), isAllowedEgressTarget: async () => true, isAllowedRedirectTarget: async () => true },
    newsletterReady: Promise.resolve(), newsletterCampaignRepo: new InMemoryNewsletterCampaignRepo(),
    newsletterListRepo: new InMemoryNewsletterListRepo(), newsletterSubscriptionRepo: new InMemoryNewsletterSubscriptionRepo(),
    newsletterAudienceSnapshotRepo: new InMemoryNewsletterAudienceSnapshotRepo(), newsletterSendRepo: new InMemoryNewsletterSendRepo(),
    newsletterConfirmationTokenRepo: new InMemoryNewsletterConfirmationTokenRepo(),
    newsletterSubscriberDirectory: { getContact: async () => null, getContacts: async () => [] },
    newsletterHooks: createHookRegistry(), membersConsentCapability: null,
    // Real route deps carry this key; campaign mail signs its unsubscribe link with it.
    ...{ newsletterKeyring: new InMemoryKeyring() },
    // A delivering driver needs the site's configured sender (`platform/mail/sender-identity.ts`).
    mailSenderIdentity: { resolve: async () => ({ email: "hello@example.com", name: "Example Site" }) },
    ownerPrincipalId: Promise.resolve("owner"), userRepo: { findByPrincipalId: async (input) => { assert.deepEqual(input, { workspaceId: "ws", principalId: "owner" }); return { workspaceId: "ws", principalId: "owner", username: "owner", passwordHash: "hash", version: 1, email: "owner@example.com" }; } },
  };
  await deps.newsletterListRepo.save({ id: "list", workspaceId: "ws", name: "Readers", slug: "readers", isDefault: false, status: "active", createdAt: NOW, updatedAt: NOW });
  await deps.newsletterCampaignRepo.saveCampaignRow({ id: "campaign", workspaceId: "ws", status: status as "draft", subject: "October news", preheader: "Preview", fromName: "Editor", fromEmail: "sender@example.com", replyTo: "reply@example.com", listId: "list", scheduledAt: null, sendStartedAt: null, audienceSnapshotId: null, counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: "owner", createdAt: NOW, updatedAt: NOW });
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  // The host builder spreads its deps (3ba1492e), so built tools hold a snapshot. Tests swap deps
  // fields to model live state (a permission revoked while a card is open, sending switched on), so
  // each call builds from a view whose functions forward to the CURRENT deps: a swap made before the
  // call or mid-exchange reaches the tools the way live state does in production.
  const current = deps as unknown as Record<string, unknown>;
  const liveDeps = () => Object.fromEntries(Object.entries(current).map(([key, value]) => [key,
    typeof value === "function" ? (...args: unknown[]) => (current[key] as (...a: unknown[]) => unknown)(...args) : value])) as unknown as NewsletterDeliveryToolDeps;
  const build = () => new Map(buildNewsletterDeliveryRegistrations(liveDeps(), { surfaceExchanges: store }).map((tool) => [tool.descriptor.id, tool]));
  const tools = build();
  const call = (toolId: string, input: unknown = { campaignId: "campaign" }, extra: Partial<ToolExecutionContext> & ToolExecutionOptions = {}) => {
    // Tests may add other domains' tools to `tools`; delivery tools always come from a fresh build.
    const tool = build().get(toolId) ?? tools.get(toolId);
    assert.ok(tool, `expected ${toolId} to be registered`);
    const { emitSurface, ...context } = extra;
    // Content and delivery assertions exercise the post-card send; explicit emitters test the decision itself.
    const emit = emitSurface ?? (["newsletter_resend_confirmation", "newsletter_send_test"].includes(toolId)
      ? async (surface: unknown) => { store.deliver({ exchangeId: confirmationExchangeId(surface), principalId: "operator", params: { decision: "confirm" } }, { toolId }); }
      : undefined);
    return tool.handler({ executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input, signal: new AbortController().signal, ...context }, { emitSurface: emit });
  };
  const raise = async (toolId: string, input: unknown = { campaignId: "campaign" }, extra: Partial<ToolExecutionContext> = {}) => {
    let emitted!: (value: unknown) => void;
    const emission = new Promise<unknown>((resolve) => { emitted = resolve; });
    const pending = call(toolId, input, { ...extra, emitSurface: async (value) => { emitted(value); } });
    const surface = await Promise.race([emission, pending.then(() => assert.fail(`${toolId} completed without its confirmation card`))]) as { payload: { resource: { resource: { text: string } } } };
    const html = surface.payload.resource.resource.text;
    const exchangeId = confirmationExchangeId(surface);
    return { pending, html, answer: (params: Record<string, unknown>, principalId = "operator", callbackTool = toolId) => store.deliver({ exchangeId, principalId, params }, { toolId: callbackTool }) };
  };
  return { deps, tools, store, messages, call, raise };
}

test("delivery tools are registered as durable writes with independently derived risk", async () => {
  const h = await fixture();
  assert.deepEqual([...h.tools.keys()].sort(), ["newsletter_resume_campaign", "newsletter_schedule_campaign", "newsletter_send_campaign", "newsletter_send_test"]);
  for (const [id, tool] of h.tools) {
    assert.equal(tool.descriptor.readOnly, false);
    assert.equal(newsletterDeliveryDerivedRisk.get(id), "mutates-durable-state");
  }
});

test("the browser callback policy admits newsletter confirmation cards", () => {
  for (const id of ["newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(id), true, `${id} must accept its browser exchange callback`);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("newsletter_send_test"), true);
});

test("approved test send goes to the stored owner only", async () => {
  const h = await fixture();
  assert.deepEqual(await h.call("newsletter_send_test"), { delivered: true, mailDeliveryAvailable: true });
  assert.deepEqual(h.messages, [{ workspaceId: "ws", to: { email: "owner@example.com" }, from: { email: "sender@example.com", name: "Editor" }, replyTo: { email: "reply@example.com" }, subject: "[TEST] October news", text: "Preview" }]);
  assert.deepEqual(await h.deps.newsletterSendRepo.listByCampaign({ workspaceId: "ws", campaignId: "campaign" }), []);
});

test("the owner test email includes the preheader and saved campaign text", async () => {
  const h = await fixture();
  const campaign = await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" });
  assert.ok(campaign, "the fixture has a saved campaign");
  await h.deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The workshop starts on Friday." }] }] },
  });

  await h.call("newsletter_send_test");
  assert.deepEqual(h.messages, [{
    workspaceId: "ws", to: { email: "owner@example.com" }, from: { email: "sender@example.com", name: "Editor" },
    replyTo: { email: "reply@example.com" }, subject: "[TEST] October news", text: "Preview\n\nThe workshop starts on Friday.",
  }], "the stored owner alone gets the test email with the saved text");
});

test("the owner test email preserves an explicitly empty legacy preheader", async () => {
  const h = await fixture();
  const campaign = await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" });
  assert.ok(campaign, "the fixture has a saved campaign");
  await h.deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign, preheader: "" });

  await h.call("newsletter_send_test");
  assert.equal((h.messages[0] as { text?: string } | undefined)?.text, "", "a legacy draft still sends its preheader exactly");
});

test("test send refuses caller-supplied addresses and a missing owner email", async () => {
  const h = await fixture();
  await assert.rejects(h.call("newsletter_send_test", { campaignId: "campaign", testAddresses: ["reader@example.com"] }), { message: "NEWSLETTER_OWNER_ONLY: Test sends only use the site owner's stored email. Remove recipient fields and retry." });
  h.deps.userRepo.findByPrincipalId = async () => null;
  await assert.rejects(h.call("newsletter_send_test"), { message: "NEWSLETTER_OWNER_EMAIL_MISSING: Set the site owner's email in their user profile before sending a test." });
  assert.deepEqual(h.messages, []);
});

for (const email of [undefined, "   "]) {
  test(`test send refuses an owner whose stored email is ${email === undefined ? "unset" : "blank"}`, async () => {
    const h = await fixture();
    h.deps.userRepo.findByPrincipalId = async (input) => {
      assert.deepEqual(input, { workspaceId: "ws", principalId: "owner" });
      return { workspaceId: "ws", principalId: "owner", username: "owner", passwordHash: "hash", version: 1, email };
    };
    await assert.rejects(h.call("newsletter_send_test"), {
      message: "NEWSLETTER_OWNER_EMAIL_MISSING: Set the site owner's email in their user profile before sending a test.",
    });
    assert.deepEqual(h.messages, []);
  });
}

test("the delivery contributor builds working owner-test tools with the injected surface store", async () => {
  const h = await fixture();
  const contributor = contributeNewsletterDeliveryTools();
  assert.equal(contributor.domain, "newsletter-delivery");
  assert.equal(contributor.risk, newsletterDeliveryDerivedRisk);
  const tool = buildNewsletterDeliveryRegistrations(h.deps, { surfaceExchanges: h.store }).find(entry => entry.descriptor.id === "newsletter_send_test")!;
  assert.equal(contributor.build, buildNewsletterDeliveryRegistrations);
  let emissions = 0;
  assert.deepEqual(await tool.handler({ executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input: { campaignId: "campaign" }, signal: new AbortController().signal }, { emitSurface: async surface => { emissions++; h.store.deliver({ exchangeId: confirmationExchangeId(surface), principalId: "operator", params: { decision: "confirm" } }, { toolId: tool.descriptor.id }); } }), {
    delivered: true, mailDeliveryAvailable: true,
  });
  assert.equal(emissions, 1);
  assert.equal(h.store.size(), 0);
  assert.deepEqual(h.messages, [{ workspaceId: "ws", to: { email: "owner@example.com" }, from: { email: "sender@example.com", name: "Editor" }, replyTo: { email: "reply@example.com" }, subject: "[TEST] October news", text: "Preview" }]);
});

test("the host delivery binding refuses owner-test mail without an interactive channel", async () => {
  const h = await fixture();
  const tool = buildNewsletterDeliveryRegistrations(h.deps).find(entry => entry.descriptor.id === "newsletter_send_test")!;
  await assert.rejects(tool.handler({ executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input: { campaignId: "campaign" }, signal: new AbortController().signal }), /NEWSLETTER_NO_CONFIRMATION_CHANNEL/);
  assert.deepEqual(h.messages, []);
});

test("abandoning during post-confirmation authorization prevents a campaign transition", async () => {
  const h = await fixture();
  const abort = new AbortController();
  const raised = await h.raise("newsletter_send_campaign", undefined, { signal: abort.signal });
  h.deps.authorize = async () => { abort.abort(); return { allowed: true, reason: "matched" }; };
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
  assert.deepEqual(h.messages, []);
});

test("abandoning while the transaction reads the campaign prevents scheduling", async () => {
  const h = await fixture();
  const abort = new AbortController();
  const raised = await h.raise("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" }, { signal: abort.signal });
  const findById = h.deps.newsletterCampaignRepo.findById.bind(h.deps.newsletterCampaignRepo);
  h.deps.newsletterCampaignRepo.findById = async (input) => {
    const campaign = await findById(input);
    abort.abort();
    return campaign;
  };
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true });
  const campaign = await findById({ workspaceId: "ws", id: "campaign" });
  assert.equal(campaign?.status, "draft");
  assert.equal(campaign?.scheduledAt, null);
  assert.deepEqual(await h.deps.newsletterCampaignRepo.listRevisions({ workspaceId: "ws", campaignId: "campaign" }), []);
  assert.deepEqual(h.messages, []);
});

test("abandoning while resume readiness is checked leaves the issue paused", async () => {
  const h = await fixture("smtp", "paused");
  const abort = new AbortController();
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  h.deps.originRegistry.canonicalOrigin = async () => {
    abort.abort();
    return { scheme: "https", host: "example.com", verifiedAt: NOW, source: "workspace-setting" };
  };
  const raised = await h.raise("newsletter_resume_campaign", undefined, { signal: abort.signal });
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "paused");
  assert.deepEqual(await h.deps.newsletterCampaignRepo.listRevisions({ workspaceId: "ws", campaignId: "campaign" }), []);
  assert.deepEqual(h.messages, []);
});

test("an audience failure after launch reports the committed start without exposing directory errors", async (t) => {
  const log = t.mock.method(console, "error", () => undefined);
  const h = await fixture("smtp", "scheduled");
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  h.deps.newsletterSubscriberDirectory.getContacts = async () => { throw Object.assign(new Error("boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET private@example.com"), { code: "EIO" }); };
  const raised = await h.raise("newsletter_send_campaign");
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, started: true, campaignId: "campaign", status: "sending", delivered: false, mailDeliveryAvailable: true,
    note: "The issue started, but audience processing needs attention. Inspect the send log before retrying; delivery is not confirmed.",
  });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "sending");
  assert.deepEqual(h.messages, []);
  assert.equal(log.mock.calls[0]?.arguments[0], "[newsletter] delivery fan-out failed after launch; inspect the send log before retrying");
  assert.match(String(log.mock.calls[0]?.arguments[1]), /Error/);
  assert.match(String(log.mock.calls[0]?.arguments[1]), /EIO/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call => call.arguments)), /boom|SECRETSECRETSECRETSECRET|private@example\.com/);
});

test("mail-off refuses every delivery action before a card or durable mutation", async () => {
  for (const driver of ["console", "memory"]) {
    const h = await fixture(driver);
    for (const toolId of ["newsletter_send_test", "newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) assert.deepEqual(await h.call(toolId, toolId === "newsletter_schedule_campaign" ? { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" } : { campaignId: "campaign" }), { delivered: false, mailDeliveryAvailable: false, note: MAIL_OFF });
    assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
    assert.deepEqual(h.messages, []);
  }
});

test("delivery tools check permission before reading campaign or sending", async () => {
  const h = await fixture();
  h.deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });
  h.deps.newsletterCampaignRepo.findById = async () => { assert.fail("must not read after denied permission"); };
  for (const id of ["newsletter_send_test", "newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) {
    const permission = id === "newsletter_send_test" ? "admin.newsletter.campaign.send_test" : id === "newsletter_schedule_campaign" ? "admin.newsletter.campaign.schedule" : "admin.newsletter.campaign.send";
    await assert.rejects(h.call(id), { message: `NEWSLETTER_FORBIDDEN: principal 'operator' is not authorized for '${permission}' (insufficient_permission)` });
  }
  assert.deepEqual(h.messages, []);
});

test("mass actions cannot self-confirm through tool input or run without a browser channel", async () => {
  const h = await fixture();
  for (const id of ["newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) {
    await assert.rejects(h.call(id, { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z", decision: "confirm" }), { message: `NEWSLETTER_NO_CONFIRMATION_CHANNEL: ${id}: this execution context has no interactive confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed.` });
  }
});

test("schedule card is bound to its human and tool; cancellation makes no changes", async () => {
  const h = await fixture();
  const raised = await h.raise("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" });
  assert.match(raised.html, /October news/);
  assert.match(raised.html, /2026-10-02T12:00:00.000Z/);
  raised.answer({ decision: "confirm" }, "other");
  raised.answer({ decision: "confirm" }, "operator", "newsletter_send_campaign");
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
  raised.answer({ decision: "cancel" });
  assert.deepEqual(await raised.pending, { confirmed: false, reason: "declined", delivered: false, mailDeliveryAvailable: true });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("confirmed schedule wraps the existing service and discloses lack of an automatic scheduler", async () => {
  const h = await fixture();
  const raised = await h.raise("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" });
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, scheduled: true, campaignId: "campaign", status: "scheduled", scheduledAt: "2026-10-02T12:00:00.000Z", delivered: false, mailDeliveryAvailable: true, note: "The issue's scheduled date was saved. Automatic delivery at that time is not wired; launch it with newsletter_send_campaign when due." });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "scheduled");
});

test("a campaign changed while the card is open is refused even when version stayed the same", async () => {
  const h = await fixture();
  const raised = await h.raise("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" });
  const row = (await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))!;
  await h.deps.newsletterCampaignRepo.saveCampaignRow({ ...row, subject: "Changed subject" });
  raised.answer({ decision: "confirm" });
  await assert.rejects(raised.pending, { message: "NEWSLETTER_STALE_CONFIRMATION: The campaign changed while the card was open. Review it and request a new confirmation." });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("real send still respects the existing launch gate after human approval", async () => {
  const h = await fixture();
  const raised = await h.raise("newsletter_send_campaign");
  raised.answer({ decision: "confirm" });
  await assert.rejects(raised.pending, { message: "NEWSLETTER_LAUNCH_GATE_BLOCKED: sending_enabled_false, consent_capability_unbound. Enable newsletter sending and bind Members consent before launching a mass send." });
  assert.deepEqual(h.messages, []);
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("confirmed send freezes an audience and uses the existing outbox pipeline once", async () => {
  const h = await fixture("smtp", "scheduled");
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "subscribed", source: "admin", subscribedAt: NOW, unsubscribedAt: null, consentRevisionIdAtSubscribe: "consent", createdAt: NOW, updatedAt: NOW });
  h.deps.newsletterSubscriberDirectory.getContacts = async () => [{ workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true }];
  const { toNewsletterSendPipelineDeps } = await import("@jini-ai/user-management/newsletter/tool-registrations.deps");
  await h.deps.bus.subscribe({ eventName: SEND_BATCH_CLAIMED_EVENT, handler: async (event) => handleSendBatchClaimed({ deps: toNewsletterSendPipelineDeps({ ...h.deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps }), job: event.payload as SendBatchJob }) });
  const raised = await h.raise("newsletter_send_campaign");
  assert.deepEqual(h.messages, []);
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, started: true, campaignId: "campaign", status: "sending", delivered: false, mailDeliveryAvailable: true });
  assert.equal(h.messages.length, 1);
  const { headers } = h.messages[0] as { headers?: Record<string, string> };
  assert.match(headers?.["List-Unsubscribe"] ?? "", /^<https:\/\/example\.com\/.+>$/);
  assert.equal(headers?.["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "sent");
  await assert.rejects(h.call("newsletter_send_campaign"), { message: "NEWSLETTER_NO_CONFIRMATION_CHANNEL: newsletter_send_campaign: this execution context has no interactive confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed." });
  assert.equal(h.messages.length, 1);
});

test("resuming a paused issue requires a card and the existing launch gate", async () => {
  const h = await fixture("smtp", "paused");
  const declined = await h.raise("newsletter_resume_campaign");
  declined.answer({ __typedAnswer: "yes please" });
  assert.deepEqual(await declined.pending, { confirmed: false, reason: "declined", delivered: false, mailDeliveryAvailable: true });
  const approved = await h.raise("newsletter_resume_campaign");
  approved.answer({ decision: "confirm" });
  await assert.rejects(approved.pending, { message: "NEWSLETTER_LAUNCH_GATE_BLOCKED: sending_enabled_false, consent_capability_unbound. Enable newsletter sending and bind Members consent before launching a mass send." });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "paused");
});

test("a confirmed issue with an empty audience finishes without dispatching mail", async () => {
  const h = await fixture("smtp", "scheduled");
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  const raised = await h.raise("newsletter_send_campaign");
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, started: true, campaignId: "campaign", status: "sending", delivered: false, mailDeliveryAvailable: true });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "sent");
  assert.deepEqual(h.messages, []);
});

test("confirmed resume dispatches only pending rows from the frozen audience", async () => {
  const h = await fixture("smtp", "paused");
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  const campaign = (await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))!;
  await h.deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign, audienceSnapshotId: "snapshot" });
  await h.deps.newsletterAudienceSnapshotRepo.save({ id: "snapshot", workspaceId: "ws", campaignId: "campaign", listId: "list", recipientCount: 2, createdAt: NOW });
  await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "subscribed", source: "admin", subscribedAt: NOW, unsubscribedAt: null, consentRevisionIdAtSubscribe: "consent", createdAt: NOW, updatedAt: NOW });
  const pending = { id: "send", workspaceId: "ws", campaignId: "campaign", audienceSnapshotId: "snapshot", subscriberId: "subscriber", recipientEmail: "reader@example.com", status: "pending" as const, attempts: 0, idempotencyKey: "pending-key", providerMessageId: null, lastError: null, nextAttemptAt: null, createdAt: NOW, updatedAt: NOW };
  await h.deps.newsletterSendRepo.save(pending);
  await h.deps.newsletterSendRepo.save({ ...pending, id: "already-delivered", status: "delivered", idempotencyKey: "done-key", providerMessageId: "original-provider" });
  const { toNewsletterSendPipelineDeps } = await import("@jini-ai/user-management/newsletter/tool-registrations.deps");
  await h.deps.bus.subscribe({ eventName: SEND_BATCH_CLAIMED_EVENT, handler: async (event) => handleSendBatchClaimed({ deps: toNewsletterSendPipelineDeps({ ...h.deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps }), job: event.payload as SendBatchJob }) });
  const raised = await h.raise("newsletter_resume_campaign");
  assert.deepEqual(h.messages, []);
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, started: true, campaignId: "campaign", status: "sending", delivered: false, mailDeliveryAvailable: true });
  assert.equal(h.messages.length, 1);
  assert.equal((await h.deps.newsletterSendRepo.findById({ workspaceId: "ws", id: "send" }))?.status, "delivered");
  assert.equal((await h.deps.newsletterSendRepo.findById({ workspaceId: "ws", id: "already-delivered" }))?.providerMessageId, "original-provider");
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "sent");
});

test("resume reports a committed start honestly when requeueing later fails", async () => {
  const h = await fixture("smtp", "paused");
  h.deps.newsletterSendingEnabled = async () => true;
  h.deps.membersConsentCapability = { request: async () => ({ requested: true }), confirm: async () => ({ status: "granted", consentRevisionId: "consent" }), revoke: async () => ({ status: "revoked" }) };
  const campaign = (await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))!;
  await h.deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign, audienceSnapshotId: "snapshot" });
  await h.deps.newsletterSendRepo.save({ id: "send", workspaceId: "ws", campaignId: "campaign", audienceSnapshotId: "snapshot", subscriberId: "subscriber", recipientEmail: "reader@example.com", status: "pending", attempts: 0, idempotencyKey: "pending-key", providerMessageId: null, lastError: null, nextAttemptAt: null, createdAt: NOW, updatedAt: NOW });
  h.deps.outbox.enqueue = async () => { throw new Error("private@example.com secret endpoint failed"); };
  const raised = await h.raise("newsletter_resume_campaign");
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { confirmed: true, started: true, campaignId: "campaign", status: "sending", delivered: false, mailDeliveryAvailable: true, note: "The issue started, but audience processing needs attention. Inspect the send log before retrying; delivery is not confirmed." });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "sending");
  assert.deepEqual(h.messages, []);
});

test("owner test reports provider rejection without exposing its message", async () => {
  const h = await fixture();
  h.deps.mailer.send = async () => ({ ok: false, retryable: false, errorCode: "BAD_ADDRESS", message: "private@example.com was rejected at a private endpoint" });
  assert.deepEqual(await h.call("newsletter_send_test"), { delivered: false, mailDeliveryAvailable: true, note: "The mail provider did not accept the test email. Check the email provider configuration and retry." });
});

test("missing campaigns and invalid schedule dates refuse with actionable errors", async () => {
  const h = await fixture();
  for (const id of ["newsletter_send_test", "newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) await assert.rejects(h.call(id, { campaignId: "missing" }), { message: "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign missing was not found" });
  await assert.rejects(h.call("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "tomorrow" }), { message: "NEWSLETTER_VALIDATION_FAILED: scheduledAt must be a valid ISO date-time string with an explicit timezone" });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("mail configuration changes during confirmation refuse the approved send", async () => {
  const h = await fixture();
  const raised = await h.raise("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" });
  h.deps.mailer.capabilities = () => ({ driver: "console", supportsIdempotencyKey: false, maxBatchSize: 1, supportsAttachments: false, supportsWebhookFeedback: false });
  raised.answer({ decision: "confirm" });
  assert.deepEqual(await raised.pending, { delivered: false, mailDeliveryAvailable: false, note: MAIL_OFF });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("abort closes a waiting confirmation without scheduling", async () => {
  const h = await fixture();
  const abort = new AbortController();
  let emitted!: () => void;
  const shown = new Promise<void>((resolve) => { emitted = resolve; });
  const pending = h.call("newsletter_schedule_campaign", { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" }, { signal: abort.signal, emitSurface: async () => { emitted(); } });
  await shown;
  abort.abort();
  assert.deepEqual(await pending, { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true });
  assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
});

test("approval does not survive permission revocation while the card is open", async () => {
  for (const toolId of ["newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) {
    const h = await fixture();
    const input = { campaignId: "campaign", scheduledAt: "2026-10-02T12:00:00.000Z" };
    const raised = await h.raise(toolId, input);
    h.deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });
    raised.answer({ decision: "confirm" });
    const permission = toolId === "newsletter_schedule_campaign" ? "admin.newsletter.campaign.schedule" : "admin.newsletter.campaign.send";
    await assert.rejects(raised.pending, { message: `NEWSLETTER_FORBIDDEN: principal 'operator' is not authorized for '${permission}' (insufficient_permission)` });
    assert.equal((await h.deps.newsletterCampaignRepo.findById({ workspaceId: "ws", id: "campaign" }))?.status, "draft");
    assert.deepEqual(h.messages, []);
    assert.equal(h.store.size(), 0);
  }
});

const RESEND_ABANDONED = {
  delivered: false, cancelled: false, reason: "abandoned",
  note: "The confirmation dialog was closed because the run ended. Nothing was changed.",
};

test("an aborted resend refuses before looking up a subscriber", async () => {
  const h = await fixture();
  const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(entry => entry.descriptor.id === "newsletter_resend_confirmation")!;
  const abort = new AbortController(); abort.abort();
  h.deps.newsletterSubscriptionRepo.findById = async () => { assert.fail("aborted resend must not look up subscriptions"); };
  assert.deepEqual(await tool.handler({ executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input: { subscriptionId: "subscription" }, signal: abort.signal }), RESEND_ABANDONED);
  assert.deepEqual(h.messages, []);
});

test("resend mail-off is constant for existing and missing subscriptions without minting tokens", async () => {
  const h = await fixture("console");
  await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
  const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find((tool) => tool.descriptor.id === "newsletter_resend_confirmation")!;
  for (const subscriptionId of ["subscription", "missing"]) {
    assert.deepEqual(await tool.handler({ executionId: "exec", principal: { id: "operator" }, run: { id: "run" }, input: { subscriptionId }, signal: new AbortController().signal }), { delivered: false, mailDeliveryAvailable: false, note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email." });
    assert.deepEqual(await h.deps.newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: "ws", subscriptionId }), []);
  }
});

test("approved resend hides missing contacts and subscription status", async () => {
  for (const scenario of [
    { exists: true, contact: true, status: "pending", sends: 1 },
    { exists: false, contact: true, status: "pending", sends: 0 },
    { exists: true, contact: false, status: "pending", sends: 0 },
    { exists: true, contact: true, status: "subscribed", sends: 0 },
    { exists: true, contact: true, status: "unsubscribed", sends: 0 },
  ] as const) {
    const h = await fixture();
    if (scenario.exists) await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: scenario.status, source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    h.deps.newsletterSubscriberDirectory.getContact = async () => scenario.contact ? ({ workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true }) : null;
    const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find((tool) => tool.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    assert.deepEqual(await h.call("newsletter_resend_confirmation", { subscriptionId: "subscription" }), { delivered: true, mailDeliveryAvailable: true });
    assert.equal(h.store.size(), 0);
    assert.equal(h.messages.length, scenario.sends);
  }
});

test("resend acknowledgement does not expose contact or provider failures", async () => {
  for (const failureAt of ["contact", "origin"]) {
    const h = await fixture();
    await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    h.deps.newsletterSubscriberDirectory.getContact = async () => {
      if (failureAt === "contact") throw new ToolInputError({ message: "reader@example.com lookup failed" });
      return { workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true };
    };
    h.deps.originRegistry.canonicalOrigin = async () => { throw new Error("private endpoint failed"); };
    const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find((entry) => entry.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    assert.deepEqual(await h.call("newsletter_resend_confirmation", { subscriptionId: "subscription" }), { delivered: true, mailDeliveryAvailable: true });
    assert.deepEqual(h.messages, []);
  }
});

for (const driver of ["console", "memory"]) {
  test(`resend stops when mail switches off at the final capability check: ${driver}`, async () => {
    const h = await fixture();
    const capabilities = h.deps.mailer.capabilities();
    let reads = 0;
    h.deps.mailer.capabilities = () => ({ ...capabilities, driver: ++reads === 1 ? "smtp" : driver });
    h.deps.newsletterSubscriptionRepo.findById = async () => assert.fail("mail-off resend must not look up a subscription");
    const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(tool => tool.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }), {
      delivered: false, mailDeliveryAvailable: false,
      note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email.",
    });
    assert.deepEqual(h.messages, []);
    assert.deepEqual(await h.deps.newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: "ws", subscriptionId: "subscription" }), []);
  });
}

test("resend with an in-memory mail driver refuses before subscriber lookup", async () => {
  const h = await fixture("memory");
  h.deps.newsletterSubscriptionRepo.findById = async () => assert.fail("in-memory mail must not look up a subscriber");
  const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(tool => tool.descriptor.id === "newsletter_resend_confirmation")!;
  h.tools.set(tool.descriptor.id, tool);
  assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }), {
    delivered: false, mailDeliveryAvailable: false,
    note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email.",
  });
  assert.deepEqual(h.messages, []);
});

test("resend abandoned during contact lookup creates no token or mail", async () => {
  const h = await fixture();
  const abort = new AbortController();
  const subscription = { id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending" as const, source: "admin" as const, subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW };
  await h.deps.newsletterSubscriptionRepo.save(subscription);
  h.deps.newsletterSubscriberDirectory.getContact = async (input) => {
    assert.deepEqual(input, { workspaceId: "ws", subscriberId: "subscriber" });
    abort.abort();
    return { workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true };
  };
  const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(tool => tool.descriptor.id === "newsletter_resend_confirmation")!;
  h.tools.set(tool.descriptor.id, tool);
  assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }, { signal: abort.signal }), RESEND_ABANDONED);
  assert.deepEqual(h.messages, []);
  assert.deepEqual(await h.deps.newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: "ws", subscriptionId: "subscription" }), []);
  assert.deepEqual(await h.deps.newsletterSubscriptionRepo.findById({ workspaceId: "ws", id: "subscription" }), subscription);
});

// L299: characterize the resend branches before separating its preflight and contact work.
for (const scenario of ["pending", "missing", "subscribed", "no-contact", "aborted-contact"] as const) {
  test(`L299 resend preserves acknowledgement and side effects: ${scenario}`, async () => {
    const h = await fixture();
    const abort = new AbortController();
    if (scenario !== "missing") {
      await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: scenario === "subscribed" ? "subscribed" : "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    }
    let contacts = 0;
    h.deps.newsletterSubscriberDirectory.getContact = async (input) => {
      contacts++;
      assert.deepEqual(input, { workspaceId: "ws", subscriberId: "subscriber" });
      if (scenario === "aborted-contact") abort.abort();
      if (scenario === "no-contact") return null;
      return { workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true };
    };
    const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(entry => entry.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }, { signal: abort.signal }), scenario === "aborted-contact"
      ? RESEND_ABANDONED
      : { delivered: true, mailDeliveryAvailable: true });
    // The card checks the recipient, then the approved send checks the current contact again.
    const expectedLookups = { missing: 0, subscribed: 0, pending: 2, "no-contact": 2, "aborted-contact": 1 };
    assert.equal(contacts, expectedLookups[scenario]);
    assert.equal(h.messages.length, scenario === "pending" ? 1 : 0);
    const tokens = await h.deps.newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: "ws", subscriptionId: "subscription" });
    assert.equal(tokens.length, scenario === "pending" ? 1 : 0);
    assert.equal(h.store.size(), 0);
  });
}

for (const failureAt of ["subscription", "contact", "send"] as const) {
  test(`L299 resend hides ${failureAt} failures and logs only its fixed diagnostic`, async (t) => {
    const h = await fixture();
    await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    const failure = Object.assign(new Error("boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET reader@example.com"), { code: "EIO" });
    if (failureAt === "subscription") h.deps.newsletterSubscriptionRepo.findById = async () => { throw failure; };
    h.deps.newsletterSubscriberDirectory.getContact = async () => {
      if (failureAt === "contact") throw failure;
      return { workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true };
    };
    h.deps.mailer.send = async () => { throw failure; };
    const log = t.mock.method(console, "error", () => undefined);
    const { reporter, reports } = createRouteIncidentReporter();
    const tool = buildNewsletterRegistrations({ ...h.deps, reporter }, { surfaceExchanges: h.store }).find(entry => entry.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }), { delivered: true, mailDeliveryAvailable: true });
    // The console line is fixed copy; the original failure goes to the site's incident reporter, which redacts it.
    assert.match(String(log.mock.calls[0]?.arguments[0]), /^\[newsletter\] Could not process the confirmation request\. Check mail configuration\./);
    // A lookup can fail independently while preparing the card and again during the approved send.
    assert.deepEqual(reports.map(report => report.error), failureAt === "send" ? [failure] : [failure, failure]);
    assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call => call.arguments)), /boom|SECRETSECRETSECRETSECRET|reader@example\.com/);
    assert.deepEqual(h.messages, []);
  });
}

for (const driver of ["console", "memory"] as const) {
  test(`L299 resend honors abandonment first and rechecks ${driver} before delivery`, async () => {
    const h = await fixture(driver);
    const capabilities = h.deps.mailer.capabilities();
    let reads = 0;
    h.deps.mailer.capabilities = () => { reads++; return capabilities; };
    h.deps.newsletterSubscriptionRepo.findById = async () => assert.fail("mail-off must not look up a subscription");
    const tool = buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store }).find(entry => entry.descriptor.id === "newsletter_resend_confirmation")!;
    h.tools.set(tool.descriptor.id, tool);
    const abort = new AbortController();
    abort.abort();
    const expected = { delivered: false, mailDeliveryAvailable: false, note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email." };
    assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }, { signal: abort.signal }), RESEND_ABANDONED);
    assert.equal(reads, 0);
    reads = 0;
    h.deps.mailer.capabilities = () => ({ ...capabilities, driver: ++reads === 1 ? "smtp" : driver });
    assert.deepEqual(await h.call(tool.descriptor.id, { subscriptionId: "subscription" }), expected);
    assert.equal(reads, 2);
    assert.deepEqual(h.messages, []);
  });
}

for (const decision of ["confirm", "decline"] as const) {
  test(`the host waits for ${decision} before sending newsletter emails`, async () => {
    const h = await fixture();
    await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    h.deps.newsletterSubscriberDirectory.getContact = async () => ({ workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true });
    for (const entry of buildNewsletterRegistrations(h.deps, { surfaceExchanges: h.store })) h.tools.set(entry.descriptor.id, entry);
    const testEmail = await h.raise("newsletter_send_test");
    assert.equal(h.messages.length, 0);
    testEmail.answer({ decision });
    await testEmail.pending;
    assert.equal(h.messages.length, Number(decision === "confirm"));

    const confirmation = await h.raise("newsletter_resend_confirmation", { subscriptionId: "subscription" });
    assert.equal(h.messages.length, Number(decision === "confirm"));
    confirmation.answer({ decision });
    await confirmation.pending;
    assert.equal(h.messages.length, 2 * Number(decision === "confirm"));
  });
}

for (const { toolId, item } of [
  { toolId: "newsletter_send_test", item: { campaignId: "campaign" } },
  { toolId: "newsletter_resend_confirmation", item: { subscriptionId: "subscription" } },
]) {
  test(`the host confirms each ${toolId} email in a batch before sending it`, async () => {
    const h = await fixture();
    await h.deps.newsletterSubscriptionRepo.save({ id: "subscription", workspaceId: "ws", listId: "list", subscriberId: "subscriber", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null, consentRevisionIdAtSubscribe: null, createdAt: NOW, updatedAt: NOW });
    h.deps.newsletterSubscriberDirectory.getContact = async () => ({ workspaceId: "ws", subscriberId: "subscriber", email: "reader@example.com", emailDeliverable: true });
    const contributions = {
      contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
      derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
    };
    installFirstPartyToolContributors({ contributions });
    const base = createRouteDeps();
    const owner = await h.deps.userRepo.findByPrincipalId({ workspaceId: h.deps.workspaceId, principalId: "owner" });
    assert.ok(owner, "the test sender is the workspace owner");
    await base.userRepo.save(owner);
    const routeDeps = { ...base, ...h.deps, clock: base.clock, reporter: base.reporter, userRepo: base.userRepo };
    const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps }), {
      surfaces: { surfaceExchanges: h.store }, options: { contributions },
    }).find(entry => entry.descriptor.id === toolId);
    assert.ok(tool, `the host registered ${toolId} with a batch input`);
    const decisions = ["decline", "confirm"] as const;
    let cards = 0;
    const result = await executeRegisteredTool({ registration: tool, input: { items: [item, item] } }, {
      principalId: "operator",
      async emitSurface(surface) {
        assert.deepEqual(h.messages, [], "neither item may have sent before this approval");
        const decision = decisions[cards++];
        assert.ok(decision, "each batch item needs exactly one card");
        h.store.deliver({ exchangeId: confirmationExchangeId(surface), principalId: "operator", params: { decision } }, { toolId });
      },
    });
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(cards, 2);
    assert.equal(h.messages.length, 1, JSON.stringify(result));
  });
}
