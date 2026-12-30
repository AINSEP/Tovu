/**
 * @file RED regression suite for the Newsletter half of the 2026-09-16 "always say the real reason"
 * sweep. Drives the REAL delegated-tool-call transport end to end, the same seam
 * `features/widgets/__tests__/integration/tool-registrations.delegated-error-status.test.ts`
 * established, so the assertion is on the payload a spawned agent CLI actually receives.
 *
 * RED before the fix, for every case below: `{ ok: false, error: { code: "INTERNAL_ERROR", message:
 * "an internal error occurred" } }`. Newsletter had NO reclassification of any kind, and it is the
 * widest catalog in this sweep — all 14 wired tools sent every one of `errors.ts`'s typed classes,
 * plus the kit's `ForbiddenError`, straight into the SEC-005 redactor.
 */
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry } from "@jini-ai/core";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";

import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { createHookRegistry } from "@jini-ai/user-management/newsletter/hooks";
import {
  InMemoryNewsletterAudienceSnapshotRepo,
  InMemoryNewsletterCampaignRepo,
  InMemoryNewsletterConfirmationTokenRepo,
  InMemoryNewsletterListRepo,
  InMemoryNewsletterSendRepo,
  InMemoryNewsletterSubscriptionRepo,
} from "@jini-ai/user-management/newsletter/repo.memory";
import { newsletterDerivedRisk } from "@jini-ai/user-management/newsletter/tool-registrations";
import { buildNewsletterRegistrations, contributeNewsletterTools, type NewsletterToolDeps } from "../tool-registrations.js";
import { approvedToolExchange } from "#src/assistant/__tests__/fixtures/approved-tool-exchange";
import { applyToolApprovalPolicy } from "#src/assistant/tool-approval-policy";
import { createRouteIncidentReporter } from "../../../server/__tests__/helpers/route-incident-reporter.js";

const WORKSPACE_ID = "ws-newsletter-errors";
const PRINCIPAL_ID = "principal-1";
const NOW = "2026-09-16T00:00:00.000Z";

function makeRouteDeps(options: { allow?: boolean; readOnly?: boolean } = {}): NewsletterToolDeps {
  const allow = options.allow ?? true;
  let counter = 0;
  return {
    workspaceId: WORKSPACE_ID,
    clock: { nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined } as unknown as NewsletterToolDeps["outbox"],
    bus: { publish: async () => undefined, subscribe: () => undefined } as unknown as NewsletterToolDeps["bus"],
    mailer: { send: async () => undefined } as unknown as NewsletterToolDeps["mailer"],
    originRegistry: { isAllowedEgressTarget: async () => true } as unknown as NewsletterToolDeps["originRegistry"],
    newsletterReady: Promise.resolve(),
    newsletterCampaignRepo: new InMemoryNewsletterCampaignRepo(),
    newsletterListRepo: new InMemoryNewsletterListRepo(),
    newsletterSubscriptionRepo: new InMemoryNewsletterSubscriptionRepo(),
    newsletterAudienceSnapshotRepo: new InMemoryNewsletterAudienceSnapshotRepo(),
    newsletterSendRepo: new InMemoryNewsletterSendRepo(),
    newsletterConfirmationTokenRepo: new InMemoryNewsletterConfirmationTokenRepo(),
    newsletterSubscriberDirectory: { getContact: async () => null } as unknown as NewsletterToolDeps["newsletterSubscriberDirectory"],
    newsletterHooks: createHookRegistry(),
    membersConsentCapability: null,
    authorize: async (request) => ((options.readOnly ? ["admin.newsletter.read", "admin.newsletter.subscriber.read"].includes(request.permission) : allow) ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" }),
  };
}

async function buildHarness(routeDeps: NewsletterToolDeps) {
  const registry = createToolRegistry({});
  // Creating a subscription sends mail, so the engine asks first. Compose the host's approval card, as the
  // product does, and answer it as the operator would.
  const { surfaces, confirm } = approvedToolExchange({ principalId: PRINCIPAL_ID, toolId: "newsletter_create_subscription" });
  for (const built of buildNewsletterRegistrations(routeDeps, surfaces)) {
    const registration = applyToolApprovalPolicy({ registration: built, surfaces });
    registry.register({ ...registration, handler: (ctx, options) => registration.handler(ctx, {
      ...options, emitSurface: async surface => { await options?.emitSurface?.(surface); await confirm(surface); },
    }) });
  }
  const toolExecutor = createToolExecutor({ registry });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "ctx-1" });
  return { run, lifecycle, toolExecutor, resolvePrincipal: () => ({ id: PRINCIPAL_ID }) };
}

