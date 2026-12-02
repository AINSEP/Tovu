import path from "node:path";
import { fakeAttachments, vaultRow } from "#src/features/project-keys/__tests__/helpers";
import { createProjectKeys } from "#src/features/project-keys/host-bindings";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createContributionRegistry, type ToolContributor, type DerivedToolContributor, type ToolExecutionContext, type ToolHandler } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { createTempSiteLayoutFixture } from "#src/__tests__/fixtures/site-layout-context";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";

import type { AgentPluginStateStore } from "@jini-ai/core/contracts/site/agent-plugins-admin-surfaces";
import { parsePluginCredentialCards } from "@jini-ai/agent-plugins/connect";
import { buildCredentialSaveRegistrations } from "#src/features/custom-credentials/credential-save-tool";
import type { CredentialSaveAdapters } from "@jini-ai/agent-plugins/connect";
import { buildProviderSettingsCredentialHandler, buildProviderSettingsForm } from "@jini-ai/integrations/custom-credentials/provider-settings-card";
import { tovuProviderSettingsCardIdentity } from "#src/features/custom-credentials/tovu-credential-card-identity";
import { defineSecretCardTool } from "@jini-ai/ui/mcp-ui/secret-card";
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { buildProviderStatusRegistrations } from "#src/features/plugin-runtime/provider-status-tool";

import { createVaultProviderConfigSource, withAttachedProject } from "../provider-config-source.js";
import { bindProviderSettingsCardPorts, listProviderStatuses } from "../provider-settings-save.js";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";

/**
 * @file The assistant's provider-settings key card end to end, with DI fakes for the two vaults: an
 * agent plugin's card (the real bundled PostHog manifest) opened by `credential_save` kind
 * plugin-provider saves through the admin card's shared rule into the PROJECT store, never the site
 * vault, a credential row, the model-facing result or the transcript; `provider_status` reports
 * presence only.
 */

const PLUGIN = "analytics-posthog";
// Built at runtime so no literal key sits in the source.
const secret = ["phc", "test", String(Date.now()), "k3y"].join("_");

/** The provider plugin's declared settings, as its Jini manifest declares them. */
const record = {
  id: PLUGIN,
  manifest: { contributes: { providers: [{ contract: "product_analytics", id: "posthog", contractVersion: 1, settings: [
    { name: "host", label: "Region / host", required: true, default: "https://us.i.posthog.com", allowCustom: true,
      options: [{ value: "https://us.i.posthog.com", label: "US Cloud" }, { value: "https://eu.i.posthog.com", label: "EU Cloud" }] },
    { name: "apiKey", label: "Project API key", secret: true, required: true },
  ] }] } },
} as unknown as PluginDiscoveryRecord;

function fakeState(): { state: AgentPluginStateStore; rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  const view = ({ workspaceId, pluginId }: { workspaceId: string; pluginId: string }) => ({
    get: async ({ key }: { key: string }) => (rows.get(`${workspaceId}/${pluginId}/${key}`) ?? null) as never,
    set: async ({ key, value }: { key: string; value: unknown }) => { rows.set(`${workspaceId}/${pluginId}/${key}`, value); },
    delete: async () => {},
  });
  return { rows, state: { forPlugin: view, readerFor: view, describe: async ({ workspaceId, pluginId }: { workspaceId: string; pluginId: string }) => ({ keys: rows.has(`${workspaceId}/${pluginId}/provider.config`) ? [{ key: "provider.config", revision: 1 }] : [] }) } as unknown as AgentPluginStateStore };
}

const bundledCards = () => {
  const parsed = parsePluginCredentialCards({ raw: readFileSync(path.join(agentPluginSourceDir({ pluginId: "posthog" }), "plugin.json"), "utf8") });
  assert.equal(parsed.ok, true);
  return parsed.ok ? parsed.descriptors : [];
};

const refuse: ToolHandler = async () => { throw new Error("wrong save kind"); };

