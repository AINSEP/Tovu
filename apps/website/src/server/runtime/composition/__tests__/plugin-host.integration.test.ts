import { notifyExternalMcpRosterChanged } from "#src/assistant/external-mcp-roster-change";
import { saveExternalMcpServer } from "#src/features/external-mcp/external-mcp-store";
import { ExternalMcpValidationError, ExternalMcpSecretStoreUnconfiguredError, readExternalMcpToolGrants } from "@jini-ai/mcp/federation/hosted";
import { composeAgentPluginMcp, composePluginProviderFaces } from "../agent-plugin-service-ports.js";
import { InMemoryExternalMcpServerRepo } from "#src/features/external-mcp/external-mcp-store.memory";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { withExtensionApprovalPolicy } from "../../../../assistant/assistant-tool-approval-policy.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { readPluginIdentity } from '@jini-ai/core/plugin-directory';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';
import { InMemoryPluginActivationRepo } from '@jini-ai/plugins/host';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createToolRegistry, type ToolExecutionContext } from '@jini-ai/core';
import { agentPluginActivations } from '#src/features/agent-plugins/activation-effects';
import { createTovuPluginHost, type TovuPluginHostDeps } from '../plugin-host.js';
import { composePluginRuntime } from '../plugin-runtime.js';
import { definePlugin, type PluginSdk } from '@tovu/sdk';
import { resolveAgentPluginLayout } from '#src/features/agent-plugins/layout';
import { WORD_COUNT_MANIFEST } from '#src/features/plugin-runtime/built-ins/word-count/index';
import { CONTENT_ANALYZER_MANIFEST } from '#src/features/plugin-runtime/built-ins/content-analyzer/index';
import { BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, recordBundledAgentPluginDigests } from '#src/features/agent-plugins/lifecycle';
import { bundledContributionSources } from '#src/features/agent-plugins/bundled-contribution-sources';
import { composedBundledSourceRoot } from '#src/features/agent-plugins/__tests__/fixtures/bundled-source-root';
import { buildPluginsRegistrations, type PluginsToolDeps } from '#src/features/plugin-runtime/tool-registrations';
import { pluginCapabilityTools } from '#src/features/plugin-runtime/capability-tool-registrations';
import { requiredPostReader } from '#src/features/plugin-runtime/__tests__/fixtures/plugin-post-read';
import { buildToolCatalogQuery } from '#src/assistant/tool-catalog-query';
import { InMemoryChangeSetRepo } from '@jini-ai/cms/core/commands';
import { createBundledSourceArchiveReader, installAgentPlugin, packAgentPluginDirectory } from '#src/features/agent-plugins/lifecycle';
import { forceRemove } from '#src/features/agent-plugins/__tests__/fixtures/force-remove';
import type { InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

const plugin: InstalledAgentPlugin = { pluginId: 'github', version: '1.2.3', archiveDigest: 'a'.repeat(64), packageRoot: '/never-read', files: [], skills: [{ name: 'github', skillPath: 'skills/github/SKILL.md' }] };
const manifest = { name: 'github', keywords: ['repository'], extensions: { tovu: { id: 'tovu/github', provides: ['source-control'] } } };

async function fixture(t: { after(callback: () => unknown): void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-plugin-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let enabled = false;
  let installed: readonly InstalledAgentPlugin[] = [plugin];
  const warnings: string[] = [];
  const listedRoots: string[] = [];
  let extraSitePlugins: readonly PluginDiscoveryRecord[] = [];
  const keyring = new InMemoryKeyring();
  const clock = createSystemClock();
  const deps: TovuPluginHostDeps & Pick<PluginsToolDeps, "providerFaces"> = {
    agentPluginLayout: resolveAgentPluginLayout({ siteDir: process.cwd() }, { env: { TOVU_AGENT_PLUGINS_DIR: root } }), workspaceId: 'site',
    authorize: async () => ({ allowed: true, reason: 'matched' }), clock,
    pluginActivationRepo: new InMemoryPluginActivationRepo(),
    discoverPlugins: async () => [{ id: 'word-count', name: 'Word Count', version: '1.0.0', source: 'built-in', status: 'valid', errors: [], manifest: WORD_COUNT_MANIFEST }, ...extraSitePlugins],
    listInstalledAgentPlugins: async ({ workspaceRoot }) => { listedRoots.push(workspaceRoot); return installed; },
    mcp: composeAgentPluginMcp({ repo: new InMemoryExternalMcpServerRepo(), sealer: new AesGcmSecretSealer({ keyring }), keyring, clock }),
    preferences: { locale: async () => "en" },
    providerFaces: composePluginProviderFaces({ workspaceRoot: () => deps.agentPluginLayout.forWorkspace({ workspaceId: deps.workspaceId }).root }),
  };
  const host = createTovuPluginHost({ deps }, { readAgentManifest: async () => manifest, resolveEnabled: async () => enabled, warn: message => warnings.push(message) });
  return { root, deps, host, warnings, listedRoots, enable: () => { enabled = true; }, remove: () => { installed = []; }, addSite: (rows: readonly PluginDiscoveryRecord[]) => { extraSitePlugins = rows; } };
}

test('owner 2026-10-09: both families share one live metadata lookup with workspace isolation', async t => {
  const ctx = await fixture(t);
  assert.deepEqual(await ctx.host.getPlugin({ id: 'tovu/github' }), { id: 'tovu/github', version: '1.2.3', enabled: false, family: 'agent-plugin', localId: 'github', keywords: ['repository'], provides: ['source-control'] });
  assert.deepEqual((await ctx.host.findProviders({ capability: 'content-metrics' })).map(row => row.id), ['tovu/word-count']);
  assert.deepEqual(await ctx.host.findProviders({ capability: 'source-control' }, { enabledOnly: true }), []);
  ctx.enable();
  assert.deepEqual((await ctx.host.findProviders({ capability: 'source-control' }, { enabledOnly: true })).map(row => row.id), ['tovu/github']);
  ctx.remove();
  assert.equal(await ctx.host.getPlugin({ id: 'tovu/github' }), null);
  assert.deepEqual(ctx.warnings, []);
  assert.ok(ctx.listedRoots.every(root => root === path.join(ctx.root, 'ws', 'site')));
});

test('the executable site SDK receives only live metadata methods through the existing loader', async t => {
  const ctx = await fixture(t);
  let sdk: PluginSdk | undefined;
  const runtime = composePluginRuntime({ workspaceId: 'site', clock: ctx.deps.clock, activationRepo: ctx.deps.pluginActivationRepo, getPluginHost: () => ctx.host,
    sources: [{ source: 'built-in', entryPath: '/unused/server/index.mjs',
      manifest: { ...WORD_COUNT_MANIFEST, id: 'lookup-probe', name: 'Lookup probe', tier: 'tier-3', hooks: [], capabilities: [], fields: [], extensions: { tovu: { id: 'tovu/lookup-probe', provides: [] } } },
      importModule: async () => ({ default: definePlugin({ setup(value) { sdk = value; } }) }),
    }],
  });
  await runtime.onPluginEnabled('lookup-probe');
  assert.ok(sdk?.plugins);
  assert.deepEqual(Object.keys(sdk.plugins).sort(), ['findProviders', 'getPlugin']);
  assert.equal((await sdk.plugins.getPlugin({ id: 'tovu/github' }))?.enabled, false);
  ctx.enable();
  assert.equal((await sdk.plugins.getPlugin({ id: 'tovu/github' }))?.enabled, true);
});

test('the manifest adapter never includes malformed package bytes in its error', async t => {
  const ctx = await fixture(t);
  const packageRoot = path.join(ctx.root, 'invalid-manifest');
  await mkdir(packageRoot);
  await writeFile(path.join(packageRoot, 'plugin.json'), '{"private":"fixture-value');
  const warnings: string[] = [];
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [{ ...plugin, packageRoot }] } }, { resolveEnabled: async () => false, warn: message => warnings.push(message) });
  assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
  assert.deepEqual((await host.findProviders({ capability: 'content-metrics' })).map(row => row.id), ['tovu/word-count']);
  assert.deepEqual(warnings, Array(2).fill("Plugin 'github': installed identity manifest is unreadable or invalid; omitted from metadata lookup."));
});

