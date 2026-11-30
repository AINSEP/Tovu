import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sql } from "kysely";
import { InMemorySettingsRepo } from "@jini-ai/core/settings";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { SqlSecretsVaultRepo, type SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { createPluginContributionRegistry } from "@jini-ai/plugins/host";
import { EnvOrFileKeyring } from "#src/features/webhooks/keyring.env";
import { createAgentPluginStateStore } from "#src/features/api-connections/plugin-state";
import { createApiConnectionVault } from "#src/features/api-connections/vault-store-binding";
import { contentKernel } from "#src/platform/db/content-kernel";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { bootProviderPlugins } from "../../provider-plugins.js";
import type { ProjectStore } from "../../project-store.js";
import { createVaultProviderConfigSource } from "../../provider-config-source.js";
import { TELEMETRY_CONSENT } from "../../telemetry-consent.js";
import { composeSiteProviderBoot } from "../provider-boot.js";

type Required = Parameters<typeof composeSiteProviderBoot>[0];
type BootInput = Parameters<typeof bootProviderPlugins>[0];
const STAMP = "2026-11-30T00:00:00.000Z";
const PLUGIN = "fixture-provider";

/** Real memory SQL/crypto/settings, with only the plugin runtime and boot boundary injected. */
async function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-boot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: "site-provider-boot" }));
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => closeSqliteConnection({ source: db }));
  const kernel = contentKernel({ store: db });
  await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws-provider-boot', 'Provider boot', 'provider-boot', ${STAMP})`);
  const keyring = new EnvOrFileKeyring({ sources: [{ kind: "env" }] }, { env: () => ({ TOVU_SITE_KEY: "a".repeat(64) }) });
  const sealer = new AesGcmSecretSealer({ keyring });
  const settingsRepo = new InMemorySettingsRepo();
  const calls: string[] = [];
  const inputs: BootInput[] = [];
  const clock = { nowMs: () => Date.parse(STAMP), nowIso: () => STAMP };
  const pluginRuntime = {
    providerContributions: createPluginContributionRegistry({}), listProviderPlugins: async () => [],
    discoverPlugins: async () => [{ id: PLUGIN, manifest: { contributes: { providers: [{
      settingsMigrations: [{ when: { field: "region", in: ["legacy"] }, set: { region: "eu" } }],
    }] } } }],
  } as unknown as Required["pluginRuntime"];
  const required: Required = {
    kernel, workspaceId: "ws-provider-boot", clock, siteAssistantSecretKeyring: keyring,
    siteAssistantSecretSealer: sealer, settingsRepo, pluginRuntime, runtimeMode: "local",
    siteDirForKeyring: dir, resolvedSiteBinding: { dir, name: "Provider site" },
    agentPluginLifecycle: { loadPluginContributions: async () => ({ items: [], refusals: [] }) }, onStoreClose: () => undefined,
    overrides: { openProjectStore: async () => { calls.push("project"); return undefined; },
      bootProviderPlugins: async input => {
        calls.push("providers"); inputs.push(input);
        const ports = await bootProviderPlugins(input, { env: {} });
        t.after(() => ports.dispose({}));
        return ports;
      } },
  };
  return { required, calls, inputs, settingsRepo };
}

/** The same persisted settings path the composition constructs; no replacement config reader. */
function siteConfig({ required }: { required: Required }, _optional = {}) {
  const { kernel, workspaceId, clock, siteAssistantSecretKeyring: keyring, siteAssistantSecretSealer: sealer } = required;
  const repo = new SqlSecretsVaultRepo({ kernel: kernel as unknown as KyselyKernel<SecretsVaultDatabase> });
  return createVaultProviderConfigSource({ workspaceId, scope: "site", state: createAgentPluginStateStore({
    workspaceId, vault: createApiConnectionVault({ repo, workspaceId, clock, keyring, sealer }),
  }) });
}

test("site provider boot waits for normalization before opening project settings or booting consumers", async t => {
  const f = await fixture({ t });
  const gate = Promise.withResolvers<void>();
  const writeBefore = f.settingsRepo.saveWorkspaceValue;
  const pending = composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async (input, options) => {
    f.calls.push("normalize");
    assert.deepEqual(input, { kernel: f.required.kernel, workspaceId: f.required.workspaceId,
      siteDir: f.required.siteDirForKeyring, clock: f.required.clock });
    assert.deepEqual(options, { keyring: f.required.siteAssistantSecretKeyring,
      sealer: f.required.siteAssistantSecretSealer, loadContributions: f.required.agentPluginLifecycle.loadPluginContributions });
    await gate.promise;
  } });
  assert.deepEqual(f.calls, ["normalize"]);
  assert.equal(f.settingsRepo.saveWorkspaceValue, writeBefore, "consent consumers must not start during normalization");
  await siteConfig(f).write({ pluginId: PLUGIN, config: { settings: { region: "legacy" }, secrets: { apiKey: "fixture-secret" } } });
  gate.resolve();
  const result = await pending;
  assert.deepEqual(f.calls, ["normalize", "project", "providers"]);
  assert.equal(f.inputs.length, 1);
  assert.equal(f.inputs[0]!.runtime, f.required.pluginRuntime);
  assert.equal(f.inputs[0]!.config, result.providerConfigSource);
  assert.deepEqual(await f.inputs[0]!.config.read({ pluginId: PLUGIN }), {
    settings: { region: "eu" }, secrets: { apiKey: "fixture-secret" },
  });
  assert.deepEqual(await siteConfig(f).read({ pluginId: PLUGIN }), {
    settings: { region: "legacy" }, secrets: { apiKey: "fixture-secret" },
  }, "manifest migrations must not rewrite the saved snapshot");
});