function installedDomain({ domain, deps, surfaces }: {
  domain: string; deps: AssistantToolRegistryDeps; surfaces: AssistantSurfaceDeps;
}, _options = {}) {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const contributor = contributions.contributors.list({}).find(candidate => candidate.domain === domain);
  assert.ok(contributor, `${domain} must be installed in the production catalog`);
  return contributor.build(deps, surfaces);
}

function catalogSurfaces(_required: Record<string, never>, _options = {}) {
  let sequence = 0;
  return { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: { nowMs: () => Date.UTC(2026, 10, 1) }, idGenerator: { newId: () => `catalog-exchange-${++sequence}` }, defaultChannel: "mcp-ui" }) };
}

test("the installed credential-save contributor saves provider settings through project custody and returns project usage", async t => {
  const layout = createTempSiteLayoutFixture({}); t.after(layout.cleanup);
  const project = fakeState(); const attachments = fakeAttachments();
  const config = createVaultProviderConfigSource({ state: project.state, workspaceId: "project", scope: "project" });
  const vault = new InMemoryVaultRepo({});
  await vault.put({ record: { ...vaultRow({ id: `plugin-state:${PLUGIN}:provider.config`, kind: "api-connection" }), isDefault: false }, expectedRevision: null });
  const applied: unknown[] = []; const authorized: unknown[] = [];
  const apply = async () => { applied.push(await config.read({ pluginId: PLUGIN })); return "restart" as const; };
  const providerUsage = async ({ pluginId }: { pluginId: string }) => {
    const users = await attachments.usersOf({ keyId: `plugin-state:${pluginId}:provider.config` });
    return { store: "project" as const, usedByThisSite: users.some(user => user.siteId === "site-a"), usedBy: users.map(user => user.siteName) };
  };
  const projectKeys = createProjectKeys({ vault, attachments, siteId: "site-a", siteName: "A", providerUsage, transaction: async ({ run }) => run(), reapply: apply });
  assert.deepEqual(await attachments.usersOf({ keyId: `plugin-state:${PLUGIN}:provider.config` }), []);
  const deps = { ...layout.deps, workspaceId: "ws", providerConfig: config, projectKeys, discoverPlugins: async () => [record],
    authorize: async (input: unknown) => { authorized.push(input); return { allowed: true, reason: "matched" }; },
    reapplyProvider: apply,
  } as unknown as AssistantToolRegistryDeps;
  const { surfaceExchanges } = catalogSurfaces({});
  const registration = installedDomain({ domain: "credential-save", deps, surfaces: { surfaceExchanges } }).find(item => item.descriptor.id === "credential_save");
  assert.ok(registration);
  const input = { kind: "provider-settings", target: PLUGIN }; const submitted = { host: "https://eu.i.posthog.com", apiKey: "composition-fixture-key" };
  let cards = 0; const transcript: string[] = [];
  const result = await registration.handler({ executionId: "composed-save", principal: { id: "owner" }, run: { id: "run" }, input, signal: new AbortController().signal }, {
    emitSurface: async surface => {
      transcript.push(JSON.stringify(surface));
      const resource = surface.payload.resource as { resource: { text: string } };
      const exchange = resource.resource.text.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
      if (!exchange) { assert.equal(cards, 1, "an outcome follows the answered card"); return; }
      cards++;
      assert.deepEqual(surfaceExchanges.deliver({ exchangeId: exchange[1]!, principalId: "owner", params: submitted }, { toolId: "credential_save" }), { ok: true });
    },
  });
  assert.equal(cards, 1);
  assert.deepEqual(result, { saved: true, configured: false, pluginId: PLUGIN, store: "project", keyId: `plugin-state:${PLUGIN}:provider.config`, usedByThisSite: true, usedBy: ["A"], appliesAt: "restart" });
  assert.deepEqual(project.rows.get(`project/${PLUGIN}/provider.config`), { settings: { host: submitted.host }, secrets: { apiKey: submitted.apiKey } });
  assert.deepEqual(applied, [{ settings: { host: submitted.host }, secrets: { apiKey: submitted.apiKey } }]);
  assert.deepEqual(await attachments.usersOf({ keyId: `plugin-state:${PLUGIN}:provider.config` }), [{ siteId: "site-a", siteName: "A" }]);
  assert.deepEqual(authorized, [{ workspaceId: "ws", principalId: "owner", permission: "admin.plugins.enable", entityType: "plugin" }]);
  assert.equal(JSON.stringify([result, ...transcript, input]).includes(submitted.apiKey), false);
});