test('legacy metadata warns, preserves the install and never infers provides from permissions', async t => {
  const ctx = await fixture(t);
  const warnings: string[] = [];
  const host = createTovuPluginHost({ deps: ctx.deps }, { readAgentManifest: async () => ({ name: 'github', capabilities: ['content.read'] }), resolveEnabled: async () => false, warn: message => warnings.push(message) });
  assert.equal((await host.getPlugin({ id: 'unknown/github' }))?.enabled, false);
  assert.deepEqual(await host.findProviders({ capability: 'content.read' }), []);
  assert.deepEqual(warnings, ["Plugin 'github' has no publisher-qualified id; using 'unknown/github'.", "Plugin 'github' has no publisher-qualified id; using 'unknown/github'."]);
});

test('cross-family identity admission refuses duplicates before publication and releases its lock', async t => {
  const ctx = await fixture(t);
  let published = 0;
  await assert.rejects(ctx.host.withInstallIdentity({ candidate: { id: 'tovu/github', localId: 'bridge', family: 'site-runtime' }, run: async () => { published++; } }), { message: "Duplicate plugin id 'tovu/github'." });
  assert.equal(published, 0);
  const result = await ctx.host.withInstallIdentity({ candidate: { id: 'vendor/bridge', localId: 'bridge', family: 'site-runtime' }, run: async () => { published++; return 'published'; } });
  assert.equal(result, 'published');
  assert.equal(published, 1);
});

test('the composed installer reserves built-in publisher ids even without a cross-family host', async t => {
  const ctx = await fixture(t);
  const sourceDir = path.join(ctx.root, 'alias'); await mkdir(sourceDir);
  await writeFile(path.join(sourceDir, 'tovu.plugin.json'), JSON.stringify({
    ...WORD_COUNT_MANIFEST, id: 'alias', tier: 'tier-1', integrity: {}, capabilities: [], hooks: [], fields: [],
  }));
  const runtime = composePluginRuntime({ workspaceId: 'site', clock: ctx.deps.clock, activationRepo: ctx.deps.pluginActivationRepo,
    installDir: path.join(ctx.root, 'site-plugins'), sources: [{ source: 'built-in', entryPath: '/unused/server/index.mjs', manifest: WORD_COUNT_MANIFEST, importModule: async () => { throw new Error('identity admission must not load executable code'); } }],
  });
  assert.ok(runtime.pluginInstaller);
  await assert.rejects(runtime.pluginInstaller.preview({ sourceDir }), { code: 'PLUGIN_ID_CONFLICT', message: 'The publisher-qualified plugin id conflicts with an installed package.' });
});