type Harness = Awaited<ReturnType<typeof buildHarness>>;

async function call(harness: Harness, toolId: string, input: unknown) {
  return delegatedToolExecuteRoute.handle({ input: { runId: harness.run.id, toolUseId: `tu-${toolId}`, toolId, input }, deps: { ...harness, reportInternalError: createRouteIncidentReporter().reportInternalError } });
}

test("newsletter_get_campaign for an unknown campaign is BAD_REQUEST with the real not-found reason, not a redacted 500", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "newsletter_get_campaign", { campaignId: "nope" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign nope was not found",
  });
});

test("newsletter_update_campaign for an unknown campaign is BAD_REQUEST naming the id, and writes nothing", async () => {
  const deps = makeRouteDeps();
  const harness = await buildHarness(deps);

  const result = await call(harness, "newsletter_update_campaign", { campaignId: "missing-campaign", subject: "New" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign missing-campaign was not found",
  });
  assert.equal(await deps.newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: "missing-campaign" }), null);
});

test("the newsletter catalog contributor installs this module's builder and risk map under the newsletter domain", () => {
  const contributor = contributeNewsletterTools();
  assert.equal(contributor.domain, "newsletter");
  assert.equal(contributor.build, buildNewsletterRegistrations);
  const shipped = [...newsletterDerivedRisk].filter(([id]) => id !== "newsletter_import_subscriptions");
  assert.deepEqual([...contributor.risk], shipped);
});

test("newsletter_list_send_log for an unknown campaign says so rather than 'an internal error occurred'", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "newsletter_list_send_log", { campaignId: "ghost" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign ghost was not found",
  });
});

test("newsletter_remove_subscription for an unknown subscription surfaces its own not-found class", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "newsletter_remove_subscription", { listId: "l-1", subscriptionId: "s-nope" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_SUBSCRIPTION_NOT_FOUND: subscription s-nope was not found",
  });
});

test("newsletter_create_subscription against an unknown list names the LIST, not a generic failure", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "newsletter_create_subscription", {
    listId: "l-nope",
    subscriberId: "sub-1",
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_LIST_NOT_FOUND: list l-nope was not found",
  });
});

test("newsletter_create_campaign against an unknown list names the list", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "newsletter_create_campaign", {
    subject: "Hello",
    fromName: "Tovu",
    fromEmail: "hello@example.com",
    replyTo: "hello@example.com",
    listId: "l-nope",
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "NEWSLETTER_LIST_NOT_FOUND: list l-nope was not found",
  });
});