test("the installed provider-status contributor authorizes an unconfigured site and propagates permission refusal before discovery", async () => {
  const authorized: unknown[] = []; let allowed = true;
  const deps = { workspaceId: "ws-status", discoverPlugins: async () => assert.fail("no provider config to discover"),
    authorize: async (input: unknown) => { authorized.push(input); return { allowed, reason: "catalog-test" }; },
  } as unknown as AssistantToolRegistryDeps;
  const { surfaceExchanges } = catalogSurfaces({});
  const registration = installedDomain({ domain: "provider-status", deps, surfaces: { surfaceExchanges } }).find(item => item.descriptor.id === "provider_status");
  assert.ok(registration);
  const ctx = { executionId: "status", principal: { id: "reader" }, run: { id: "run" }, input: {}, signal: new AbortController().signal };
  assert.deepEqual(await registration.handler(ctx, {}), { providers: [] });
  allowed = false;
  await assert.rejects(registration.handler(ctx, {}), { message: "principal 'reader' is not authorized for 'admin.plugins.read' (catalog-test)" });
  assert.deepEqual(authorized, Array(2).fill({ workspaceId: "ws-status", principalId: "reader", permission: "admin.plugins.read", entityType: "plugin" }));
});

test("the installed provider-status contributor scopes activation to its workspace and returns safe live application status", async () => {
  const config = createVaultProviderConfigSource({ state: fakeState().state, workspaceId: "ws-status", scope: "site" });
  await config.write({ pluginId: PLUGIN, config: { settings: { host: "https://private-host.example.test" }, secrets: { apiKey: "status-private-key" } } });
  const activationReads: unknown[] = []; const applyReads: unknown[] = [];
  const deps = { workspaceId: "ws-status", providerConfig: config, discoverPlugins: async () => [record],
    authorize: async () => ({ allowed: true, reason: "matched" }),
    pluginActivationRepo: { getActivation: async (input: unknown) => { activationReads.push(input); return { enabled: false, quarantineReason: "Manual hold" }; } },
    providerAppliesAt: (input: unknown) => { applyReads.push(input); return "restart" as const; },
  } as unknown as AssistantToolRegistryDeps;
  const { surfaceExchanges } = catalogSurfaces({});
  const registration = installedDomain({ domain: "provider-status", deps, surfaces: { surfaceExchanges } }).find(item => item.descriptor.id === "provider_status");
  assert.ok(registration);
  const result = await registration.handler({ executionId: "status", principal: { id: "reader" }, run: { id: "run" }, input: { pluginId: PLUGIN }, signal: new AbortController().signal }, {});
  assert.deepEqual(result, { providers: [{ pluginId: PLUGIN, fields: [
    { name: "host", label: "Region / host", required: true, default: "https://us.i.posthog.com", allowCustom: true,
      options: [{ value: "https://us.i.posthog.com", label: "US Cloud" }, { value: "https://eu.i.posthog.com", label: "EU Cloud" }] },
    { name: "apiKey", label: "Project API key", secret: true, required: true },
  ], settingsCard: { tool: "credential_save", input: { kind: "provider-settings", target: PLUGIN } }, enabled: false,
  configured: true, store: "site", keyId: `plugin-state:${PLUGIN}:provider.config`, usedByThisSite: true, usedBy: [], appliesAt: "restart", missing: [], quarantine: "Manual hold" }] });
  assert.deepEqual(activationReads, [{ workspaceId: "ws-status", pluginId: PLUGIN }]);
  assert.deepEqual(applyReads, [{ pluginId: PLUGIN }]);
  assert.doesNotMatch(JSON.stringify(result), /status-private-key|private-host/);
});