test('plugin list/toggle/uninstall dispatch to injected host capabilities and retain authorization', async t => {
  const ctx = await fixture(t);
  const calls: string[] = [];
  const host = { ...ctx.host, getHostCapability: () => ({
    listInstalled: async () => { calls.push('list'); return [plugin]; },
    assertWritable: async () => { calls.push('writable'); },
    setEnabled: async () => { calls.push('disable'); return { pluginId: 'github', enabled: false }; },
    provisionMcp: async () => { calls.push('provision'); },
    uninstall: async () => { calls.push('trash'); return { pluginId: 'github', trashed: true }; },
  }) };
  const deps: PluginsToolDeps = { notifyRosterChanged: notifyExternalMcpRosterChanged, ...ctx.deps, pluginHost: host, idGen: { newId: () => 'change' }, changeSets: new InMemoryChangeSetRepo(), outbox: {} as never, onPluginEnabled: async () => {}, onPluginDisabled: () => {}, removePlugin: async () => ({ ok: true, version: null }) };
  // Let the host capability own the read, rather than the compatibility fake on the fixture.
  delete (deps as { listInstalledAgentPlugins?: unknown }).listInstalledAgentPlugins;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const registrations = buildPluginsRegistrations(deps, { surfaceExchanges });
  async function call(id: string, input: unknown) {
    const registration = registrations.find(row => row.descriptor.id === id); assert.ok(registration);
    return registration.handler({ executionId: 'call', principal: { id: 'operator' }, run: { id: 'run' }, signal: new AbortController().signal, input } as ToolExecutionContext);
  }
  const listed = await call('plugins_list', undefined) as { agentPlugins: unknown[] };
  assert.deepEqual(listed.agentPlugins, [{ pluginId: 'github', version: '1.2.3', archiveDigest: 'a'.repeat(64), skills: ['github'], exports: [] }]);
  const disabled = await call('plugins_set_enabled', { family: 'agent-plugin', pluginId: 'github', enabled: false }) as { changed: boolean };
  assert.equal(disabled.changed, true);
  assert.deepEqual(await call('plugins_uninstall', { family: 'agent-plugin', pluginId: 'github' }), { pluginId: 'github', trashed: true });
  assert.deepEqual(calls, ['list', 'disable', 'trash']);
  deps.authorize = async () => ({ allowed: false, reason: 'no-grant' });
  await assert.rejects(call('plugins_set_enabled', { family: 'agent-plugin', pluginId: 'github', enabled: false }));
  assert.deepEqual(calls, ['list', 'disable', 'trash']);
});

test('search_tools indexes a site plugin keyword and provides capability', async t => {
  const ctx = await fixture(t);
  await ctx.deps.pluginActivationRepo.save({ workspaceId: 'site', pluginId: 'word-count', version: "1.0.0", enabled: true, updatedAt: '2026-10-09T00:00:00.000Z' });
  const sources = await pluginCapabilityTools.loadSources({ workspaceId: 'site', discoverPlugins: ctx.deps.discoverPlugins, pluginActivationRepo: ctx.deps.pluginActivationRepo });
  const registry = createToolRegistry({});
  for (const row of pluginCapabilityTools.buildRegistrations({ sources: sources, deps: { ...ctx.deps, postRead: requiredPostReader({ repo: { findById: async () => assert.fail('catalog search must not read posts') } }) }, applyApprovalPolicy: withExtensionApprovalPolicy })) registry.register(row);
  const catalog = buildToolCatalogQuery(registry);
  assert.deepEqual(catalog.search({ query: 'content-metrics' }, { limit: 10 }).map(row => row.id), ['plugin_capability_word_count']);
  assert.deepEqual(catalog.search({ query: 'count' }, { limit: 10 }).map(row => row.id), ['plugin_capability_word_count']);
});


// Tovu's own bundled plugins live in content/agent-plugins and publish as `tovu/<name>`. Everything
// else in the bundle ships from @jini-ai/agent-plugins and must publish under Jini's `jini/` namespace
// with the id the package itself declares. The set is read from disk, not hand-listed: a nine-row
// map went stale as the Jini catalogue grew past thirty packages, and failed for a correct manifest.
const TOVU_OWN_PLUGIN_IDS: ReadonlySet<string> = new Set(
  readdirSync(fileURLToPath(new URL('../../../../../../../content/agent-plugins/', import.meta.url)), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name),
);

test('every bundled agent and site package declares a distinct publisher identity and discovery terms', async (t) => {
  // The shipped bundle: Tovu's content/agent-plugins plus each selected @jini-ai/agent-plugins/<id>.
  const bundle = await composedBundledSourceRoot();
  t.after(() => bundle.dispose());
  const ids: string[] = [];
  const packages = bundledContributionSources({ sourceRoot: bundle.root, filename: 'plugin.json' });
  assert.ok(packages.length > 0);
  for (const pluginId of BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED) {
    assert.ok(packages.some(entry => entry.pluginId === pluginId), `${pluginId}: bundled manifest must exist`);
  }
  for (const entry of packages) {
    const value = JSON.parse(await readFile(path.join(entry.packageRoot, 'plugin.json'), 'utf8'));
    const identity = readPluginIdentity({ manifest: value, namespace: 'jini' });
    if (TOVU_OWN_PLUGIN_IDS.has(entry.pluginId)) assert.equal(identity.id, 'tovu/' + value.name);
    else assert.match(identity.id, /^jini\/[a-z0-9-]+$/, `${entry.pluginId}: a Jini-published plugin must declare its own jini/ publisher id`);
    assert.ok(identity.keywords.length > 0);
    assert.ok(identity.provides.length > 0);
    assert.deepEqual(identity.warnings, []);
    ids.push(identity.id);
  }
  const siteManifest = JSON.parse(await readFile(new URL('../../../../features/plugin-runtime/samples/testimonials-faq/tovu.plugin.json', import.meta.url), 'utf8'));
  for (const value of [WORD_COUNT_MANIFEST, CONTENT_ANALYZER_MANIFEST, siteManifest]) {
    const identity = readPluginIdentity({ manifest: value, name: value.id, namespace: 'tovu' });
    assert.ok(identity.provides.length > 0);
    assert.ok(identity.keywords.length > 0);
    assert.deepEqual(identity.warnings, []);
    ids.push(identity.id);
  }
  assert.equal(new Set(ids).size, ids.length);
});