test("every Newsletter tool surfaces a denial with the permission named — the sibling-arm check across all 14", async () => {
  const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["newsletter_list_campaigns", {}],
    ["newsletter_get_campaign", { campaignId: "c-1" }],
    ["newsletter_list_lists", {}],
    ["newsletter_list_subscriptions", { listId: "l-1" }],
    ["newsletter_list_send_log", { campaignId: "c-1" }],
    ["newsletter_create_campaign", { subject: "s", fromName: "n", fromEmail: "a@b.co", replyTo: "a@b.co", listId: "l-1" }],
    ["newsletter_update_campaign", { campaignId: "c-1", subject: "s" }],
    ["newsletter_cancel_campaign", { campaignId: "c-1" }],
    ["newsletter_pause_campaign", { campaignId: "c-1" }],
    ["newsletter_create_list", { name: "n", slug: "s" }],
    ["newsletter_archive_list", { listId: "l-1" }],
    ["newsletter_create_subscription", { listId: "l-1", subscriberId: "sub-1" }],
    ["newsletter_remove_subscription", { listId: "l-1", subscriptionId: "s-1" }],
    ["newsletter_resend_confirmation", { subscriptionId: "s-1" }],
  ];

  const inputs = new Map(calls);
  const registrations = buildNewsletterRegistrations(makeRouteDeps());
  assert.deepEqual(registrations.map((registration) => registration.descriptor.id).sort(), [...inputs.keys()].sort());
  for (const registration of registrations) {
    const toolId = registration.descriptor.id;
    const input = inputs.get(toolId)!;
    const permission = newsletterAgentToolCatalog.find((tool) => tool.name === toolId)!.authorization.permission;
    const harness = await buildHarness(makeRouteDeps({ allow: false }));

    const result = await call(harness, toolId, input);

    assert.equal(result.ok, false, `${toolId}: expected a refusal`);
    if (result.ok) continue;
    assert.equal(result.error.code, "BAD_REQUEST", `${toolId}: still redacted — ${JSON.stringify(result.error)}`);
    assert.match(result.error.message, /^NEWSLETTER_FORBIDDEN: principal 'principal-1' is not authorized for 'admin\.newsletter\./, `${toolId}: ${result.error.message}`);
    assert.equal(result.error.message, `NEWSLETTER_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for '${permission}' (insufficient_permission)`);
    if (!permission.endsWith(".read")) {
      const readOnly = await buildHarness(makeRouteDeps({ readOnly: true }));
      const denied = await call(readOnly, toolId, input);
      assert.equal(denied.ok, false, `${toolId}: read permissions must not authorize mutations`);
      if (denied.ok) continue;
      assert.deepEqual(denied.error, { code: "BAD_REQUEST", message: `NEWSLETTER_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for '${permission}' (insufficient_permission)` });
    }
  }
});

function seedList(deps: NewsletterToolDeps, isDefault = false) {
  return deps.newsletterListRepo.save({ id: "l-1", workspaceId: WORKSPACE_ID, name: "Readers", slug: "readers", isDefault, status: "active", createdAt: NOW, updatedAt: NOW });
}

async function expectBadRequest(deps: NewsletterToolDeps, toolId: string, input: unknown, message: string) {
  const result = await call(await buildHarness(deps), toolId, input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, { code: "BAD_REQUEST", message });
}

test("authorized tools expose reachable validation, conflict, protected-default, subscriber and noneditable errors", async () => {
  const validation = makeRouteDeps();
  await expectBadRequest(validation, "newsletter_create_list", { name: "   ", slug: "empty" }, "NEWSLETTER_VALIDATION_FAILED: name must not be empty");

  const conflict = makeRouteDeps();
  await seedList(conflict);
  await expectBadRequest(conflict, "newsletter_create_list", { name: "Duplicate", slug: "readers" }, "NEWSLETTER_CONFLICT: a list with slug 'readers' already exists. Nothing was written. Re-read the record to get its current version and resend with that as expectedVersion.");

  const protectedList = makeRouteDeps();
  await seedList(protectedList, true);
  await expectBadRequest(protectedList, "newsletter_archive_list", { listId: "l-1" }, "NEWSLETTER_DEFAULT_LIST_PROTECTED: the default list cannot be archived");

  const missingSubscriber = makeRouteDeps();
  await seedList(missingSubscriber);
  await expectBadRequest(missingSubscriber, "newsletter_create_subscription", { listId: "l-1", subscriberId: "ghost" }, "NEWSLETTER_SUBSCRIBER_NOT_FOUND: subscriber ghost was not found");

  const noneditable = makeRouteDeps();
  await seedList(noneditable);
  await noneditable.newsletterCampaignRepo.saveCampaignRow({ id: "c-1", workspaceId: WORKSPACE_ID, status: "sent", subject: "Hello", preheader: null, fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "l-1", scheduledAt: null, sendStartedAt: null, audienceSnapshotId: null, counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: PRINCIPAL_ID, createdAt: NOW, updatedAt: NOW });
  await expectBadRequest(noneditable, "newsletter_update_campaign", { campaignId: "c-1", subject: "New" }, "NEWSLETTER_CAMPAIGN_NOT_EDITABLE: campaign is 'sent' and cannot be edited");
});

test("newsletter_update_campaign on an unknown campaign id refuses as NEWSLETTER_CAMPAIGN_NOT_FOUND and writes nothing", async () => {
  const missing = makeRouteDeps();
  await seedList(missing);
  await expectBadRequest(missing, "newsletter_update_campaign", { campaignId: "ghost", subject: "New" }, "NEWSLETTER_CAMPAIGN_NOT_FOUND: campaign ghost was not found");
  assert.deepEqual((await missing.newsletterCampaignRepo.list({ workspaceId: WORKSPACE_ID })).items, []);
});

