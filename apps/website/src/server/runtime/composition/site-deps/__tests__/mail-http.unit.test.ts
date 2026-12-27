import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { sql } from "kysely";
import { notifyExternalMcpRosterChanged } from "../../../../../assistant/external-mcp-roster-change.js";
import type { MailSendLedgerPort } from "@jini-ai/core/contracts/mail";
import { EgressRefusedError } from "#src/platform/http/index";
import { freshSqliteContentKernel } from "#src/platform/db/kernel/__tests__/dialect-matrix";

/**
 * @file `composeMailHttp`'s mailer ports and the publish peer client: the sender reads go through
 * the mail-sender setting (the composition's workspace for the From address, the caller's for the
 * configured sender), the durable-outbox readiness and plugin enable are forwarded with the
 * composed lifecycle, and an injected publish peer client is used as-is instead of a built one.
 * The site mailer, mail-sender read, outbox readiness and plugin enable are recorders.
 */

type MailerRequired = { readSenderEmail: () => Promise<string>; readConfiguredSender: (required: { workspaceId: string }) => Promise<unknown>;
  resolve: { loadMailAdapters: () => Promise<{ list: () => unknown[]; refusals: string[] }> };
  delivery: { ledger: MailSendLedgerPort } };
type MailerOptional = { durableOutboxReady: (required: unknown) => unknown; setAgentPluginEnabled: (input: unknown) => unknown };
const handed: { required?: MailerRequired; optional?: MailerOptional } = {};
const senderReads: Array<{ settingsRepo: unknown; workspaceId: string; getEffective: unknown }> = [];
const outboxReads: unknown[] = [];
const enables: unknown[][] = [];
const adapterLoads: unknown[][] = [];
mock.module(new URL("../../site-mailer.js", import.meta.url).href, { namedExports: {
  createSiteMailer: (required: MailerRequired, optional: MailerOptional) => { handed.required = required; handed.optional = optional; return { mailer: "recorded" }; },
} });
const mailSender = await import("@jini-ai/cms/settings/site/mail-sender");
mock.module("@jini-ai/cms/settings/site/mail-sender", { namedExports: { ...mailSender,
  readMailSenderSetting: async (input: (typeof senderReads)[number]) => { senderReads.push(input); return { email: `news@${input.workspaceId}.test`, name: "Bakery" }; },
} });
const readiness = await import("@jini-ai/cms/forms/site/mail-outbox-readiness");
mock.module("@jini-ai/cms/forms/site/mail-outbox-readiness", { namedExports: { ...readiness,
  formsMailOutboxReady: (required: unknown) => { outboxReads.push(required); return { ready: true }; },
} });
const setEnabled = await import("#src/features/agent-plugins/set-enabled");
mock.module("#src/features/agent-plugins/set-enabled", { namedExports: { ...setEnabled,
  setAgentPluginEnabled: (...args: unknown[]) => { enables.push(args); return Promise.resolve({ enabled: true }); },
} });
const { getEffective } = await import("@jini-ai/core/settings");
const adapters = await import("#src/features/agent-plugins/mail-adapter-registry");
mock.module("#src/features/agent-plugins/mail-adapter-registry", { namedExports: { ...adapters,
  loadMailAdapterRegistry: async (...args: unknown[]) => {
    adapterLoads.push(args);
    return { list: () => [{ id: "mail-a" }], refusals: ["mail-b: unavailable"] };
  },
} });
const { composeMailHttp } = await import("../mail-http.js");

type Required = Parameters<typeof composeMailHttp>[0];
const settingsRepo = { repo: "settings" };
const lifecycle = { loadPluginContributions: async () => [] };

function compose(overrides: Required["overrides"], { kernel = {} }: { kernel?: unknown } = {}) {
  // Cleared so an earlier test's recording cannot stand in for this composition's.
  delete handed.required;
  delete handed.optional;
  return composeMailHttp({
    workspaceId: "site-7", customCredentialSetRepo: {}, siteAssistantSecretSealer: {}, observability: undefined,
    agentPluginLifecycle: lifecycle, externalMcpServerRepo: {}, runtimeMode: "production", settingsRepo,
    clock: { nowMs: () => 7, nowIso: () => "2031-02-03T04:05:06.000Z" }, idGen: { newId: () => "id-1" },
    settingsPrincipals: {}, identity: { authorize: async () => ({ allowed: true }) }, siteTitleReady: new Promise(() => {}),
    kernel, originRegistry: {}, overrides,
  } as unknown as Required);
}