test('parallel host adapters serialize duplicate identity admission across plugin kinds', async t => {
  const ctx = await fixture(t);
  const second = createTovuPluginHost({ deps: ctx.deps }, { readAgentManifest: async () => manifest, resolveEnabled: async () => false, warn: () => {} });
  let publications = 0;
  const install = (host: typeof ctx.host, family: string, localId: string) => host.withInstallIdentity({
    candidate: { id: 'vendor/shared', family, localId },
    run: async () => {
      ctx.addSite([{ id: localId, name: localId, version: '1.0.0', source: 'site', status: 'valid', errors: [],
        manifest: { ...WORD_COUNT_MANIFEST, id: localId, extensions: { tovu: { id: 'vendor/shared', provides: [] } } } }]);
      publications++;
      return localId;
    },
  });
  const results = await Promise.allSettled([install(ctx.host, 'site-runtime', 'first'), install(second, 'agent-plugin', 'second')]);
  assert.equal(publications, 1);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.equal(rejected?.status === 'rejected' ? rejected.reason.message : undefined, "Duplicate plugin id 'vendor/shared'.");
});

test('unrecorded revisions are omitted without hiding healthy providers or blocking unrelated installs', async t => {
  const ctx = await fixture(t);
  const legacy = { ...plugin, version: '1.0.0', archiveDigest: 'b'.repeat(64) };
  for (const revisions of [[legacy, plugin], [plugin, legacy]]) {
    const warnings: string[] = [];
    const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => revisions } }, {
      readAgentManifest: async ({ plugin: revision }) => revision.archiveDigest === legacy.archiveDigest ? { name: 'github' } : manifest,
      resolveEnabled: async () => false, warn: message => warnings.push(message),
    });
    assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
    assert.deepEqual((await host.findProviders({ capability: 'content-metrics' })).map(row => row.id), ['tovu/word-count']);
    assert.equal(await host.withInstallIdentity({ candidate: { id: 'vendor/new', localId: 'new', family: 'agent-plugin' }, run: async () => 'installed' }), 'installed');
    await assert.rejects(host.withInstallIdentity({ candidate: { id: 'tovu/github', localId: 'alias', family: 'site-runtime' }, run: async () => 'must not publish' }), { message: "Duplicate plugin id 'tovu/github'." });
    assert.deepEqual(warnings.filter(message => message.includes('ambiguous installed revisions')), Array(2).fill("Plugin 'github': ambiguous installed revisions; omitted from metadata lookup."));
  }
});

test('conflicting revisions retain every publisher reservation even when a bundled ledger selects one', async t => {
  const ctx = await fixture(t);
  const legacy = { ...plugin, version: '1.0.0', archiveDigest: 'b'.repeat(64) };
  const warnings: string[] = [];
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [legacy, plugin] } }, {
    readAgentManifest: async ({ plugin: revision }) => ({ ...manifest, extensions: { tovu: { id: revision.archiveDigest === legacy.archiveDigest ? 'vendor/github' : 'tovu/github' } } }),
    resolveEnabled: async () => false, warn: message => warnings.push(message),
  });
  assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
  assert.deepEqual(warnings, ["Plugin 'github': conflicting publisher identities; omitted from metadata lookup."]);
  for (const id of ['vendor/github', 'tovu/github']) {
    await assert.rejects(host.withInstallIdentity({ candidate: { id, localId: 'alias', family: 'site-runtime' }, run: async () => 'must not publish' }), { message: `Duplicate plugin id '${id}'.` });
  }
  assert.equal(await host.withInstallIdentity({ candidate: { id: 'vendor/new', localId: 'new', family: 'agent-plugin' }, run: async () => 'installed' }), 'installed');
  await mkdir(ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, { recursive: true });
  await recordBundledAgentPluginDigests({ workspaceRoot: ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, seeded: [{ pluginId: 'github', archiveDigest: plugin.archiveDigest }] });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.version, '1.2.3');
  await assert.rejects(host.withInstallIdentity({ candidate: { id: 'vendor/github', localId: 'alias', family: 'site-runtime' }, run: async () => 'must not publish' }), { message: "Duplicate plugin id 'vendor/github'." });
});

test('a broken revision cannot hide the only valid operator revision', async t => {
  const ctx = await fixture(t);
  const broken = { ...plugin, archiveDigest: 'b'.repeat(64) };
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [broken, plugin] } }, {
    readAgentManifest: async ({ plugin: revision }) => revision.archiveDigest === broken.archiveDigest ? { extensions: { tovu: { id: 'invalid' } } } : manifest,
    resolveEnabled: async () => false, warn: () => {},
  });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.version, '1.2.3');
});

// fxpid: metadata failure isolation and retained provisioning diagnostics.
test('one malformed identity never hides healthy providers or blocks admission', async t => {
  const ctx = await fixture(t);
  const warnings: string[] = [];
  const broken = { ...plugin, pluginId: 'broken' };
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [broken, plugin] } }, {
    readAgentManifest: async ({ plugin: installed }) => installed.pluginId === 'broken' ? { extensions: { tovu: { id: 'invalid' } } } : manifest,
    resolveEnabled: async () => false, warn: message => warnings.push(message),
  });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.localId, 'github');
  assert.equal(await host.withInstallIdentity({ candidate: { id: 'vendor/new', localId: 'new', family: 'agent-plugin' }, run: async () => 'published' }), 'published');
  assert.deepEqual(warnings, Array(2).fill("Plugin 'broken': installed identity manifest is unreadable or invalid; omitted from metadata lookup."));
});