test("authorized list and campaign tools return exact views and persist edits", async () => {
  const deps = makeRouteDeps();
  const harness = await buildHarness(deps);
  const list = await call(harness, "newsletter_create_list", { name: "Readers", slug: "readers" });
  assert.equal(list.ok, true);
  if (!list.ok) return;
  assert.deepEqual(list.value.result.output, { list: { id: "id-1", name: "Readers", slug: "readers", isDefault: false, status: "active" } });
  const created = await call(harness, "newsletter_create_campaign", { subject: "Hello", preheader: "Preview", fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "id-1" });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const expected = { id: "id-2", status: "draft", subject: "Hello", preheader: "Preview", fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "id-1", scheduledAt: null, counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdAt: NOW, updatedAt: NOW };
  assert.deepEqual(created.value.result.output, { campaign: expected });
  const edited = await call(harness, "newsletter_update_campaign", { campaignId: "id-2", subject: "Edited" });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.deepEqual(edited.value.result.output, { campaign: { ...expected, subject: "Edited", version: 2 } });
  assert.equal((await deps.newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: "id-2" }))?.subject, "Edited");
  const fetched = await call(harness, "newsletter_get_campaign", { campaignId: "id-2" });
  assert.equal(fetched.ok, true);
  if (!fetched.ok) return;
  assert.deepEqual(fetched.value.result.output, edited.value.result.output);
});