test("browser restart after a committed attached save produces a success card with reload guidance", async () => {
  const f = await fixture({ saved: { settings: { host: "https://eu.i.posthog.com" }, secrets: { apiKey: secret } },
    submit: { host: "https://eu.i.posthog.com", apiKey: "" }, reapply: async () => "restart" });
  assert.equal(f.result.saved, true);
  assert.equal(f.result.configured, true);
  assert.equal(f.result.appliesAt, "restart");
  assert.match(f.transcript, /Reload open pages or restart this site to finish applying the saved settings/);
  assert.doesNotMatch(f.transcript, /Check the key type|could not be applied live/);
  assert.equal(f.transcript.includes(secret), false);
});

/** credential_save with only the provider-settings adapter real; the human answer is the only other fake. */
async function fixture({ submit, saved, records = [record], reapply, direct = false }: { submit: Record<string, string>; saved?: { settings: Record<string, string>; secrets: Record<string, string> }; records?: PluginDiscoveryRecord[]; reapply?: () => Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>; direct?: boolean }) {
  const site = fakeState();
  const project = fakeState();
  const attachments = fakeAttachments();
  const config = withAttachedProject({ site: createVaultProviderConfigSource({ state: site.state, workspaceId: "ws", scope: "site" }) },
    { project: createVaultProviderConfigSource({ state: project.state, workspaceId: "project", scope: "project" }), attachments, siteId: "site-a", siteName: "A" });
  if (saved) await config.write({ pluginId: PLUGIN, config: saved });
  const appliedConfigs: unknown[] = [];
  const apply = async () => { appliedConfigs.push(await config.read({ pluginId: PLUGIN })); return reapply ? reapply() : "restart" as const; };
  const vault = new InMemoryVaultRepo({});
  await vault.put({ record: { ...vaultRow({ id: `plugin-state:${PLUGIN}:provider.config`, kind: "api-connection" }), isDefault: false }, expectedRevision: null });
  const projectKeys = createProjectKeys({ vault, attachments, siteId: "site-a", siteName: "A", providerUsage: config.usage,
    transaction: async ({ run }) => run(), reapply: apply });
  const clock = createSystemClock();
  const idGen = createRandomUuidGenerator();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock, idGenerator: idGen, defaultChannel: "mcp-ui" });
  const cards = direct ? [] : bundledCards();
  const authorized: string[] = [];
  const adapters: CredentialSaveAdapters = { apiCreate: refuse, apiRotate: refuse, mediaProvider: refuse, sourceControl: refuse, publishHost: refuse, agentPluginToken: refuse, pluginProvider: refuse,
    providerSettings: buildProviderSettingsCredentialHandler({ surfaces: { surfaceExchanges }, cards: { defineSecretCardTool, askThenReport }, identity: tovuProviderSettingsCardIdentity, loadCards: async () => cards, ports: {
      ...bindProviderSettingsCardPorts({ config, discoverPlugins: async () => records, reapply: apply }),
      authorize: async () => { authorized.push("admin.plugins.enable"); },
    } }) };
  const [registration] = buildCredentialSaveRegistrations({ adapters, loadPluginCredentialCards: async () => cards, authorizePluginProvider: async () => { authorized.push("custom-credentials.write"); },
    savedResult: input => projectKeys.savedResult(input) });
  let exchangeId = "";
  let transcript = "";
  const input = direct ? { kind: "provider-settings", target: PLUGIN } : { kind: "plugin-provider", target: "posthog" };
  const pending = registration!.handler({ executionId: "e1", principal: { id: "owner" }, run: { id: "r1" }, input, signal: new AbortController().signal } as unknown as ToolExecutionContext, {
    emitSurface: async (surface) => {
      transcript += JSON.stringify(surface);
      const resource = surface.payload.resource;
      assert.ok(resource && typeof resource === "object" && "resource" in resource);
      const content = resource.resource;
      assert.ok(content && typeof content === "object" && "text" in content && typeof content.text === "string");
      const html = content.text;
      const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
      if (match) exchangeId = match[1]!;
    },
  }).catch((error: unknown) => ({ thrown: error instanceof Error ? error.message : String(error) }));
  for (let tick = 0; tick < 200 && !exchangeId; tick++) await new Promise((resolve) => setImmediate(resolve));
  if (exchangeId) assert.ok(surfaceExchanges.deliver({ exchangeId, principalId: "owner", params: submit }, { toolId: "credential_save" }));
  const result = await pending as Record<string, unknown>;
  return { result, transcript, input, site, project, config, authorized, appliedConfigs };
}