test('rejected duplicate site records do not reappear in the host directory', async t => {
  const ctx = await fixture(t);
  ctx.addSite([{ id: 'claimant', name: 'Claimant', version: '1.0.0', source: 'site', status: 'invalid', errors: [],
    manifest: { ...WORD_COUNT_MANIFEST, id: 'claimant' } }]);
  assert.deepEqual((await ctx.host.findProviders({ capability: 'content-metrics' })).map(row => row.localId), ['word-count']);
  assert.deepEqual(ctx.warnings, ["Plugin 'claimant': invalid installed manifest omitted from metadata lookup."]);
});

test('same-name legacy plugins in different families are independently addressable', async t => {
  const ctx = await fixture(t);
  ctx.addSite([{ id: 'github', name: 'GitHub', version: '1.0.0', source: 'site', status: 'valid', errors: [],
    manifest: { ...WORD_COUNT_MANIFEST, id: 'github', extensions: {} } }]);
  const host = createTovuPluginHost({ deps: ctx.deps }, { readAgentManifest: async () => ({ name: 'github' }), resolveEnabled: async () => false, warn: () => {} });
  assert.equal((await host.getPlugin({ id: 'unknown/github', family: 'site-runtime' }))?.localId, 'github');
  assert.equal((await host.getPlugin({ id: 'unknown/github', family: 'agent-plugin' }))?.localId, 'github');
  assert.equal(await host.getPlugin({ id: 'unknown/github' }), null);
});

test('MCP provisioning logs each server and reason while preserving activation success', async t => {
  const ctx = await fixture(t);
  const warnings: string[] = [];
  const host = createTovuPluginHost({ deps: ctx.deps }, {
    warn: message => warnings.push(message), resolveMcpServers: async () => ({}),
    provisionMcpServers: async () => ({ provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [],
      failed: [{ serverKey: 'repository', reason: 'connection id is owned by another plugin' }] }),
  });
  await host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!.provisionMcp({ pluginId: 'github', principalId: 'operator' });
  assert.deepEqual(warnings, ["Plugin 'github': MCP provisioning for server 'repository' failed — connection id is owned by another plugin"]);
  const unavailable = createTovuPluginHost({ deps: ctx.deps }, { warn: message => warnings.push(message), resolveMcpServers: async () => { throw new Error('manifest unavailable'); } });
  await unavailable.getHostCapability({ capability: 'agent-plugin-lifecycle' })!.provisionMcp({ pluginId: 'github', principalId: 'operator' });
  // Why: Jini's lifecycle names only the error class in its warning (fixed words, never the thrown message).
  assert.equal(warnings[1], "Plugin 'github': MCP provisioning could not run — Error");
});

for (const separatelyConfigured of [false, true]) test(`a signed-in connection receives the reviewed plugin defaults: operator source ${separatelyConfigured}`, async t => {
  const ctx = await fixture(t);
  const allow = ['generate_image', 'models_explore', 'job_status'];
  const write = ['generate_image'];
  const source = path.join(ctx.root, 'source');
  await mkdir(source);
  await writeFile(path.join(source, 'plugin.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'media-fixture', version: '1.0.0' }));
  await writeFile(path.join(source, 'mcp.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { media: { type: 'streamable-http', url: 'https://mcp.media.example/mcp', tovuAuthMode: 'oauth', tovuDefaultTools: { allow, write } } } }));
  const packed = await packAgentPluginDirectory({ sourceDir: source });
  await installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256, archiveReader: createBundledSourceArchiveReader(), layout: ctx.deps.agentPluginLayout, workspaceId: ctx.deps.workspaceId });
  try {
    const workspaceRoot = ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: ctx.deps.workspaceId }).root;
    // Signed in while the operator had the plugin off (the sign-in grant skipped it), then switched on in chat.
    const keyring = new InMemoryKeyring();
    await saveExternalMcpServer({ repo: ctx.deps.mcp.repo as InMemoryExternalMcpServerRepo, sealer: new AesGcmSecretSealer({ keyring }), keyring, clock: ctx.deps.clock }, {
      workspaceId: ctx.deps.workspaceId, serverId: 'media', label: 'media-fixture · media', transport: 'streamable_http', authMode: 'oauth', enabled: false,
      command: '', url: 'https://mcp.media.example/mcp', args: '', allowedToolNames: '', writeAllowedToolNames: '', oauth: { grant: 'authorization_code' },
      principalId: 'operator', provisionedByPluginId: separatelyConfigured ? undefined : 'media-fixture' });
    const signedOut = await ctx.deps.mcp.repo.findByServerId({ workspaceId: ctx.deps.workspaceId, serverId: 'media' });
    assert.equal(signedOut?.provisionedByPluginId, separatelyConfigured ? null : 'media-fixture');
    await ctx.deps.mcp.repo.updateIfVersion({ record: { ...signedOut!, oauthStatus: 'connected' }, expectedVersion: signedOut!.version, replaces: { sealedEnv: signedOut!.sealedEnv, sealedOAuth: signedOut!.sealedOAuth } });
    await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: 'media-fixture', enabled: true, actor: 'operator' });

    const agentPlugins = ctx.host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
    const preview = await agentPlugins.previewEnableAccess!({ pluginId: 'media-fixture' });
    await agentPlugins.provisionMcp({ pluginId: 'media-fixture', principalId: 'operator' },
      separatelyConfigured ? { approvedEnable: true, approvedEnableKey: preview.key } : {});

    const row = await ctx.deps.mcp.repo.findByServerId({ workspaceId: ctx.deps.workspaceId, serverId: 'media' });
    assert.deepEqual([row?.enabled, JSON.parse(row?.allowedToolNames ?? '[]'), JSON.parse(row?.writeAllowedToolNames ?? '[]')], [true, allow, write]);
    assert.equal(row?.provisionedByPluginId, 'media-fixture');
    if (separatelyConfigured) assert.equal(row?.writeGrantsUpdatedByPrincipalId, 'operator');
    assert.deepEqual(ctx.warnings, []);
  } finally {
    // The installer freezes the package tree read-only, so the fixture's plain `rm` cannot remove it.
    await forceRemove(path.join(ctx.root, 'ws'));
  }
});

