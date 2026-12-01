import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryCustomCredentialSetRepo, CustomCredentialSecretStoreUnconfiguredError } from "#src/features/custom-credentials/index";
import type { MailAdapterRegistry } from "@jini-ai/agent-plugins/lifecycle/mail";
import type { HttpClientPort } from "#src/platform/http/index";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { loadMailProviderCatalog, SMTP_PROVIDER_SETUP, credentialFailureReason, resolveMailCredential, type MailProviderCatalogDeps } from "../mail-provider-catalog.js";
import { createCustomCredential } from "#src/features/custom-credentials/index";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";

/**
 * @file `MailProviderCatalog.setupFor`: SMTP's protocol form is core, a plugin's comes from its
 * descriptor (or plain defaults from its credential keys), and keyless providers ask for nothing.
 */

const module = (id: string) => ({ id, capabilities: { hosted: true, feedback: false, domainVerification: false }, create: () => { throw new Error("unused"); } }) as never;

function registry(): MailAdapterRegistry {
  const base = { module: "a.mjs", feedback: false, schemaVersion: 2 as const };
  return { refusals: [], list: () => [
    { pluginId: "p", module: module("declared"), descriptor: { ...base, id: "declared", label: "Declared", credentialLabel: "Declared key", credentialKeys: ["token"], setup: { helpUrl: "https://declared.test", fields: [{ key: "token", label: "Secret", type: "secret", required: true }] } } },
    { pluginId: "p", module: module("plain"), descriptor: { ...base, id: "plain", label: "Plain", credentialLabel: "Plain key", credentialKeys: ["token"] } },
    { pluginId: "p", module: module("keyless"), descriptor: { ...base, id: "keyless", label: "Keyless", credentialLabel: "unused", credentialKeys: [] } },
    { pluginId: "p", module: { create: () => { throw new Error("unused"); } } as never, descriptor: { id: "legacy", label: "Legacy", module: "a.mjs", credentialLabel: "Legacy key" } },
  ] };
}

test("setupFor: core SMTP form, declared plugin form, defaults from credential keys, nothing for keyless or unknown", async () => {
  const catalog = await loadMailProviderCatalog({
    workspaceId: "ws", customCredentialRepo: new InMemoryCustomCredentialSetRepo(), sealer: {} as SecretSealerPort, httpClient: {} as HttpClientPort,
    loadMailAdapters: async () => registry(),
  });
  assert.equal(catalog.setupFor({ id: "smtp" }), SMTP_PROVIDER_SETUP);
  assert.deepEqual(SMTP_PROVIDER_SETUP.fields.map((f) => [f.key, f.type]), [["baseUrl", "url"], ["username", "text"], ["token", "secret"]]);
  assert.deepEqual(catalog.setupFor({ id: "declared" }), { helpUrl: "https://declared.test", fields: [{ key: "token", label: "Secret", type: "secret", required: true }] });
  assert.deepEqual(catalog.setupFor({ id: "plain" }).fields.map((f) => f.key), ["token", "baseUrl"]);
  assert.deepEqual(catalog.setupFor({ id: "legacy" }).fields.map((f) => f.key), ["token", "baseUrl"]);
  assert.deepEqual(catalog.setupFor({ id: "keyless" }), { fields: [] });
  assert.deepEqual(catalog.setupFor({ id: "console" }), { fields: [] });
  assert.equal(catalog.credentialLabelFor({ id: "keyless" }), undefined);
  assert.equal(catalog.credentialLabelFor({ id: "legacy" }), "Legacy key");
});