test("the chat card saves the provider's settings into the PROJECT store, not the site vault; the key never reaches the result, transcript or model input", async () => {
  const f = await fixture({ submit: { host: "https://eu.i.posthog.com", apiKey: secret } });
  assert.deepEqual(f.result, { saved: true, configured: true, pluginId: PLUGIN, store: "project", keyId: `plugin-state:${PLUGIN}:provider.config`, usedByThisSite: true, usedBy: ["A"], appliesAt: "restart" });
  assert.deepEqual(f.appliedConfigs, [{ settings: { host: "https://eu.i.posthog.com" }, secrets: { apiKey: secret } }], "the single reapply can already read the saved key");
  assert.deepEqual(f.project.rows.get(`project/${PLUGIN}/provider.config`), { settings: { host: "https://eu.i.posthog.com" }, secrets: { apiKey: secret } });
  assert.equal(f.site.rows.size, 0, "nothing in the site vault");
  assert.deepEqual(f.authorized, ["custom-credentials.write", "admin.plugins.enable"], "the admin Settings card's save permission is checked too");
  assert.ok(f.transcript.includes("Connect PostHog"), "the agent plugin's copy is on the card");
  assert.ok(f.transcript.includes("EU Cloud") && f.transcript.includes("Custom…"), "the provider's declared choices are on the card");
  for (const seen of [JSON.stringify(f.result), f.transcript, JSON.stringify(f.input)]) assert.ok(!seen.includes(secret));
});

test("a Custom… choice saves the typed host", async () => {
  const f = await fixture({ submit: { host: "__custom", host__custom: "https://ph.example.test", apiKey: secret } });
  assert.equal(f.result.saved, true);
  assert.deepEqual((f.project.rows.get(`project/${PLUGIN}/provider.config`) as { settings: unknown }).settings, { host: "https://ph.example.test" });
});

test("the shared re-entry rule: a changed host with the saved key kept is refused and nothing is written", async () => {
  const saved = { settings: { host: "https://us.i.posthog.com" }, secrets: { apiKey: secret } };
  const f = await fixture({ saved, submit: { host: "https://eu.i.posthog.com", apiKey: "" } });
  assert.equal(f.result.saved, false);
  assert.match(String(f.result.message), /Changing Region \/ host needs Project API key entered again/);
  assert.deepEqual(f.project.rows.get(`project/${PLUGIN}/provider.config`), saved);
  assert.ok(!f.transcript.includes(secret), "the saved key is never put on the card");
});

test("a blank key with an unchanged host keeps the saved key", async () => {
  const saved = { settings: { host: "https://us.i.posthog.com" }, secrets: { apiKey: secret } };
  const f = await fixture({ saved, submit: { host: "https://us.i.posthog.com", apiKey: "" } });
  assert.equal(f.result.saved, true);
  assert.deepEqual(f.project.rows.get(`project/${PLUGIN}/provider.config`), saved);
});

test("a provider plugin that is not installed opens no card", async () => {
  const f = await fixture({ records: [], submit: {} });
  assert.match(String(f.result.thrown), /not installed or declares no settings/);
  assert.equal(f.transcript, "");
});