test('L058b site discovery omits invalid identities and propagates activation read failures', async t => {
  const ctx = await fixture(t);
  const base: PluginDiscoveryRecord = { id: 'missing', name: 'Missing', version: '1', source: 'site', status: 'valid', errors: [] };
  ctx.addSite([
    base,
    { ...base, id: 'invalid', status: 'invalid', manifest: WORD_COUNT_MANIFEST },
    { ...base, id: 'bad-identity', manifest: { ...WORD_COUNT_MANIFEST, extensions: { tovu: { id: 'invalid' } } } },
    { ...base, id: 'legacy', manifest: { ...WORD_COUNT_MANIFEST, id: 'legacy', extensions: {} } },
  ]);
  assert.equal((await ctx.host.getPlugin({ id: 'unknown/legacy' }))?.enabled, false);
  assert.deepEqual(ctx.warnings, [
    "Plugin 'missing': invalid installed manifest omitted from metadata lookup.",
    "Plugin 'invalid': invalid installed manifest omitted from metadata lookup.",
    "Plugin 'bad-identity': installed identity manifest is unreadable or invalid; omitted from metadata lookup.",
    "Plugin 'legacy' has no publisher-qualified id; using 'unknown/legacy'.",
  ]);
  await ctx.deps.pluginActivationRepo.save({ workspaceId: 'site', pluginId: 'legacy', version: '1', enabled: true, updatedAt: '2026-10-20T00:00:00Z' });
  assert.equal((await ctx.host.getPlugin({ id: 'unknown/legacy' }))?.enabled, true);
  const failure = new Error('activation unavailable');
  const pluginActivationRepo = new InMemoryPluginActivationRepo();
  t.mock.method(pluginActivationRepo, 'getActivation', async () => { throw failure; });
  const host = createTovuPluginHost({ deps: { ...ctx.deps, pluginActivationRepo } }, { readAgentManifest: async () => manifest, warn: () => {} });
  await assert.rejects(host.getPlugin({ id: 'tovu/word-count' }), error => error === failure);
  assert.equal(await host.withInstallIdentity({ candidate: { id: 'vendor/new', family: 'agent-plugin', localId: 'new' }, run: async () => 'published' }), 'published');
});

test('L058b default agent activation is resolved through the lifecycle owner', async t => {
  const ctx = await fixture(t);
  const host = createTovuPluginHost({ deps: ctx.deps }, { readAgentManifest: async () => manifest, warn: () => {} });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.enabled, true);
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot: ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, pluginId: 'github', enabled: false, actor: 'pin' });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.enabled, false);
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot: ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, pluginId: 'github', enabled: true, actor: 'pin' });
  assert.equal((await host.getPlugin({ id: 'tovu/github' }))?.enabled, true);
});

test('L058b agent revision lookup and admission retain distinct selection contracts', async t => {
  const ctx = await fixture(t);
  const old = { ...plugin, archiveDigest: 'b'.repeat(64), version: undefined };
  const broken = { ...plugin, pluginId: 'broken', archiveDigest: 'c'.repeat(64) };
  const warnings: string[] = [];
  let conflicting = false;
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [old, broken, plugin] } }, {
    readAgentManifest: async ({ plugin: revision }) => {
      if (revision.pluginId === 'broken') throw new Error('unreadable');
      if (revision.archiveDigest === old.archiveDigest) return conflicting
        ? { ...manifest, extensions: { tovu: { id: 'vendor/github' } } }
        : { name: 'github' };
      return manifest;
    },
    resolveEnabled: async () => true, warn: message => warnings.push(message),
  });
  assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
  assert.ok(warnings.includes("Plugin 'github': ambiguous installed revisions; omitted from metadata lookup."));
  conflicting = true;
  assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
  assert.ok(warnings.includes("Plugin 'github': conflicting publisher identities; omitted from metadata lookup."));
  await mkdir(ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, { recursive: true });
  await recordBundledAgentPluginDigests({ workspaceRoot: ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root, seeded: [{ pluginId: 'github', archiveDigest: old.archiveDigest }] });
  assert.deepEqual(await host.getPlugin({ id: 'vendor/github' }), {
    id: 'vendor/github', localId: 'github', family: 'agent-plugin', version: null, enabled: true, keywords: ['repository'], provides: [],
  });
  for (const id of ['vendor/github', 'tovu/github']) {
    await assert.rejects(host.withInstallIdentity({ candidate: { id, localId: 'alias', family: 'site-runtime' }, run: async () => 'unexpected' }), { message: `Duplicate plugin id '${id}'.` });
  }
  assert.equal(await host.withInstallIdentity({ candidate: { id: 'vendor/new', localId: 'new', family: 'site-runtime' }, run: async () => 'published' }), 'published');
  assert.ok(warnings.includes("Plugin 'broken': installed identity manifest is unreadable or invalid; omitted from metadata lookup."));
});

