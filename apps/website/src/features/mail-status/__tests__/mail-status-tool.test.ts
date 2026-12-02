import type { ChatDeleteSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import assert from "node:assert/strict";
import test from "node:test";
import { isReadOnlyTool, type ToolExecutionContext } from "@jini-ai/core";
import { createConsoleMailProvider, toPositionalMailer } from "@jini-ai/platform/mail";
import { SmtpMailerAdapter } from "@jini-ai/platform/mail/smtp";
import type { PositionalMailer as MailerPort } from "@jini-ai/platform/mail";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import type { ToolExecutionOptions } from "@jini-ai/core";
import { nativeToolMetadata } from "#src/contracts/core/tool-metadata/index";
import { mailStatusDerivedRisk } from "@jini-ai/user-management/mail/status/tool-registrations";
import { buildMailStatusRegistrations, contributeMailStatusTools, type MailStatusToolDeps } from "../tool-registrations.js";

const NOTE = "Email sending is not configured: messages are printed to the server console and never leave this machine. Set up a mail provider agent plugin and save its key in Access Tokens to send real email.";
function exchanges() {
  let count = 0;
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => `exchange-${++count}` }, defaultChannel: "mcp-ui" });
  /** Options whose card is answered by the owner with `decision`. */
  const answer = (toolId: string, decision: "confirm" | "cancel" = "confirm", before?: () => void): ToolExecutionOptions => ({ emitSurface: async () => {
    before?.();
    store.deliver({ exchangeId: `exchange-${count}`, principalId: "owner", params: { decision } }, { toolId });
  } });
  return { store, answer };
}
const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "owner" }, run: { id: "r" }, input: {}, signal: new AbortController().signal };
function tool(mailer: MailerPort, allow = true) {
  return buildMailStatusRegistrations({ deps: { workspaceId: "ws", mailer, authorize: async (request) => { assert.deepEqual(request, { principalId: "owner", permission: "admin.forms.manage", workspaceId: "ws", entityType: "mail" }); return { allowed: allow, reason: "fixture grant" }; } }, surfaces: { surfaceExchanges: exchanges().store } })[0]!;
}

test("console driver reports false and the exact recovery note", async () => {
  assert.deepEqual(await tool(toPositionalMailer({ mailer: createConsoleMailProvider({ clock: { nowMs: () => Date.now() }, preview: () => {} }).create({ credential: { token: "" }, kit: {} as never }) })).handler(ctx), { mailDeliveryAvailable: false, driver: "console", note: NOTE });
});

test("a real SMTP adapter reports available without sending a message", async () => {
  const mailer = toPositionalMailer({ mailer: new SmtpMailerAdapter({ transport: { sendMail: async () => assert.fail("status must not send") }, clock: { nowMs: () => 0 } }) });
  assert.deepEqual(await tool(mailer).handler(ctx), { mailDeliveryAvailable: true, driver: "smtp", note: "Email sending is configured." });
});

test("status permission denial precedes reading capabilities", async () => {
  const mailer = toPositionalMailer({ mailer: createConsoleMailProvider({ clock: { nowMs: () => Date.now() }, preview: () => {} }).create({ credential: { token: "" }, kit: {} as never }) });
  mailer.capabilities = () => assert.fail("denied capabilities read");
  await assert.rejects(() => tool(mailer, false).handler(ctx), { name: "ToolInputError", message: "MAIL_STATUS_FORBIDDEN: principal 'owner' is not authorized for 'admin.forms.manage' (fixture grant)" });
});

test("mail status descriptor is readOnly with derived none risk", () => {
  assert.equal(isReadOnlyTool({ descriptor: tool(toPositionalMailer({ mailer: createConsoleMailProvider({ clock: { nowMs: () => Date.now() }, preview: () => {} }).create({ credential: { token: "" }, kit: {} as never }) })).descriptor }), true);
  assert.equal(mailStatusDerivedRisk.get("system_get_mail_status"), "none");
});