test("authorized subscription, archive, cancel and pause tools persist and return their mapped views", async () => {
  const deps = makeRouteDeps();
  await seedList(deps);
  const sentEmails: { to: { email: string }; html?: string }[] = [];
  deps.originRegistry = { canonicalOrigin: async () => ({ scheme: "https", host: "example.com", verifiedAt: NOW, source: "workspace-setting" }), isAllowedRedirectTarget: async () => true, isAllowedEgressTarget: async () => true };
  deps.mailer = { capabilities: () => ({ driver: "console", supportsIdempotencyKey: true, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }), send: async (message) => { sentEmails.push(message); return { ok: true, providerMessageId: "pm-1", acceptedAt: NOW }; }, sendBatch: async () => [] };
  deps.newsletterSubscriberDirectory = { getContact: async (input) => { assert.deepEqual(input, { workspaceId: WORKSPACE_ID, subscriberId: "subscriber-1" }); return { workspaceId: WORKSPACE_ID, subscriberId: "subscriber-1", email: "reader@example.com", emailDeliverable: true }; }, getContacts: async () => [] };
  const harness = await buildHarness(deps);
  async function output(toolId: string, input: unknown) {
    const result = await call(harness, toolId, input);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) throw new Error("expected success");
    return result.value.result.output;
  }
  const pending = { id: "id-1", listId: "l-1", subscriberId: "subscriber-1", status: "pending", source: "admin", subscribedAt: null, unsubscribedAt: null };
  const { approvalCard, ...created } = await output("newsletter_create_subscription", { listId: "l-1", subscriberId: "subscriber-1" }) as Record<string, unknown>;
  assert.equal((approvalCard as { decision?: string } | undefined)?.decision, "confirmed", "the subscription waited for the operator's card");
  assert.deepEqual(created, { subscription: pending });
  assert.deepEqual(await output("newsletter_list_subscriptions", { listId: "l-1" }), { subscriptions: [pending], nextCursor: null });
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to.email, "reader@example.com");
  assert.match(sentEmails[0].html ?? "", /href="https:\/\/example.com\/newsletter\/confirm\?token=/);
  assert.deepEqual(await output("newsletter_resend_confirmation", { subscriptionId: "id-1" }), { delivered: false, mailDeliveryAvailable: false, note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email." });
  assert.equal(sentEmails.length, 1);
  assert.equal((await deps.newsletterConfirmationTokenRepo.findUnconsumedBySubscription({ workspaceId: WORKSPACE_ID, subscriptionId: "id-1" })).length, 1);
  assert.deepEqual(await output("newsletter_remove_subscription", { listId: "l-1", subscriptionId: "id-1" }), { subscription: { ...pending, status: "unsubscribed", unsubscribedAt: NOW } });
  assert.equal((await deps.newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: "id-1" }))?.status, "unsubscribed");
  assert.deepEqual(await output("newsletter_archive_list", { listId: "l-1" }), { list: { id: "l-1", name: "Readers", slug: "readers", isDefault: false, status: "archived" } });
  assert.deepEqual(await output("newsletter_list_lists", {}), { lists: [{ id: "l-1", name: "Readers", slug: "readers", isDefault: false, status: "archived" }] });

  const campaign = { id: "c-1", workspaceId: WORKSPACE_ID, status: "draft" as const, subject: "Hello", preheader: null, fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "l-1", scheduledAt: null, sendStartedAt: null, audienceSnapshotId: null, counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: PRINCIPAL_ID, createdAt: NOW, updatedAt: NOW };
  await deps.newsletterCampaignRepo.saveCampaignRow(campaign);
  const view = { id: campaign.id, status: campaign.status, subject: campaign.subject, preheader: null, fromName: campaign.fromName, fromEmail: campaign.fromEmail, replyTo: campaign.replyTo, listId: "l-1", scheduledAt: null, counters: campaign.counters, version: 1, createdAt: NOW, updatedAt: NOW };
  assert.deepEqual(await output("newsletter_list_campaigns", { status: "draft" }), { campaigns: [view], nextCursor: null });
  assert.deepEqual(await output("newsletter_cancel_campaign", { campaignId: "c-1" }), { campaign: { ...view, status: "canceled" } });
  assert.equal((await deps.newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: "c-1" }))?.status, "canceled");
  await deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign, id: "c-2", status: "sending" });
  assert.deepEqual(await output("newsletter_pause_campaign", { campaignId: "c-2" }), { campaign: { ...view, id: "c-2", status: "paused" } });
  assert.equal((await deps.newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: "c-2" }))?.status, "paused");
  await deps.newsletterSendRepo.save({ id: "send-1", workspaceId: WORKSPACE_ID, campaignId: "c-1", audienceSnapshotId: "snap-1", subscriberId: "subscriber-1", recipientEmail: "reader@example.com", status: "delivered", attempts: 1, idempotencyKey: "key-1", providerMessageId: "pm-1", lastError: null, nextAttemptAt: null, createdAt: NOW, updatedAt: NOW });
  assert.deepEqual(await output("newsletter_list_send_log", { campaignId: "c-1" }), { sends: [{ id: "send-1", subscriberId: "subscriber-1", recipientEmail: "reader@example.com", status: "delivered", attempts: 1, providerMessageId: "pm-1", lastError: null, nextAttemptAt: null, updatedAt: NOW }], nextCursor: null, truncated: false }, "one send is a complete log");
});

