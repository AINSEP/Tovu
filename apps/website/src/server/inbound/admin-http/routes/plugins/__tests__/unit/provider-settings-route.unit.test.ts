import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import { ToolInputError } from '@jini-ai/core';
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { createProjectKeys } from "#src/features/project-keys/host-bindings";
import { fakeAttachments, vaultRow } from "#src/features/project-keys/__tests__/helpers";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";

import { ProviderConfigUnreadableError, ProviderStoreUnavailableError, withAttachedProject, withUnavailableProject } from "#src/server/runtime/composition/provider-config-source";
import type { ProviderConfigSource, ProviderPluginConfig } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import { registerPluginProviderSettingsRoutes, type ProviderSettingsRouteDeps } from "#src/server/runtime/composition/modules/plugins";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";

/**
 * @file The provider plugin's settings card route with DI fakes: declared fields from the manifest, public
 * values read back, secrets write-only (never in any response), blank secrets kept, authorization per
 * verb, and every refusal arm.
 */

const WS = "ws-1";

test('provider save reports each declared contract once and never sends field values to telemetry', async t => {
  const events: unknown[] = [];
  const tracker = { ...createNoopTracker({}), capture: (...args: unknown[]) => { events.push(args); } };
  const { call, config } = await serve(t, { tracker });
  const saved = await call('PUT', `${WS}/plugins/obs/provider-settings`, { values: { endpoint: 'https://collector.example.test', headers: 'private-fixture' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(config.saved.get('obs'), { settings: { endpoint: 'https://collector.example.test' }, secrets: { headers: 'private-fixture' } });
  assert.deepEqual(events, [[{ name: 'provider_configured', userId: 'owner' }, { properties: { contract: 'observability', pluginId: 'obs', action: 'save' } }]]);
});

test('project key use reports a typed unknown-key refusal as 400 and keeps opaque failures private', async t => {
  for (const failure of [new ToolInputError({ message: 'Unknown project key' }), new Error('private vault location')]) {
    let writes = 0;
    const { call } = await serve(t, { projectKeys: {
      list: async () => [], listChoices: async () => [], listGranted: async () => [], savedResult: async ({ result }) => result,
      permissionFor: async () => { throw failure; }, use: async () => { writes++; assert.fail('missing key cannot be attached'); },
    } });
    const reply = await call('PUT', `${WS}/project-keys/missing/use`, { use: true });
    assertAdminResponse({ actual: [reply.status, reply.json], expected: failure instanceof ToolInputError
      ? [400, { error: 'Unknown project key' }] : [500, { error: 'internal error', code: 'INTERNAL_ERROR' }] }, { failure: {"message":"The project key save could not be completed.","action":"Check whether your changes were saved before repeating the save. Copy details and report this problem.","step":"Save project key"} });
    assert.equal(writes, 0);
  }
});
const MANIFEST = { contributes: { providers: [
  { contract: "observability", id: "opentelemetry", contractVersion: 1, settings: [
    { name: "endpoint", label: "OTLP endpoint", required: true, hint: "https://…" }, { name: "headers", label: "OTLP headers", secret: true }] },
  { contract: "observability", id: "second", contractVersion: 1, settings: [{ name: "endpoint", label: "dup" }] },
  { contract: "observability", id: "third", contractVersion: 1 },
] } };
const US = "https://us.analytics.example.test";
const HOST_MANIFEST = { contributes: { providers: [{ contract: "product_analytics", id: "ph", contractVersion: 1, settings: [
  { name: "host", label: "Region / host", required: true, default: US, options: [{ value: US, label: "US" }, { value: "https://eu.analytics.example.test", label: "EU" }], allowCustom: true },
  { name: "apiKey", label: "API key", secret: true, required: true }] }] } };
const RECORDS = [
  { id: "obs", name: "Obs", version: "1.0.0", source: "site", status: "valid", errors: [], manifest: MANIFEST },
  { id: "ph", name: "Ph", version: "1.0.0", source: "site", status: "valid", errors: [], manifest: HOST_MANIFEST },
  { id: "plain", name: "Plain", version: "1.0.0", source: "site", status: "valid", errors: [] },
] as unknown as PluginDiscoveryRecord[];

test("provider cards read a replaced store, apply status and legacy-key port after registration", async () => {
  const original = memoryConfig(), replacement = memoryConfig();
  original.saved.set("obs", { settings: { endpoint: "https://old.example.test" }, secrets: {} });
  const deps: ProviderSettingsRouteDeps = { workspaceId: WS, discoverPlugins: async () => RECORDS,
    authorize: async () => ({ allowed: true, reason: "fixture" }), providerConfig: original };
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerPluginProviderSettingsRoutes({ errors: createRouteIncidentReporter().errors, app, deps });
  const path = `/api/admin/v1/workspaces/${WS}/plugins/obs/provider-settings`;
  const before = await dispatchJsonRequest(app, "GET", path);
  assert.equal(before.status, 200);
  // The card's revision names the saved public values, so a later save can tell they changed underneath it.
  assert.equal((before.body as { revision: string }).revision, JSON.stringify([["endpoint", "https://old.example.test"]]));
  assert.deepEqual((before.body as { fields: unknown[] }).fields, [
    { name: "endpoint", label: "OTLP endpoint", hint: "https://…", secret: false, required: true, saved: true, value: "https://old.example.test" },
    { name: "headers", label: "OTLP headers", secret: true, required: false, saved: false },
  ]);
  const reads: unknown[] = [];
  deps.providerConfig = replacement;
  deps.providerAppliesAt = input => { reads.push(["apply", input]); return "restart"; };
  deps.legacyProviderCredential = async input => { reads.push(["legacy", input]); return true; };
  assert.deepEqual(await dispatchJsonRequest(app, "GET", path), { status: 200, body: {
    pluginId: "obs", store: "project", usedByThisSite: false, usedBy: [], projectAvailable: true,
    appliesAt: "restart", legacyCredential: true, revision: "[]", fields: [
      { name: "endpoint", label: "OTLP endpoint", hint: "https://…", secret: false, required: true, saved: false },
      { name: "headers", label: "OTLP headers", secret: true, required: false, saved: false },
    ],
  } });
  assert.deepEqual(reads, [["apply", { pluginId: "obs" }], ["legacy", { pluginId: "obs" }]]);
});

test("provider saves use tracker and project-key ports attached after registration", async () => {
  const config = memoryConfig();
  const deps: ProviderSettingsRouteDeps = { workspaceId: WS, discoverPlugins: async () => RECORDS,
    authorize: async () => ({ allowed: true, reason: "fixture" }), providerConfig: config };
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerPluginProviderSettingsRoutes({ errors: createRouteIncidentReporter().errors, app, deps });
  const events: unknown[] = [], attachments: unknown[] = [];
  deps.tracker = { ...createNoopTracker({}), capture: (...args: unknown[]) => { events.push(args); } };
  deps.projectKeys = {
    list: async () => [], listChoices: async () => [], listGranted: async () => [],
    permissionFor: async () => assert.fail("a settings save must not look up a key permission"),
    use: async () => assert.fail("a settings save must not grant a key"),
    savedResult: async ({ result }) => { attachments.push(result); return { ...(result as object), appliesAt: "now", message: "Applied the attached key." }; },
  };
  const response = await dispatchJsonRequest(app, "PUT", `/api/admin/v1/workspaces/${WS}/plugins/obs/provider-settings`, {
    values: { endpoint: "https://new.example.test", headers: "private-fixture" },
  });
  assert.equal(response.status, 200);
  assert.equal((response.body as { appliesAt: string }).appliesAt, "now");
  assert.equal((response.body as { message: string }).message, "Applied the attached key.");
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://new.example.test" }, secrets: { headers: "private-fixture" } });
  assert.deepEqual(attachments, [{ saved: true, configured: true, store: "project", usedByThisSite: true, usedBy: [], appliesAt: "restart" }]);
  assert.deepEqual(events, [[{ name: "provider_configured", userId: "owner" }, {
    properties: { contract: "observability", pluginId: "obs", action: "save" },
  }]]);
  assert.doesNotMatch(JSON.stringify(response.body), /private-fixture/);
});

function memoryConfig(): ProviderConfigSource & { saved: Map<string, ProviderPluginConfig> } {
  const saved = new Map<string, ProviderPluginConfig>();
  return {
    scope: "project", saved,
    usage: async ({ pluginId }) => ({ store: "project", usedByThisSite: saved.has(pluginId), usedBy: [] }),
    read: async ({ pluginId }) => saved.get(pluginId) ?? null,
    readSettings: async ({ pluginId }) => { const found = saved.get(pluginId); return found ? { settings: found.settings, secretNames: Object.keys(found.secrets) } : null; },
    write: async ({ pluginId, config }) => { saved.set(pluginId, config); },
  };
}

async function serve(t: TestContext, deps: Partial<ProviderSettingsRouteDeps> = {}) {
  const routeErrors = createRouteIncidentReporter().errors;
  const permissions: string[] = [];
  const config = memoryConfig();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; next(); });
  registerPluginProviderSettingsRoutes({ errors: routeErrors, app, deps: { workspaceId: WS, ownerPrincipalId: Promise.resolve("owner"), discoverPlugins: async () => RECORDS, providerConfig: config,
    authorize: async ({ permission }: { permission: string }) => { permissions.push(permission); return { allowed: true, reason: "ok" }; }, ...deps } as ProviderSettingsRouteDeps });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/v1/workspaces`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}/${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  return { call, config, permissions };
}

test("GET lists the declared fields (first declaration of a name wins); nothing saved yet", async (t) => {
  const { call, permissions } = await serve(t);
  const { status, json } = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(status, 200);
  assert.deepEqual(json, { pluginId: "obs", store: "project", usedByThisSite: false, usedBy: [], projectAvailable: true, appliesAt: "now", revision: "[]", fields: [
    { name: "endpoint", label: "OTLP endpoint", hint: "https://…", secret: false, required: true, saved: false },
    { name: "headers", label: "OTLP headers", secret: true, required: false, saved: false },
  ] });
  assert.deepEqual(permissions, ["admin.plugins.read"]);
});

test("PUT saves public values and secrets; responses never carry a secret; a blank secret keeps the saved one", async (t) => {
  const { call, config, permissions } = await serve(t);
  const first = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: " https://otlp.example.test/otlp ", headers: "Authorization=Basic c2VjcmV0" } });
  assert.equal(first.status, 200);
  assert.ok(!first.text.includes("c2VjcmV0"), "the secret never comes back");
  assert.deepEqual((first.json.fields as { saved: boolean; value?: string }[]).map(({ saved, value }) => [saved, value]), [[true, "https://otlp.example.test/otlp"], [true, undefined]]);
  await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: " https://otlp.example.test/otlp", headers: "  " } });
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://otlp.example.test/otlp" }, secrets: { headers: "Authorization=Basic c2VjcmV0" } });
  const read = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.ok(!read.text.includes("c2VjcmV0"));
  assert.deepEqual(permissions, ["admin.plugins.enable", "admin.plugins.enable", "admin.plugins.read"]);
});

test("a provider settings save attaches to this site and reopening shows the saved fields", async t => {
  const vault = new InMemoryVaultRepo({}), attachments = fakeAttachments(), project = memoryConfig();
  const keyId = "plugin-state:obs:provider.config";
  await vault.put({ record: { ...vaultRow({ id: keyId, kind: "api-connection" }), isDefault: false }, expectedRevision: null });
  project.usage = async ({ pluginId }) => ({ ...(project.saved.has(pluginId) ? { keyId } : {}), store: "project", usedByThisSite: false, usedBy: [] });
  const site: ProviderConfigSource = { scope: "site", read: async () => null, readSettings: async () => null,
    usage: async () => ({ store: "site", usedByThisSite: false, usedBy: [] }), write: async () => assert.fail("must save to the project") };
  const config = withAttachedProject({ site }, { project, attachments, siteId: WS, siteName: "A" });
  const projectKeys = createProjectKeys({ vault, attachments, siteId: WS, siteName: "A", providerUsage: config.usage,
    transaction: async ({ run }) => run(), reapply: async () => "restart" });
  const { call } = await serve(t, { providerConfig: config, projectKeys });
  const saved = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://collector.example.test", headers: "private-fixture" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.usedByThisSite, true);
  assert.equal(await attachments.isAttached({ siteId: WS, keyId }), true);
  assert.equal(await attachments.isAttached({ siteId: "other-site", keyId }), false);
  const reload = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(reload.status, 200);
  assert.deepEqual((reload.json.fields as { saved: boolean; value?: string }[]).map(({ saved, value }) => [saved, value]), [[true, "https://collector.example.test"], [true, undefined]]);
  assert.equal(reload.text.includes("private-fixture"), false);
});

test("a changed public field never keeps a saved secret: it must be entered again, so a saved key can't be redirected to another server", async (t) => {
  const { call, config } = await serve(t);
  const secret = ["Authorization=Basic", Buffer.from("owner-key").toString("base64")].join(" ");
  await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test", headers: secret } });
  for (const values of [{ endpoint: "https://attacker.example.test", headers: "" }, { endpoint: "https://attacker.example.test" }, { endpoint: "" }]) {
    const { status, json, text } = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values });
    assert.equal(status, 400, JSON.stringify(values));
    assert.equal(json.code, "PROVIDER_SETTINGS_SECRET_REENTRY");
    assert.equal(json.error, "Changing OTLP endpoint needs OTLP headers entered again.");
    assert.ok(!text.includes("owner-key") && !text.includes(Buffer.from("owner-key").toString("base64")));
  }
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://otlp.example.test" }, secrets: { headers: secret } }, "nothing was saved");
  // Re-entering the secret with the new endpoint saves both.
  const other = "Authorization=Bearer x";
  assert.equal((await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://new.example.test", headers: other } })).status, 200);
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://new.example.test" }, secrets: { headers: other } });
});

test("a public field's declared default and options reach the card; filling a blank with its default is no change", async (t) => {
  const { call, config } = await serve(t);
  const read = await call("GET", `${WS}/plugins/ph/provider-settings`);
  assert.deepEqual(read.json.fields, [
    { name: "host", label: "Region / host", default: US, options: [{ value: US, label: "US" }, { value: "https://eu.analytics.example.test", label: "EU" }], allowCustom: true, secret: false, required: true, saved: false },
    { name: "apiKey", label: "API key", secret: true, required: true, saved: false },
  ]);
  // Saved before the card prefilled the default: a blank host means the plugin's default.
  const key = ["phc", String(Date.now())].join("_");
  config.saved.set("ph", { settings: { host: "" }, secrets: { apiKey: key } });
  assert.equal((await call("PUT", `${WS}/plugins/ph/provider-settings`, { values: { host: US, apiKey: "" } })).status, 200);
  assert.deepEqual(config.saved.get("ph"), { settings: { host: US }, secrets: { apiKey: key } });
  const moved = await call("PUT", `${WS}/plugins/ph/provider-settings`, { values: { host: "https://eu.analytics.example.test", apiKey: "" } });
  assert.equal(moved.json.code, "PROVIDER_SETTINGS_SECRET_REENTRY");
});

test("PUT refuses undeclared names, non-text values and a malformed body", async (t) => {
  const { call, config } = await serve(t);
  for (const body of [{ values: { token: "x" } }, { values: { endpoint: 3 } }, { values: ["x"] }, { nope: true }]) {
    const { status, json } = await call("PUT", `${WS}/plugins/obs/provider-settings`, body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(json.code, "PROVIDER_SETTINGS_INVALID");
  }
  assert.equal(config.saved.size, 0);
});

test("refusals: other workspace 404, plugin without declared settings 404, no settings store 503, denied 403, store failure 500", async (t) => {
  const { call } = await serve(t);
  assert.equal((await call("GET", `other/plugins/obs/provider-settings`)).status, 404);
  assert.equal((await call("GET", `${WS}/plugins/plain/provider-settings`)).json.code, "PLUGIN_NOT_FOUND");
  assert.equal((await call("GET", `${WS}/plugins/missing/provider-settings`)).status, 404);
  const unavailable = await serve(t, { providerConfig: undefined });
  assert.equal((await unavailable.call("PUT", `${WS}/plugins/obs/provider-settings`, { values: {} })).status, 503);
  const denied = await serve(t, { authorize: (async () => ({ allowed: false, reason: "no" })) as never });
  assert.equal((await denied.call("GET", `${WS}/plugins/obs/provider-settings`)).status, 403);
  const failing = await serve(t, { discoverPlugins: async () => { throw new Error("disk"); } });
  assert.equal((await failing.call("GET", `${WS}/plugins/obs/provider-settings`)).status, 500);
  assert.equal((await failing.call("PUT", `${WS}/plugins/obs/provider-settings`, { values: {} })).status, 500);
});

test("a shared-only store that could not open this run: a save is refused 503 with the cause, never a bare internal error", async (t) => {
  // Owner outages no longer block independent local saves; this refusal is specific to a shared-only write.
  const unavailable = { ...memoryConfig(), write: async () => { throw new ProviderStoreUnavailableError({ reason: "EACCES: permission denied" }); } };
  const { call } = await serve(t, { providerConfig: unavailable });
  const response = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test" } });
  assert.equal(response.status, 503);
  assert.deepEqual(response.json, { code: "PROVIDER_SETTINGS_UNAVAILABLE", error: "Project settings can't be saved right now: EACCES: permission denied" });
});

test("an unavailable owner store does not block a local provider settings save", async t => {
  const site = { ...memoryConfig(), scope: "site" as const };
  site.usage = async ({ pluginId }) => ({ store: "site", usedByThisSite: site.saved.has(pluginId), usedBy: [] });
  const { call } = await serve(t, { providerConfig: withUnavailableProject({ site, reason: "EACCES: permission denied" }) });
  const response = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test", headers: "private-local-fixture" } });
  assert.equal(response.status, 200);
  assert.equal(response.json.store, "site");
  assert.equal(response.json.usedByThisSite, true);
  assert.deepEqual(site.saved.get("obs"), { settings: { endpoint: "https://otlp.example.test" }, secrets: { headers: "private-local-fixture" } });
  assert.equal(response.text.includes("private-local-fixture"), false);
});

test("a key saved the retired way (API credential `plugin:<id>`) shows a re-entry notice until new settings are saved (Codex fix-lane MED)", async (t) => {
  const asked: string[] = [];
  const { call } = await serve(t, { legacyProviderCredential: async ({ pluginId }) => { asked.push(pluginId); return pluginId === "obs"; } });
  const before = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(before.json.legacyCredential, true);
  assert.deepEqual(asked, ["obs"]);
  await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test" } });
  const after = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal("legacyCredential" in after.json, false, "once settings are saved the notice is gone");
  assert.deepEqual(asked, ["obs"], "the retired row is only checked while nothing is saved");
  const withoutLegacyKey = await call("GET", `${WS}/plugins/ph/provider-settings`);
  assert.equal(withoutLegacyKey.status, 200);
  assert.equal(withoutLegacyKey.json.pluginId, "ph");
  assert.equal("legacyCredential" in withoutLegacyKey.json, false, "another plugin must not inherit obs's retired-key notice");
  assert.deepEqual(asked, ["obs", "ph"]);
});

test("the retired-key check failing never breaks the card", async (t) => {
  const { call } = await serve(t, { legacyProviderCredential: async () => { throw new Error("db down"); } });
  const { status, json } = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(status, 200);
  assert.equal("legacyCredential" in json, false);
});

test("the route carries requiredUnless to the card and enforces token or explicit local auth on save", async (t) => {
  const fields = [
    { name: "auth", label: "Authentication", required: true, default: "token", options: [{ value: "token", label: "Token" }, { value: "none", label: "No authentication (local collector, advanced)" }] },
    { name: "token", label: "Token", secret: true, required: true, requiredUnless: { field: "auth", equals: "none" }, hint: 'Choose "No authentication" only for a local collector.' },
  ];
  const { call, config } = await serve(t, { discoverPlugins: async () => [{ ...RECORDS[0]!, manifest: { ...MANIFEST, contributes: { providers: [{ contract: "observability", id: "opentelemetry", contractVersion: 1, settings: fields }] } } } as unknown as PluginDiscoveryRecord] });
  const read = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(read.status, 200);
  assert.deepEqual((read.json.fields as Record<string, unknown>[])[1]!.requiredUnless, { field: "auth", equals: "none" });
  const refused = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: {} });
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.json, { code: "PROVIDER_SETTINGS_REQUIRED", error: 'Token is required. Choose "No authentication" only for a local collector.' });
  assert.equal(config.saved.size, 0);
  assert.equal((await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { auth: "none", token: "" } })).status, 200);
  assert.deepEqual(config.saved.get("obs"), { settings: { auth: "none" }, secrets: {} });
});

test("the route returns requiredWhen and enforces the declared default before saving", async (t) => {
  const fields = [
    { name: "auth", label: "Authentication", required: true, default: "grafana-cloud", options: [{ value: "grafana-cloud", label: "Grafana Cloud" }, { value: "token", label: "Token only" }] },
    { name: "username", label: "Instance ID", requiredWhen: { field: "auth", in: ["grafana-cloud"] } },
    { name: "token", label: "Token", secret: true, required: true },
  ];
  const { call, config } = await serve(t, { discoverPlugins: async () => [{ ...RECORDS[0]!, manifest: { contributes: { providers: [{ contract: "observability", id: "opentelemetry", contractVersion: 1, settings: fields }] } } } as unknown as PluginDiscoveryRecord] });
  const read = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(read.status, 200);
  assert.deepEqual((read.json.fields as Record<string, unknown>[])[1]!.requiredWhen, { field: "auth", in: ["grafana-cloud"] });
  const refused = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { token: "fixture-token" } });
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.json, { code: "PROVIDER_SETTINGS_REQUIRED", error: "Instance ID is required." });
  assert.equal(config.saved.size, 0);
  const saved = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { username: "123456", token: "fixture-token" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.text.includes("fixture-token"), false);
  const kept = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { token: "" } });
  assert.equal(kept.status, 200);
  assert.equal(config.saved.get("obs")?.secrets.token, "fixture-token");
});

test("saved settings this machine can't open (lost or re-minted store key): the card reads as not configured with a notice, and a save overwrites them", async (t) => {
  const { call, config } = await serve(t);
  let unreadable = true;
  const readSettings = config.readSettings;
  const read = config.read;
  config.readSettings = async (input) => (unreadable ? { settings: {}, secretNames: [], unreadable: true } : readSettings(input));
  config.read = async (input) => { if (unreadable) throw new ProviderConfigUnreadableError({ pluginId: input.pluginId, cause: new Error("auth tag") }); return read(input); };
  const before = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(before.status, 200);
  assert.equal(before.json.unreadable, true);
  assert.deepEqual((before.json.fields as { saved: boolean }[]).map((field) => field.saved), [false, false]);
  const saved = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test", headers: "a=b" } });
  assert.equal(saved.status, 200);
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://otlp.example.test" }, secrets: { headers: "a=b" } });
  unreadable = false;
  const after = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(after.status, 200);
  assert.equal("unreadable" in after.json, false);
  const resaved = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://otlp.example.test", headers: " " } });
  assert.equal(resaved.status, 200);
  assert.deepEqual(config.saved.get("obs"), { settings: { endpoint: "https://otlp.example.test" }, secrets: { headers: "a=b" } }, "after recovery, a blank secret must keep the readable saved secret");
  // Any other read failure is still an error, never a silent overwrite.
  config.read = async () => { throw new Error("db down"); };
  assert.equal((await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://x.example.test" } })).status, 500);
});


test("admin attaches and revokes an encoded provider key with its save permission and returns live apply status", async t => {
  const calls: { keyId: string; use: boolean }[] = [];
  const keyId = "plugin-state:observability-example:provider.config";
  const { call, permissions } = await serve(t, { projectKeys: {
    list: async () => [], listChoices: async () => [], listGranted: async () => [], savedResult: async ({ result }) => result,
    permissionFor: async ({ keyId: found }) => { assert.equal(found, keyId); return "admin.plugins.enable"; },
    use: async input => { calls.push(input); return { ...input, usedByThisSite: input.use, usedBy: input.use ? ["A"] : [], appliesAt: "now" }; },
  } });
  const result = await call("PUT", `${WS}/project-keys/${encodeURIComponent(keyId)}/use`, { use: true });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [{ keyId, use: true }]);
  assert.deepEqual(permissions, ["custom-credentials.read", "admin.plugins.enable"]);
  const malformed = await call("PUT", `${WS}/project-keys/${encodeURIComponent(keyId)}/use`, { use: "true" });
  assert.equal(malformed.status, 400);
  assert.equal(calls.length, 1);
  const revoked = await call("PUT", `${WS}/project-keys/${encodeURIComponent(keyId)}/use`, { use: false });
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.json, { keyId, use: false, usedByThisSite: false, usedBy: [], appliesAt: "now" });
  assert.deepEqual(calls, [{ keyId, use: true }, { keyId, use: false }]);
  assert.deepEqual(permissions, ["custom-credentials.read", "admin.plugins.enable", "custom-credentials.read", "admin.plugins.enable"]);
});

test("admin save calls live reapply and preserves restart fallback in the response", async t => {
  const applied: string[] = [];
  const { call } = await serve(t, { reapplyProvider: async ({ pluginId }) => { applied.push(pluginId); return "restart"; } });
  const result = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://collector.example.test" } });
  assert.equal(result.status, 200);
  assert.equal(result.json.appliesAt, "restart");
  assert.deepEqual(applied, ["obs"]);
});

test("revoking a provider key removes this site's fields and grant while preserving another site's access", async t => {
  const vault = new InMemoryVaultRepo({}), attachments = fakeAttachments(), project = memoryConfig();
  const keyId = "plugin-state:obs:provider.config";
  const saved = { settings: { endpoint: "https://collector.example.test" }, secrets: { headers: "private-shared-fixture" } };
  const row = { ...vaultRow({ id: keyId, kind: "api-connection" }), isDefault: false };
  await vault.put({ record: row, expectedRevision: null });
  project.saved.set("obs", saved);
  project.usage = async (input) => {
    assert.deepEqual(input, { pluginId: "obs" });
    return { keyId, store: "project", usedByThisSite: false, usedBy: [] };
  };
  await attachments.attach({ siteId: WS, siteName: "A", keyId });
  await attachments.attach({ siteId: "other-site", siteName: "B", keyId });
  const site = { ...memoryConfig(), scope: "site" as const };
  site.usage = async () => ({ store: "site", usedByThisSite: false, usedBy: [] });
  const config = withAttachedProject({ site }, { project, attachments, siteId: WS, siteName: "A" });
  const otherSite = withAttachedProject({ site }, { project, attachments, siteId: "other-site", siteName: "B" });
  const applied: string[] = [];
  const projectKeys = createProjectKeys({ vault, attachments, siteId: WS, siteName: "A", providerUsage: config.usage,
    transaction: async ({ run }) => run(), reapply: async ({ pluginId }) => { applied.push(pluginId); return "restart"; } });
  const { call, permissions } = await serve(t, { providerConfig: config, projectKeys });
  const before = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(before.status, 200);
  assert.equal(before.json.usedByThisSite, true);
  assert.deepEqual((before.json.fields as { saved: boolean; value?: string }[]).map(({ saved, value }) => [saved, value]), [[true, "https://collector.example.test"], [true, undefined]]);

  const revoked = await call("PUT", `${WS}/project-keys/${encodeURIComponent(keyId)}/use`, { use: false });
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.json, { keyId, usedByThisSite: false, usedBy: ["B"], appliesAt: "restart", message: "Access is revoked within 30 seconds." });
  assert.equal(await attachments.isAttached({ siteId: WS, keyId }), false);
  assert.equal(await attachments.isAttached({ siteId: "other-site", keyId }), true);
  assert.equal(await config.read({ pluginId: "obs" }), null);
  assert.deepEqual(await otherSite.read({ pluginId: "obs" }), saved);
  assert.deepEqual(await project.read({ pluginId: "obs" }), saved);
  assert.deepEqual(await vault.find({ workspaceId: "project", id: keyId }), row);
  assert.deepEqual(applied, ["obs"]);

  const after = await call("GET", `${WS}/plugins/obs/provider-settings`);
  assert.equal(after.status, 200);
  assert.equal(after.json.usedByThisSite, false);
  assert.deepEqual(after.json.fields, [
    { name: "endpoint", label: "OTLP endpoint", hint: "https://…", secret: false, required: true, saved: false },
    { name: "headers", label: "OTLP headers", secret: true, required: false, saved: false },
  ]);
  assert.equal(after.text.includes("private-shared-fixture"), false);
  assert.deepEqual(permissions, ["admin.plugins.read", "custom-credentials.read", "admin.plugins.enable", "admin.plugins.read"]);
});

test("project key use denies base readers before looking up any existing or missing key", async t => {
  const { call } = await serve(t, {
    authorize: async () => ({ allowed: false, reason: "no_grant" }),
    projectKeys: {
      list: async () => [], listChoices: async () => [], listGranted: async () => [], savedResult: async ({ result }) => result,
      permissionFor: async () => assert.fail("must authorize before revealing existence"),
      use: async () => assert.fail("must not mutate"),
    },
  });
  for (const keyId of ["existing-key", "missing-key"]) {
    const response = await call("PUT", `${WS}/project-keys/${keyId}/use`, { use: true });
    assert.equal(response.status, 403);
    assert.equal(response.json.code, "FORBIDDEN");
  }
});


test('admin save preserves committed settings but returns the safe plugin startup failure', async t => {
  const { call, config } = await serve(t, { reapplyProvider: async () => ({ appliesAt: 'failed', reason: 'The exporter did not start.', action: 'Correct the endpoint and save again.' }) });
  const result = await call('PUT', `${WS}/plugins/obs/provider-settings`, { values: { endpoint: 'https://collector.example.test', headers: 'Authorization=fixture-only' } });
  assert.equal(result.status, 200);
  assert.equal(result.json.appliesAt, 'failed');
  assert.equal(result.json.message, 'Saved, but the provider could not start. The exporter did not start. Correct the endpoint and save again.');
  assert.ok(config.saved.has('obs'));
  assert.doesNotMatch(result.text, /fixture-only|restart|reload/i);
});


test('admin rejects non-auth headers before persistence and permits only declared auth alternatives', async t => {
  const record = { ...RECORDS[0]!, manifest: { contributes: { providers: [{ contract: 'observability', id: 'custom', contractVersion: 1, settings: [
    { name: 'auth', label: 'Authentication', required: true },
    { name: 'token', label: 'Token', secret: true, required: true, requiredUnless: { field: 'auth', equals: 'none', orPresent: 'headers', headerNames: ['Authorization', 'x-api-key'] } },
    { name: 'headers', label: 'Headers', secret: true },
  ] }] } } } as unknown as PluginDiscoveryRecord;
  for (const auth of ['bearer', 'grafana-cloud']) {
    const { call, config } = await serve(t, { discoverPlugins: async () => [record] });
    const refused = await call('PUT', `${WS}/plugins/obs/provider-settings`, { values: { auth, headers: 'X-Scope-OrgID=1' } });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.code, 'PROVIDER_SETTINGS_REQUIRED');
    assert.equal(config.saved.size, 0);
    const accepted = await call('PUT', `${WS}/plugins/obs/provider-settings`, { values: { auth, headers: 'x-api-key=fixture-only' } });
    assert.equal(accepted.status, 200);
    assert.equal(config.saved.size, 1);
    assert.equal(accepted.text.includes('fixture-only'), false);
  }
});

test("a save with project keys installed answers with what the key port attached: its appliesAt and notice", async t => {
  const seen: unknown[] = [];
  const projectKeys = {
    list: async () => [], listChoices: async () => [], listGranted: async () => [], permissionFor: async () => assert.fail("a settings save asks no key permission"),
    use: async () => assert.fail("a settings save grants no key"),
    savedResult: async ({ result }: { result: unknown }) => { seen.push(result); return { ...(result as object), appliesAt: "now", message: "Saved to the shared key and applied." }; },
  };
  const { call } = await serve(t, { projectKeys });
  const saved = await call("PUT", `${WS}/plugins/obs/provider-settings`, { values: { endpoint: "https://collector.example.test", headers: "private-fixture" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.appliesAt, "now");
  assert.equal(saved.json.message, "Saved to the shared key and applied.");
  // The port receives the save rule's own outcome: with no live reapply hook, a restart.
  assert.equal(seen.length, 1);
  assert.equal((seen[0] as { appliesAt?: unknown }).appliesAt, "restart");
});