test('the chat save refuses a missing conditional token with exact guidance and accepts explicit no auth', async () => {
  const settings = [
    { name: "auth", label: "Authentication", required: true, default: "token", options: [{ value: "token", label: "Token" }, { value: "none", label: "No authentication (local collector, advanced)" }] },
    { name: "token", label: "Token", secret: true, required: true, requiredUnless: { field: "auth", equals: "none" }, hint: 'Choose "No authentication" only for a local collector.' },
  ];
  const conditional = { ...record, manifest: { contributes: { providers: [{ contract: "product_analytics", id: "posthog", contractVersion: 1, settings }] } } } as unknown as PluginDiscoveryRecord;
  const refused = await fixture({ records: [conditional], submit: { auth: "token", token: "" } });
  assert.deepEqual(refused.result, { saved: false, reason: "error", message: 'Token is required. Choose "No authentication" only for a local collector.' });
  assert.equal(refused.project.rows.size, 0);
  const local = await fixture({ records: [conditional], submit: { auth: "none", token: "" } });
  assert.deepEqual(local.result, { saved: true, pluginId: PLUGIN, configured: true,
    keyId: `plugin-state:${PLUGIN}:provider.config`, store: "project", usedByThisSite: true, usedBy: ["A"], appliesAt: "restart" });
  assert.deepEqual(local.project.rows.get(`project/${PLUGIN}/provider.config`), { settings: { auth: "none" }, secrets: {} });
});

test("provider_status reports presence only: configured, missing, store, never a value", async () => {
  const project = fakeState();
  const attachments = fakeAttachments();
  const config = withAttachedProject({ site: createVaultProviderConfigSource({ state: fakeState().state, workspaceId: "ws", scope: "site" }) },
    { project: createVaultProviderConfigSource({ state: project.state, workspaceId: "project", scope: "project" }), attachments, siteId: "site-a", siteName: "A" });
  const [registration] = buildProviderStatusRegistrations({ ports: {
    list: () => listProviderStatuses({ config, discoverPlugins: async () => [record, { id: "plain", manifest: {} } as unknown as PluginDiscoveryRecord],
      activation: async () => ({ enabled: true }) }),
    authorize: async () => {},
  } });
  const run = (input?: unknown) => registration!.handler({ executionId: "e", principal: { id: "owner" }, run: { id: "r" }, input, signal: new AbortController().signal } as unknown as ToolExecutionContext, {});
  assert.deepEqual(await run(), { providers: [{ pluginId: PLUGIN, fields: record.manifest!.contributes!.providers![0]!.settings!.map(field => ({ ...field, required: field.required === true })), settingsCard: { tool: "credential_save", input: { kind: "provider-settings", target: PLUGIN } }, enabled: true, configured: false, store: "project", usedByThisSite: false, usedBy: [], appliesAt: "now", missing: ["Project API key"] }] });
  await config.write({ pluginId: PLUGIN, config: { settings: { host: "https://ph.private.example.test" }, secrets: { apiKey: secret } } });
  await attachments.detach({ siteId: "site-a", keyId: `plugin-state:${PLUGIN}:provider.config` });
  const pending = await run({ pluginId: PLUGIN }) as { providers: { configured: boolean; usedByThisSite: boolean; keyId: string }[] };
  assert.equal(pending.providers[0]!.configured, false);
  assert.equal(pending.providers[0]!.usedByThisSite, false);
  assert.equal(pending.providers[0]!.keyId, undefined);
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: `plugin-state:${PLUGIN}:provider.config` });
  const status = await run({ pluginId: PLUGIN });
  assert.deepEqual(status, { providers: [{ pluginId: PLUGIN, fields: record.manifest!.contributes!.providers![0]!.settings!.map(field => ({ ...field, required: field.required === true })), settingsCard: { tool: "credential_save", input: { kind: "provider-settings", target: PLUGIN } }, enabled: true, configured: true, store: "project", keyId: `plugin-state:${PLUGIN}:provider.config`, usedByThisSite: true, usedBy: ["A"], appliesAt: "now", missing: [] }] });
  assert.ok(!JSON.stringify(status).includes(secret) && !JSON.stringify(status).includes("ph.private"), "no secret or setting value");
  await assert.rejects(run({ pluginId: "nope" }), /No installed provider plugin 'nope'/);
});