test("newsletter_list_send_log reports completeness at 100 sends and truncates 101 in id order", async () => {
  const deps = makeRouteDeps();
  await deps.newsletterCampaignRepo.saveCampaignRow({ id: "c-1", workspaceId: WORKSPACE_ID, status: "sent", subject: "Hello", preheader: null, fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "l-1", scheduledAt: null, sendStartedAt: NOW, audienceSnapshotId: "snap-1", counters: { recipients: 101, delivered: 101, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: PRINCIPAL_ID, createdAt: NOW, updatedAt: NOW });
  const sends = Array.from({ length: 100 }, (_, index) => ({ id: `send-${String(index).padStart(3, "0")}`, subscriberId: `subscriber-${index}`, recipientEmail: "reader@example.com", status: "delivered", attempts: 1, providerMessageId: "pm-1", lastError: null, nextAttemptAt: null, updatedAt: NOW }));
  for (const send of sends) {
    await deps.newsletterSendRepo.save({ ...send, workspaceId: WORKSPACE_ID, campaignId: "c-1", audienceSnapshotId: "snap-1", status: "delivered", idempotencyKey: send.id, createdAt: NOW });
  }
  const harness = await buildHarness(deps);
  const atCap = await call(harness, "newsletter_list_send_log", { campaignId: "c-1" });
  assert.equal(atCap.ok, true, "the at-cap send log succeeds");
  if (!atCap.ok) return;
  assert.deepEqual(atCap.value.result.output, { sends, nextCursor: null, truncated: false }, "exactly 100 sends are complete and projected in id order");
  await deps.newsletterSendRepo.save({ ...sends[0], id: "send-100", workspaceId: WORKSPACE_ID, campaignId: "c-1", audienceSnapshotId: "snap-1", status: "delivered", idempotencyKey: "send-100", createdAt: NOW });
  const aboveCap = await call(harness, "newsletter_list_send_log", { campaignId: "c-1" });
  assert.equal(aboveCap.ok, true, "the above-cap send log succeeds");
  if (!aboveCap.ok) return;
  const page = aboveCap.value.result.output as { sends: unknown[]; nextCursor: string; truncated: boolean };
  assert.equal(typeof page.nextCursor, "string");
  assert.deepEqual(page, { sends, nextCursor: page.nextCursor, more: "This is NOT the full list: 100 shown and more exist. To see the rest, call newsletter_list_send_log again with the same filters and cursor set to nextCursor. Do not tell the person this is everything.", truncated: true }, "101 sends return the first 100 projected rows in id order and report truncation");
});

test("newsletter_list_send_log returns all 101 campaign rows across two pages without duplicates", async () => {
  const deps = makeRouteDeps();
  await deps.newsletterCampaignRepo.saveCampaignRow({ id: "c-1", workspaceId: WORKSPACE_ID, status: "sent", subject: "Hello", preheader: null, fromName: "Sender", fromEmail: "sender@example.com", replyTo: "replies@example.com", listId: "l-1", scheduledAt: null, sendStartedAt: NOW, audienceSnapshotId: "snap-1", counters: { recipients: 101, delivered: 101, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: PRINCIPAL_ID, createdAt: NOW, updatedAt: NOW });
  const ids = Array.from({ length: 101 }, (_, index) => `send-${String(index).padStart(3, "0")}`);
  for (const id of [...ids, "other-campaign"]) {
    await deps.newsletterSendRepo.save({ id, workspaceId: WORKSPACE_ID, campaignId: id === "other-campaign" ? "c-2" : "c-1", audienceSnapshotId: "snap-1", subscriberId: id, recipientEmail: "reader@example.com", status: "delivered", attempts: 1, idempotencyKey: id, providerMessageId: null, lastError: null, nextAttemptAt: null, createdAt: NOW, updatedAt: NOW });
  }
  const tool = buildNewsletterRegistrations(deps).find(tool => tool.descriptor.id === "newsletter_list_send_log")!;
  const context = { executionId: "exec-page", principal: { id: PRINCIPAL_ID }, run: { id: "run-page" }, signal: new AbortController().signal };
  const first = await tool.handler({ ...context, input: { campaignId: "c-1" } }) as { sends: { id: string }[]; nextCursor: string; truncated: boolean };
  assert.equal(first.sends.length, 100);
  assert.equal(typeof first.nextCursor, "string");
  assert.equal(first.truncated, true);
  const second = await tool.handler({ ...context, input: { campaignId: "c-1", cursor: first.nextCursor } }) as { sends: { id: string }[]; nextCursor: null; truncated: boolean };
  assert.deepEqual(second.sends.map(row => row.id), ["send-100"]);
  assert.equal(second.nextCursor, null);
  assert.equal(second.truncated, false);
  assert.deepEqual([...first.sends, ...second.sends].map(row => row.id), ids);
});

test("campaign updates replace supplied fields and preserve omitted fields", async () => {
  const deps = makeRouteDeps();
  await seedList(deps);
  await deps.newsletterListRepo.save({ id: "l-2", workspaceId: WORKSPACE_ID, name: "Other", slug: "other", isDefault: false, status: "active", createdAt: NOW, updatedAt: NOW });
  const tool = buildNewsletterRegistrations(deps).find(tool => tool.descriptor.id === "newsletter_create_campaign")!;
  const context = { executionId: "exec", principal: { id: PRINCIPAL_ID }, run: { id: "run" }, signal: new AbortController().signal };
  const created = await tool.handler({ ...context, input: { subject: "Initial", fromName: "Initial sender", fromEmail: "first@example.com", replyTo: "first-reply@example.com", listId: "l-1" } }) as { campaign: { id: string; preheader: string | null } };
  assert.equal(created.campaign.preheader, null);
  const update = buildNewsletterRegistrations(deps).find(tool => tool.descriptor.id === "newsletter_update_campaign")!;
  const fields = { subject: "Replacement", preheader: "New preview", fromName: "New sender", fromEmail: "new@example.com", replyTo: "new-reply@example.com", listId: "l-2" };
  const updated = await update.handler({ ...context, input: { campaignId: created.campaign.id, ...fields } });
  assert.deepEqual(updated, { campaign: { ...created.campaign, ...fields, version: 2 } });
  const preserved = await update.handler({ ...context, input: { campaignId: created.campaign.id } });
  assert.deepEqual(preserved, { campaign: { ...created.campaign, ...fields, version: 3 } });
  const stored = await deps.newsletterCampaignRepo.findById({ workspaceId: WORKSPACE_ID, id: created.campaign.id });
  assert.ok(stored);
  assert.deepEqual({ subject: stored.subject, preheader: stored.preheader, fromName: stored.fromName, fromEmail: stored.fromEmail, replyTo: stored.replyTo, listId: stored.listId, version: stored.version }, { ...fields, version: 3 });
});

test("campaign listing filters matching status and leaves absent, empty and non-string status unfiltered", async () => {
  const deps = makeRouteDeps();
  const campaign = { id: "draft", workspaceId: WORKSPACE_ID, status: "draft" as const, subject: "Draft", preheader: null, fromName: "Sender", fromEmail: "sender@example.com", replyTo: "reply@example.com", listId: "l-1", scheduledAt: null, sendStartedAt: null, audienceSnapshotId: null, counters: { recipients: 0, delivered: 0, failed: 0, bounced: 0, complained: 0, unsubscribed: 0 }, version: 1, createdByPrincipal: PRINCIPAL_ID, createdAt: NOW, updatedAt: NOW };
  await deps.newsletterCampaignRepo.saveCampaignRow(campaign);
  await deps.newsletterCampaignRepo.saveCampaignRow({ ...campaign, id: "sent", status: "sent", subject: "Sent" });
  const tool = buildNewsletterRegistrations(deps).find(tool => tool.descriptor.id === "newsletter_list_campaigns")!;
  const context = { executionId: "exec", principal: { id: PRINCIPAL_ID }, run: { id: "run" }, signal: new AbortController().signal };
  for (const [input, expected] of [[{}, ["draft", "sent"]], [{ status: "" }, ["draft", "sent"]], [{ status: 7 }, ["draft", "sent"]], [{ status: "draft" }, ["draft"]], [{ status: "paused" }, []]] as const) {
    const result = await tool.handler({ ...context, input }) as { campaigns: { id: string }[] };
    assert.deepEqual(result.campaigns.map(row => row.id).sort(), expected);
  }
});

test("subscription creation preserves an explicit import source", async () => {
  const deps = makeRouteDeps();
  await seedList(deps);
  deps.newsletterSubscriberDirectory = { getContact: async () => ({ workspaceId: WORKSPACE_ID, subscriberId: "imported", email: "reader@example.com", emailDeliverable: true }), getContacts: async () => [] };
  deps.originRegistry = { canonicalOrigin: async () => ({ scheme: "https", host: "example.com", verifiedAt: NOW, source: "workspace-setting" }), isAllowedRedirectTarget: async () => true, isAllowedEgressTarget: async () => true };
  deps.mailer = { capabilities: () => ({ driver: "memory", supportsIdempotencyKey: true, supportsWebhookFeedback: false, supportsAttachments: false, maxBatchSize: 1 }), send: async () => ({ ok: true, providerMessageId: "mail", acceptedAt: NOW }), sendBatch: async () => [] };
  const tool = buildNewsletterRegistrations(deps).find(tool => tool.descriptor.id === "newsletter_create_subscription")!;
  const result = await tool.handler({ executionId: "exec", principal: { id: PRINCIPAL_ID }, run: { id: "run" }, input: { listId: "l-1", subscriberId: "imported", source: "import" }, signal: new AbortController().signal }) as { subscription: { id: string; source: string } };
  assert.equal(result.subscription.source, "import");
  assert.equal((await deps.newsletterSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: result.subscription.id }))!.source, "import");
});