test("the mailer's sender reads use the mail-sender setting: this workspace's From address, the caller's configured sender", async () => {
  compose({});
  const required = handed.required;
  assert.ok(required, "the site mailer was composed");
  assert.equal(await required.readSenderEmail(), "news@site-7.test");
  assert.deepEqual(await required.readConfiguredSender({ workspaceId: "site-9" }), { email: "news@site-9.test", name: "Bakery" });
  assert.deepEqual(senderReads, [{ settingsRepo, workspaceId: "site-7", getEffective }, { settingsRepo, workspaceId: "site-9", getEffective }]);
});

test("the mailer's outbox readiness and plugin enable forward to the forms outbox and the composed lifecycle", async () => {
  const result = compose({});
  const optional = handed.optional;
  assert.ok(optional, "the site mailer was composed");
  assert.deepEqual(optional.durableOutboxReady({ purpose: "newsletter" }), { ready: true });
  assert.deepEqual(outboxReads, [{ purpose: "newsletter" }]);
  assert.deepEqual(result.mailDurableOutboxReady({ purpose: "forms" } as never), { ready: true }, "the same readiness is returned");
  assert.deepEqual(await optional.setAgentPluginEnabled({ pluginId: "resend", enabled: true }), { enabled: true });
  assert.deepEqual(enables, [[{ pluginId: "resend", enabled: true }, { lifecycle, notifyRosterChanged: notifyExternalMcpRosterChanged }]]);
});

test("an injected publish peer client is used as-is; without one a guarded client is built", async () => {
  const injected = { send: async () => ({ status: 204 }) };
  assert.equal(compose({ publishContentPeerHttpClient: injected } as unknown as Required["overrides"]).publishContentPeerHttpClient, injected);
  const built = compose({}).publishContentPeerHttpClient;
  // The built client applies the peer egress policy: a private address is refused before any connection.
  await assert.rejects(built.send({ method: "GET", url: "https://10.0.0.1/api/peer", headers: {}, timeoutMs: 1000 }),
    { constructor: EgressRefusedError, message: "egress to '10.0.0.1' (10.0.0.1) rejected: resolved address is private" });
});

test("mail adapters load lazily for the composed workspace through its plugin lifecycle", async () => {
  adapterLoads.length = 0;
  compose({});
  assert.deepEqual(adapterLoads, [], "adapter discovery waits until the mailer needs it");
  const required = handed.required;
  assert.ok(required, "the site mailer was composed");
  const registry = await required.resolve.loadMailAdapters();
  assert.deepEqual(registry.list(), [{ id: "mail-a" }]);
  assert.deepEqual(registry.refusals, ["mail-b: unavailable"]);
  assert.deepEqual(adapterLoads, [[{ workspaceId: "site-7" }, { loadContributions: lifecycle.loadPluginContributions }]]);
});

// Bug 2737: the ledger column exists (migration 0052), so the host turns the text on; the ledger then
// keeps the provider's redacted failure message next to the error code instead of the code alone.
test("the mailer's send ledger keeps the provider's failure text beside the error code", async t => {
  const kernel = freshSqliteContentKernel();
  t.after(() => kernel.close());
  await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('site-7', 'Site', 'site-7', '2031-02-03T04:05:06.000Z')`);
  compose({}, { kernel });
  const ledger = handed.required?.delivery.ledger;
  assert.ok(ledger, "the site mailer was composed with a send ledger");
  const key = { workspaceId: "site-7", idempotencyKey: "mail:one", recipient: "a@example.com" };
  await ledger.reserve({ ...key, payloadHash: "hash", lane: "transactional", providerId: "smtp" });
  await ledger.mark({ ...key, outcome: "failed", errorCode: "rejected", errorMessage: "The sender domain is not verified." });
  assert.deepEqual(await kernel.query(sql`SELECT outcome, error_code, error_message FROM mail_send_ledger`),
    [{ outcome: "failed", error_code: "rejected", error_message: "The sender domain is not verified." }]);
  await ledger.reserve({ ...key, payloadHash: "hash", lane: "transactional", providerId: "smtp" });
  assert.deepEqual(await kernel.query(sql`SELECT outcome, error_code, error_message FROM mail_send_ledger`),
    [{ outcome: "reserved", error_code: null, error_message: null }], "a retry clears the earlier failure text");
});