test("a different key card explains site isolation and retains the manifest's help and purposes", () => {
  const form = buildProviderSettingsForm({ prep: { pluginId: "analytics-example", fields: [], saved: null,
    usage: { keyId: "plugin-state:analytics-example:provider.config", store: "project", usedByThisSite: false, usedBy: ["A"] },
    card: { providerId: "example", label: "Example", title: "Connect Example", category: "ops", baseUrl: "", helpUrl: "https://help.example.test", helpLabel: "Key help", keyHint: "Find your project key", usedFor: ["Product events"] },
  }, app: tovuProviderSettingsCardIdentity.formApp });
  assert.equal(form.description, "Keys are sealed on the server the moment you submit — the assistant never sees them. Your project's saved Example key is used by A. A key entered here is used by this site only.");
  assert.deepEqual(form.details, [{ label: "Key help", value: "https://help.example.test" }, { label: "Where to find it", value: "Find your project key" }, { label: "Used for", value: "Product events" }]);
});


test("provider_status exposes manifest requirements and choices with the command that opens settings", async () => {
  const fields = [
    { name: "auth", label: "Authentication", default: "cloud", options: [{ value: "cloud", label: "Cloud" }, { value: "none", label: "Local" }] },
    { name: "username", label: "Instance ID", requiredWhen: { field: "auth", in: ["cloud"] } },
    { name: "token", label: "Token", secret: true, required: true, requiredUnless: { field: "auth", equals: "none" } },
  ];
  const config = createVaultProviderConfigSource({ state: fakeState().state, workspaceId: "ws", scope: "site" });
  const rows = await listProviderStatuses({ config, discoverPlugins: async () => [{ id: "provider", manifest: { contributes: { providers: [{ contract: "observability", id: "example", contractVersion: 1, settings: fields }] } } } as unknown as PluginDiscoveryRecord], activation: async () => ({ enabled: true }) });
  assert.deepEqual(rows[0]?.fields, fields.map(field => ({ ...field, required: "required" in field && field.required === true })));
  assert.deepEqual(rows[0]?.missing, ["Instance ID", "Token"]);
  assert.deepEqual(rows[0]?.settingsCard, { tool: "credential_save", input: { kind: "provider-settings", target: "provider" } });
});


test("the provider_status settings command opens the manifest card without an agent plugin", async () => {
  const f = await fixture({ direct: true, submit: { host: "https://eu.i.posthog.com", apiKey: secret } });
  assert.deepEqual(f.input, { kind: "provider-settings", target: PLUGIN });
  assert.equal(f.result.saved, true);
  assert.deepEqual(f.authorized, ["admin.plugins.enable"]);
  assert.match(f.transcript, /Connect provider/);
  assert.match(f.transcript, /EU Cloud/);
  assert.equal(f.transcript.includes(secret), false);
  assert.equal(JSON.stringify(f.result).includes(secret), false);
});


test('assistant reports saved settings with the plugin startup reason and correction, never restart guidance', async () => {
  const f = await fixture({ saved: { settings: { host: 'https://eu.i.posthog.com' }, secrets: { apiKey: secret } },
    submit: { host: 'https://eu.i.posthog.com', apiKey: '' },
    reapply: async () => ({ appliesAt: 'failed', reason: 'The plugin could not initialize.', action: 'Change the host and save again.' }) });
  assert.equal(f.result.saved, true);
  assert.equal(f.result.appliesAt, 'failed');
  assert.match(f.transcript, /Saved, but the provider could not start/);
  assert.match(f.transcript, /Change the host and save again/);
  assert.doesNotMatch(f.transcript, /Reload open pages or restart/);
  assert.equal(f.transcript.includes(secret), false);
});