test("with a status source the tool adds state, lanes, warnings and providers", async () => {
  const report = { state: "ready" as const, lanes: [], warnings: ["sender_unverified" as const], providers: [], refusals: ["plugin 'x' was not loaded"], checkedAt: "2026-10-22T00:00:00.000Z" };
  const registration = buildMailStatusRegistrations({ deps: { workspaceId: "ws", mailer: toPositionalMailer({ mailer: createConsoleMailProvider({ clock: { nowMs: () => Date.now() }, preview: () => {} }).create({ credential: { token: "" }, kit: {} as never }) }), authorize: async () => ({ allowed: true, reason: "grant" }), mailStatus: async () => report }, surfaces: { surfaceExchanges: exchanges().store } })[0]!;
  assert.deepEqual(await registration.handler(ctx), { mailDeliveryAvailable: false, driver: "console", note: NOTE, ...report });
});

test("the contributor registers the diagnostic under its own domain", () => {
  const contributor = contributeMailStatusTools();
  assert.equal(contributor.domain, "system-mail");
  const { deps, store, registrations } = controls();
  assert.deepEqual(contributor.build(deps, { surfaceExchanges: store }).map((registration) => registration.descriptor.id), registrations.map((registration) => registration.descriptor.id));
  assert.equal(contributor.risk, mailStatusDerivedRisk);
});

// ---------------------------------------------------------------------------------------------
// mail_set_provider / mail_send_test: approval-gated, never rememberable, fail closed.
// ---------------------------------------------------------------------------------------------

function controls(overrides: Partial<MailStatusToolDeps> = {}, grants: string[] = ["admin.forms.manage", "settings.workspace.write"]) {
  const x = exchanges();
  const selected: unknown[] = [];
  const sent: { message: { to: { email: string }; from: { email: string } }; options: Record<string, unknown> }[] = [];
  const allowed = new Set(grants);
  const mailer: MailerPort = {
    capabilities: () => ({ driver: "smtp", supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }),
    send: async (message, options) => { sent.push({ message, options: options as never }); return { ok: true, providerMessageId: "pm-1", acceptedAt: "2026-10-21T00:00:00.000Z" }; },
    sendBatch: async () => [],
  };
  const deps: MailStatusToolDeps = {
    workspaceId: "ws", mailer,
    authorize: async ({ permission }) => ({ allowed: allowed.has(permission), reason: "fixture grant" }),
    mailProviderControl: {
      check: async ({ id }) => (id === "smtp" ? { ok: true, label: "SMTP server" } : { ok: false, reason: `'${id}' is not an installed mail provider` }),
      select: async (input) => { selected.push(input); },
      readSelection: async () => ({ setting: { transactional: "before", bulk: "before" }, revisionSeq: 7 }),
    },
    userRepo: { findByPrincipalId: async () => ({ principalId: "owner", workspaceId: "ws", username: "owner", email: "owner@example.com", passwordHash: "x", version: 1 }) },
    mailSenderIdentity: { resolve: async () => ({ email: "news@example.com", name: "Site" }) },
    ...overrides,
  };
  const surfaces: ChatDeleteSurfaceDeps = { surfaceExchanges: x.store, assertAccessApprover: async () => {} };
  const registrations = buildMailStatusRegistrations({ deps, surfaces });
  const call = (name: string, input: unknown = {}, options: ToolExecutionOptions = {}) =>
    registrations.find((r) => r.descriptor.id === name)!.handler({ ...ctx, input }, options);
  return { ...x, deps, call, selected, sent, revoke: (name: string) => allowed.delete(name), registrations };
}

test("mail_set_provider and mail_send_test are approval cards, never read-only, with derived write risk", () => {
  const f = controls();
  for (const name of ["mail_set_provider", "mail_send_test"]) {
    assert.equal(f.registrations.find((r) => r.descriptor.id === name)!.descriptor.readOnly, false);
    assert.equal(mailStatusDerivedRisk.get(name), "mutates-durable-state");
    assert.ok(nativeToolMetadata.redeemableIds.has(name), `${name} is redeemable only through its card`);
  }
});