test('the composed MCP port preserves store errors by identity and persists through the bound store', async t => {
  const { deps } = await fixture(t);
  assert.equal(deps.mcp.classifyError({ error: new ExternalMcpValidationError('invalid input', 'url') }), 'validation');
  assert.equal(deps.mcp.classifyError({ error: new ExternalMcpSecretStoreUnconfiguredError('missing key') }), 'unconfigured');
  assert.equal(deps.mcp.classifyError({ error: Object.assign(new Error('lookalike'), { name: 'ExternalMcpValidationError' }) }), 'other');
  await deps.mcp.saveServer({ workspaceId: deps.workspaceId, serverId: 'bound-store', transport: 'streamable_http', authMode: 'none',
    enabled: false, command: '', url: 'https://mcp.example.test/mcp', args: '', allowedToolNames: '', writeAllowedToolNames: '', principalId: 'operator' });
  const row = await deps.mcp.repo.findByServerId({ workspaceId: deps.workspaceId, serverId: 'bound-store' });
  assert.ok(row);
  assert.equal(row.url, 'https://mcp.example.test/mcp');
  assert.equal(row.enabled, false);
  // The explicit empty encoding keeps a deliberate clear distinct from legacy defaults.
  assert.equal(row.allowedToolNames, "[ ]");
  assert.deepEqual(readExternalMcpToolGrants(row, { strict: true }), { allowedToolNames: [], writeAllowedToolNames: [] });
});

test('an approved enable reports the failed server and redacted reason to the owner', async t => {
  const ctx = await fixture(t);
  const token = ['ghp_', 'x'.repeat(36)].join('');
  const host = createTovuPluginHost({ deps: ctx.deps }, {
    warn: () => {}, resolveMcpServers: async () => ({}),
    provisionMcpServers: async () => ({ provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [],
      failed: [{ serverKey: 'repository', reason: `provider refused credential ${token}` }] }),
  });
  const agentPlugins = host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  const preview = await agentPlugins.previewEnableAccess!({ pluginId: 'github' });
  await assert.rejects(agentPlugins.provisionMcp({ pluginId: 'github', principalId: 'owner' }, { approvedEnable: true, approvedEnableKey: preview.key }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /repository.*provider refused/);
    assert.match(error.message, /plugins_set_enabled/);
    assert.equal(error.message.includes(token), false);
    return true;
  });
});

test('an approved enable missing its snapshot cannot provision connections', async t => {
  const ctx = await fixture(t);
  let provisions = 0;
  const host = createTovuPluginHost({ deps: ctx.deps }, {
    warn: () => {}, resolveMcpServers: async () => ({}),
    provisionMcpServers: async () => { provisions++; return { provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] }; },
  });
  await assert.rejects(host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!.provisionMcp({ pluginId: 'github', principalId: 'owner' }, { approvedEnable: true }), /approved access snapshot is missing/);
  assert.equal(provisions, 0);
});

test('an installed N-1 plugin keeps its identity, OAuth declaration, card and Soon status across preboot and boot', async () => {
  const { createPluginCredentialCardsLoader } = await import('../plugin-credential-cards.js');
  const { agentPluginHostToolPorts } = await import('#src/features/agent-plugins/host-tool-ports');
  const providerCard = { target: 'metrics', label: 'Metrics', category: 'ops', title: 'Connect metrics', intro: 'Send metrics.', keyHint: 'Paste the project key.', saveKind: 'provider-settings', saveTarget: 'metrics-provider' };
  const legacy = { providerPlugin: 'metrics-provider', credentialCards: [providerCard] };
  // An own canonical key wins even when malformed, so its valid legacy sibling is never consulted.
  const manifests: Record<string, unknown> = { legacy: { extensions: { tovu: legacy } }, shadowed: { extensions: { jini: { credentialCards: 'not-a-list' }, tovu: legacy } } };
  const refusals: string[] = [];
  const load = createPluginCredentialCardsLoader({ agentPluginLayout: {} as ReturnType<typeof resolveAgentPluginLayout>, loadMailCards: async () => [] }, {
    readFile: async ({ plugin, filename }) => filename === 'plugin.json' ? JSON.stringify(manifests[plugin.pluginId]) : '{}',
    onRefusal: message => refusals.push(message),
    loadContributions: async ({ definition }) => {
      const items = [];
      const loadRefusals: string[] = [];
      for (const pluginId of Object.keys(manifests)) {
        const parsed = definition.parse({ raw: JSON.stringify(manifests[pluginId]) });
        if (!parsed.ok) { loadRefusals.push(parsed.reason); continue; }
        for (const descriptor of parsed.descriptors) {
          const loaded = await definition.load({ plugin: { pluginId, packageRoot: '/unused' }, descriptor, importModule: async () => assert.fail('data only') });
          if (typeof loaded === 'string') loadRefusals.push(loaded); else items.push(loaded);
        }
      }
      return { items, refusals: loadRefusals };
    },
  });
  const cards = await load('workspace');
  // Card parse and the provider-face destination check both read the same legacy declaration.
  assert.deepEqual(cards.map(card => [card.providerId, card.pluginId, card.saveTarget]), [['metrics', 'legacy', 'metrics-provider']]);
  assert.equal(refusals.some(refusal => refusal.includes('destination is not owned')), false, refusals.join('\n'));
  // Installed identity, maturity and provider links for host tools are read with the same descriptor.
  const ports = agentPluginHostToolPorts({ agentPluginLayout: resolveAgentPluginLayout({ siteDir: '/unused' }, { env: {} }) });
  assert.equal(ports.legacyIdentity?.namespace, 'tovu');
  assert.match(ports.legacyIdentity?.warning ?? '', /2027-05-06/);
});