test("site provider boot rejects normalization failures unchanged and starts no later work", async t => {
  const f = await fixture({ t });
  const error = new Error("fixture vault transaction could not commit");
  const writeBefore = f.settingsRepo.saveWorkspaceValue;
  await assert.rejects(composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async () => { throw error; } }),
    caught => caught === error);
  assert.deepEqual(f.calls, []);
  assert.equal(f.settingsRepo.saveWorkspaceValue, writeBefore);
});

test("site provider boot preserves process roles, site identity and returned provider ports", async t => {
  for (const [storeRole, processRole] of [[undefined, "server"], ["owner", "server"], ["client", "daemon"]] as const) {
    const f = await fixture({ t });
    f.required.overrides.storeRole = storeRole;
    f.required.runtimeMode = "production";
    let ports: Awaited<ReturnType<typeof bootProviderPlugins>> | undefined;
    const boot = f.required.overrides.bootProviderPlugins!;
    f.required.overrides.bootProviderPlugins = async input => { ports = await boot(input); return ports; };
    const result = await composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async () => undefined });
    const input = f.inputs[0]!;
    assert.equal(input.processRole, processRole);
    assert.equal(input.serviceName, "tovu");
    assert.deepEqual(input.site, { siteId: "site-provider-boot", siteSlug: "Provider site",
      environment: "production", projectId: "site-provider-boot" });
    assert.equal(result.projectSiteId, "site-provider-boot");
    assert.equal(result.projectStore, undefined);
    assert.equal(result.projectVault, undefined);
    assert.equal(result.providerPlugins, ports);
  }
});

async function consentSettings({ required }: { required: Required }, _optional = {}) {
  await required.settingsRepo.saveDefinition({ settingId: "telemetry-boot", version: 1, workspaceId: null,
    ...TELEMETRY_CONSENT, ownerKind: "core", ownerId: null, schema: { type: "boolean" }, defaultValue: false,
    scopes: 2, secret: false, status: "active", aliasOfNamespace: null, aliasOfKey: null,
    coercionTag: null, createdAt: STAMP, updatedAt: STAMP });
  return ({ value }: { value: boolean }) => required.settingsRepo.saveWorkspaceValue({
    settingId: "telemetry-boot", scope: "workspace", workspaceId: required.workspaceId, principalId: null,
    valueJson: value, state: "set", defVersion: 1, seq: 1, updatedBy: "owner", updatedAt: STAMP, originPluginId: null,
  });
}

test("site provider boot binds live workspace consent and revision rather than a boot snapshot", async t => {
  const f = await fixture({ t });
  const save = await consentSettings(f);
  await composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async () => undefined });
  const input = f.inputs[0]!;
  const scope = { userId: "site:site-provider-boot" };
  const revision = input.consentRevision(scope);
  assert.equal(await input.consent(scope), false);
  await save({ value: true });
  assert.equal(await input.consent(scope), true);
  assert.notEqual(input.consentRevision(scope), revision);
  await save({ value: false });
  assert.equal(await input.consent(scope), false);
});

test("site provider boot propagates a provider boot failure without registering its lifecycle", async t => {
  const f = await fixture({ t });
  const registrations: unknown[] = [];
  const error = new Error("fixture provider boot interrupted");
  f.required.onStoreClose = input => { registrations.push(input); };
  f.required.overrides.bootProviderPlugins = async () => { f.calls.push("providers"); throw error; };
  await assert.rejects(composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async () => undefined }),
    caught => caught === error);
  assert.deepEqual(f.calls, ["project", "providers"]);
  assert.deepEqual(registrations, [], "the root still owns provider lifecycle registration after a successful boot");
});

test("site provider boot leaves an opened project registered for root cleanup when provider boot fails", async t => {
  const f = await fixture({ t });
  const registrations: Array<() => void> = [];
  const error = new Error("fixture provider boot interrupted after project opening");
  const repo = new SqlSecretsVaultRepo({ kernel: f.required.kernel as unknown as KyselyKernel<SecretsVaultDatabase> });
  // This boundary fake records only ownership; settings and credential readers remain real.
  const project = {
    projectId: "project-boot-fixture", config: siteConfig(f),
    vault: { workspaceId: "project", repo, keyring: f.required.siteAssistantSecretKeyring, sealer: f.required.siteAssistantSecretSealer },
    attachments: { renameSite: async () => { f.calls.push("rename"); } },
    close: () => { f.calls.push("close project"); },
  } as unknown as ProjectStore;
  f.required.onStoreClose = ({ registration }) => { registrations.push(registration); };
  f.required.overrides.openProjectStore = async () => { f.calls.push("project"); return project; };
  f.required.overrides.bootProviderPlugins = async input => {
    assert.equal(input.config.scope, "project");
    assert.equal(input.site.projectId, project.projectId);
    assert.equal(registrations.length, 1, "project cleanup must already be registered when boot starts");
    f.calls.push("providers"); throw error;
  };
  await assert.rejects(composeSiteProviderBoot(f.required, { normalizeSiteVaultAtBoot: async () => undefined }),
    caught => caught === error);
  assert.deepEqual(f.calls, ["project", "rename", "providers"]);
  assert.equal(registrations.length, 1);
  registrations[0]!();
  assert.deepEqual(f.calls, ["project", "rename", "providers", "close project"]);
});