test("a saved SMTP row without username is incomplete in the configuration DTO", async () => {
  const { describeMailProviders } = await import("../mail-provider-configuration.js");
  const { MAIL_SMTP_CREDENTIAL_LABEL } = await import("../mail-provider-catalog.js");
  const catalog = await loadMailProviderCatalog({ workspaceId: "ws", customCredentialRepo: new InMemoryCustomCredentialSetRepo(), sealer: {} as SecretSealerPort, httpClient: {} as HttpClientPort, loadMailAdapters: async () => registry() });
  const report = describeMailProviders({ catalog, records: [{ id: "smtp-key", label: MAIL_SMTP_CREDENTIAL_LABEL, updatedAt: "2026-10-22T00:00:00Z" }] as never, setting: { transactional: "smtp", bulk: "smtp" } });
  const smtp = report.providers.find(p => p.id === "smtp")!;
  assert.equal(smtp.pluginId, undefined);
  assert.equal(report.providers.find(p => p.id === "declared")?.pluginId, "p");
  assert.equal(report.providers.find(p => p.id === "keyless")?.pluginId, "p");
  assert.equal(smtp.credential.saved, false); assert.equal(smtp.selectable, false);
  assert.equal(smtp.refusal, `has no complete saved credential "${MAIL_SMTP_CREDENTIAL_LABEL}" under Access Tokens (category "ops")`);
});


test("credential failures disclose fixed text while preserving detail only in server diagnostics", () => {
  for (const err of [new CustomCredentialSecretStoreUnconfiguredError("token=secret-decrypt"), new Error("token=secret-store"), "secret-non-error"]) {
    const diagnostics: unknown[][] = [];
    const reason = credentialFailureReason({ label: "Mail key", err }, { log: (...args) => { diagnostics.push(args); } });
    assert.equal(reason, err instanceof CustomCredentialSecretStoreUnconfiguredError ? 'the "Mail key" credential is saved but could not be decrypted' : 'the "Mail key" credential could not be read');
    assert.doesNotMatch(reason, /secret/);
    assert.deepEqual(diagnostics, [["[mail] credential lookup failed", err]]);
    assert.equal(credentialFailureReason({ label: "Mail key", err }, { log: () => { throw new Error("logger unavailable"); } }), reason);
  }
});

test("credential failures use console.error by default and keep its failure out of the caller's reason", t => {
  const error = new Error("private vault failure");
  const logged = t.mock.method(console, "error", () => {});
  assert.equal(credentialFailureReason({ label: "Delivery key", err: error }), 'the "Delivery key" credential could not be read');
  assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["[mail] credential lookup failed", error]]);
  logged.mock.mockImplementation(() => { throw new Error("stderr closed"); });
  assert.equal(credentialFailureReason({ label: "Delivery key", err: error }), 'the "Delivery key" credential could not be read');
});

test("resolveMailCredential: the first saved label wins; SMTP needs a username, an API provider does not", async () => {
  const workspaceId = "00000000-0000-4000-8000-000000000001" as MailProviderCatalogDeps["workspaceId"];
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const repo = new InMemoryCustomCredentialSetRepo();
  let n = 0;
  const vault = { repo, sealer, keyring, clock: { nowMs: () => 0 }, idGen: { newId: () => `cred-${++n}` } };
  await createCustomCredential(vault, { workspaceId, label: "Mail API", category: "general", baseUrl: "https://mail.example.test", connection: { token: "api-tok" } });
  await createCustomCredential(vault, { workspaceId, label: "SMTP login", category: "general", baseUrl: "https://smtp.example.test", connection: { token: "smtp-pass", username: "mailer" } });
  const deps = { workspaceId, customCredentialRepo: repo, sealer } as unknown as MailProviderCatalogDeps;

  assert.deepEqual(await resolveMailCredential({ deps, labels: ["Missing", "Mail API"], id: "acme-mail" }), { token: "api-tok", baseUrl: "https://mail.example.test" });
  assert.equal(await resolveMailCredential({ deps, labels: ["Mail API"], id: "smtp" }), null, "SMTP without a username is not usable");
  assert.deepEqual(await resolveMailCredential({ deps, labels: ["SMTP login", "Mail API"], id: "smtp" }), { token: "smtp-pass", baseUrl: "https://smtp.example.test", username: "mailer" });
  assert.equal(await resolveMailCredential({ deps, labels: ["Missing"], id: "acme-mail" }), null);
});