test('an approved enable whose provisioning throws an unexpected error tells the owner to retry, naming only the error class', async t => {
  const ctx = await fixture(t);
  const host = createTovuPluginHost({ deps: ctx.deps }, {
    warn: () => {}, resolveMcpServers: async () => ({}),
    provisionMcpServers: async () => { throw new TypeError('connection store offline'); },
  });
  const agentPlugins = host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  const preview = await agentPlugins.previewEnableAccess!({ pluginId: 'github' });
  await assert.rejects(agentPlugins.provisionMcp({ pluginId: 'github', principalId: 'owner' }, { approvedEnable: true, approvedEnableKey: preview.key }), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'The plugin is on, but its approved connections could not be loaded. Request plugins_set_enabled again to retry. Details: TypeError');
    return true;
  });
});

test('without an injected warn, metadata warnings go to the console with the plugins prefix', async t => {
  const ctx = await fixture(t);
  const packageRoot = path.join(ctx.root, 'invalid-manifest');
  await mkdir(packageRoot);
  await writeFile(path.join(packageRoot, 'plugin.json'), '{');
  const consoleWarn = t.mock.method(console, 'warn', () => {});
  const host = createTovuPluginHost({ deps: { ...ctx.deps, listInstalledAgentPlugins: async () => [{ ...plugin, packageRoot }] } }, { resolveEnabled: async () => false });
  assert.equal(await host.getPlugin({ id: 'tovu/github' }), null);
  assert.deepEqual(consoleWarn.mock.calls.map(call => call.arguments), [["[plugins] Plugin 'github': installed identity manifest is unreadable or invalid; omitted from metadata lookup."]]);
});

test('inactivePluginIds lists exactly the agent plugins whose activation record is off', async t => {
  const ctx = await fixture(t);
  const workspaceRoot = ctx.deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root;
  const agentPlugins = createTovuPluginHost({ deps: ctx.deps }, { warn: () => {} }).getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: 'github', enabled: false, actor: 'pin' });
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: 'notes', enabled: true, actor: 'pin' });
  assert.deepEqual([...await agentPlugins.inactivePluginIds!({})], ['github']);
});

test('an injected toggle that turns a plugin off lowers it in the MCP roster; turning one on does not', async t => {
  const ctx = await fixture(t);
  const notices: unknown[] = [];
  const toggles: unknown[] = [];
  const deps: TovuPluginHostDeps = {
    ...ctx.deps, mcp: { ...ctx.deps.mcp, notifyRosterChanged: async (input) => { notices.push(input); } },
    setAgentPluginEnabled: async input => { toggles.push([input.pluginId, input.enabled, input.agentPluginLayout === ctx.deps.agentPluginLayout]); return { pluginId: input.pluginId, enabled: input.enabled, warnings: [] }; },
  };
  const agentPlugins = createTovuPluginHost({ deps }, { warn: () => {} }).getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  assert.deepEqual(await agentPlugins.setEnabled({ workspaceId: 'site', pluginId: 'github', enabled: true, actor: 'owner' }), { pluginId: 'github', enabled: true, warnings: [] });
  assert.deepEqual(notices, []);
  assert.deepEqual(await agentPlugins.setEnabled({ workspaceId: 'site', pluginId: 'github', enabled: false, actor: 'owner' }), { pluginId: 'github', enabled: false, warnings: [] });
  assert.deepEqual(notices, [{ lowered: { pluginIds: ['github'] } }]);
  assert.deepEqual(toggles, [['github', true, true], ['github', false, true]]);
});

test('the default lifecycle toggle persists disable and lowers exactly that plugin in the roster', async t => {
  const ctx = await fixture(t);
  const sourceDir = path.join(ctx.root, 'toggle-source');
  await mkdir(sourceDir);
  await writeFile(path.join(sourceDir, 'plugin.json'), JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'toggle-fixture', version: '1.0.0',
  }));
  const packed = await packAgentPluginDirectory({ sourceDir });
  try {
    await installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256,
      archiveReader: createBundledSourceArchiveReader(), layout: ctx.deps.agentPluginLayout, workspaceId: 'site' });
    const notices: unknown[] = [];
    const deps = { ...ctx.deps, mcp: { ...ctx.deps.mcp, notifyRosterChanged: async (...args: Parameters<TovuPluginHostDeps['mcp']['notifyRosterChanged']>) => { notices.push(args); } } };
    const workspaceRoot = deps.agentPluginLayout.forWorkspace({ workspaceId: 'site' }).root;
    await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: 'toggle-fixture', enabled: true, actor: 'owner' });
    const capability = createTovuPluginHost({ deps }, { warn: () => {} }).getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
    const result = await capability.setEnabled({ workspaceId: 'site', pluginId: 'toggle-fixture', enabled: false, actor: 'owner' });
    assert.equal(result.enabled, false);
    assert.deepEqual(notices, [[{ lowered: { pluginIds: ['toggle-fixture'] } }]]);
    assert.equal((await agentPluginActivations.resolveAgentPluginActivation({ workspaceRoot, pluginId: 'toggle-fixture' })).verdict, 'inactive');
  } finally {
    // Published packages are read-only; thaw them before the fixture's ordinary directory cleanup.
    await forceRemove(path.join(ctx.root, 'ws'));
  }
});