test("mail_set_provider sets both lanes only after the person confirms", async () => {
  const f = controls();
  await assert.rejects(f.call("mail_set_provider", { providerId: "smtp" }), /NO_CONFIRMATION_CHANNEL/);
  assert.deepEqual(await f.call("mail_set_provider", { providerId: "smtp" }, f.answer("mail_set_provider", "cancel")), { set: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.deepEqual(f.selected, []);
  assert.deepEqual(await f.call("mail_set_provider", { providerId: " smtp " }, f.answer("mail_set_provider")), { set: true, providerId: "smtp" });
  assert.deepEqual(f.selected, [{ id: "smtp", principalId: "owner", expectedRevisionSeq: 7 }]);
  // Not rememberable: the next call asks again.
  await assert.rejects(f.call("mail_set_provider", { providerId: "smtp" }), /NO_CONFIRMATION_CHANNEL/);
});

test("mail_set_provider refuses an unknown or keyless provider, bad input, a missing seam and a revoked grant", async () => {
  const f = controls();
  await assert.rejects(f.call("mail_set_provider", { providerId: "postal" }, f.answer("mail_set_provider")), /Cannot switch to 'postal' is not an installed mail provider\. Nothing was changed\./);
  await assert.rejects(f.call("mail_set_provider", { providerId: "" }), /providerId must be an installed provider id/);
  await assert.rejects(f.call("mail_set_provider", { providerId: 3 }), /providerId must be an installed provider id/);
  await assert.rejects(f.call("mail_set_provider", { providerId: "smtp", confirm: true }));
  await assert.rejects(controls({ mailProviderControl: undefined }).call("mail_set_provider", { providerId: "smtp" }), /selection is unavailable/);
  await assert.rejects(f.call("mail_set_provider", { providerId: "smtp" }, f.answer("mail_set_provider", "confirm", () => f.revoke("settings.workspace.write"))), /not authorized/);
  assert.deepEqual(f.selected, []);
});

test("mail_send_test sends one transactional, interactive message to the operator's own address after approval", async () => {
  const f = controls();
  await assert.rejects(f.call("mail_send_test"), /NO_CONFIRMATION_CHANNEL/);
  // `.length`, not deepEqual([]): an assertion signature would narrow `sent` to never[] below.
  assert.equal(f.sent.length, 0);
  const { at, ...result } = await f.call("mail_send_test", {}, f.answer("mail_send_test")) as { at: string };
  assert.match(at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(result, { sent: true, outcome: "accepted", to: "owner@example.com", from: "news@example.com", driver: "smtp", providerMessageId: "pm-1" });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.message.to.email, "owner@example.com");
  assert.equal(f.sent[0]!.message.from.email, "news@example.com");
  assert.deepEqual(f.sent[0]!.options, { mailTestApproval: { providerId: null, driver: "smtp", from: { email: "news@example.com", name: "Site" }, mode: "off", effectiveRecipient: "owner@example.com" }, idempotencyKey: "mail:test:owner:e", workspaceId: "ws", sourceContext: { module: "mail", ref: "e" }, purpose: "transactional", lane: "interactive" });
});

test("mail_send_test's card names the sender and the provider's label, and falls back to the driver", async () => {
  const card = async (overrides: Partial<MailStatusToolDeps>) => {
    const f = controls(overrides);
    const surfaces: unknown[] = [];
    const answered = f.answer("mail_send_test");
    await f.call("mail_send_test", {}, { emitSurface: async (...args) => { surfaces.push(args); return answered.emitSurface!(...args); } });
    return JSON.stringify(surfaces);
  };
  const labelled = await card({ mailTestProvider: async () => "smtp",
    mailProviderControl: { describe: async () => ({ providers: [{ id: "smtp", label: "SMTP server" }] }) } as never });
  assert.match(labelled, /<dt>From<\/dt><dd>news@example.com<\/dd>/);
  assert.match(labelled, /<dt>Through<\/dt><dd>SMTP server<\/dd>/);
  // A failed catalog read is display-only: the card still prepares, naming the driver.
  const unlabelled = await card({ mailTestProvider: async () => "smtp",
    mailProviderControl: { describe: async () => { throw new Error("catalog down"); } } as never });
  assert.match(unlabelled, /<dt>Through<\/dt><dd>smtp<\/dd>/);
});

test("mail_send_test reports a refusal, uses a username address, and refuses an account with no address", async () => {
  const refusing = controls();
  refusing.deps.mailer.send = async () => ({ ok: false, retryable: false, errorCode: "MAIL_UNCONFIGURED", message: "no provider" });
  const { at: _at, ...refused } = await refusing.call("mail_send_test", {}, refusing.answer("mail_send_test")) as { at: string };
  assert.deepEqual(refused, { sent: false, outcome: "failed", to: "owner@example.com", from: "news@example.com", driver: "smtp", errorCode: "MAIL_UNCONFIGURED", message: "No mail provider is configured. Nothing was sent.", retryable: false });
  const byUsername = controls({ userRepo: { findByPrincipalId: async () => ({ principalId: "owner", workspaceId: "ws", username: "ops@example.com", passwordHash: "x", version: 1 }) } });
  assert.equal((await byUsername.call("mail_send_test", {}, byUsername.answer("mail_send_test")) as { to: string }).to, "ops@example.com");
  const none = controls({ userRepo: { findByPrincipalId: async () => null } });
  await assert.rejects(none.call("mail_send_test"), /Your account has no email address/);
  await assert.rejects(controls({ userRepo: undefined }).call("mail_send_test"), /Your account has no email address/);
  const denied = controls({}, ["settings.workspace.write"]);
  await assert.rejects(denied.call("mail_send_test"), /not authorized/);
  const revoked = controls();
  await assert.rejects(revoked.call("mail_send_test", {}, revoked.answer("mail_send_test", "confirm", () => revoked.revoke("admin.forms.manage"))), /not authorized/);
  assert.deepEqual(revoked.sent, []);
});

test("mail_send_test without a composed sender resolver falls back to the mailer's own (a delivering mailer then refuses)", async () => {
  const f = controls({ mailSenderIdentity: undefined });
  await assert.rejects(f.call("mail_send_test", {}, f.answer("mail_send_test")), /No sender address is configured/);
  assert.deepEqual(f.sent, []);
});


test("mail_set_provider discloses fixed scoped lanes and verifies the human before and after approval", async () => {
  const f = controls();
  const checks: string[] = [];
  const surfaces: ChatDeleteSurfaceDeps = { surfaceExchanges: f.store,
    assertAccessApprover: async ({ principalId }) => { checks.push(principalId); } };
  const registrations = buildMailStatusRegistrations({ deps: f.deps, surfaces });
  const registration = registrations.find(r => r.descriptor.id === "mail_set_provider")!;
  await registration.handler({ ...ctx, input: { providerId: "smtp" } }, { emitSurface: async emission => {
    assert.deepEqual(checks, ["owner"]);
    assert.equal(f.selected.length, 0);
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    for (const text of ["Mail provider", "before", "smtp", "Transactional and bulk mail"]) assert.ok(html.includes(text), text);
    // The card names the resource; the exact principal and revision remain bound to the write below.
    assert.doesNotMatch(html, /core\.mail\.provider|"(?:personId|siteId|revision)"\s*:/);
    await f.answer("mail_set_provider").emitSurface!(emission);
  } });
  assert.deepEqual(checks, ["owner", "owner"]);
  assert.deepEqual(f.selected, [{ id: "smtp", principalId: "owner", expectedRevisionSeq: 7 }]);
});

test("mail_set_provider refuses when the exact selection snapshot cannot be read", async () => {
  const f = controls({ mailProviderControl: { check: async () => ({ ok: true, label: "SMTP" }), select: async () => assert.fail("no write") } });
  await assert.rejects(f.call("mail_set_provider", { providerId: "smtp" }, f.answer("mail_set_provider")), /selection snapshot is unavailable/);
});
