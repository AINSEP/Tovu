import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import { createTovuAgentPluginLifecycle } from "#src/features/agent-plugins/lifecycle";

// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../agent-plugins/activation-effects.js";
const { setAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";

import { recordBundledAgentPluginDigests } from "../../agent-plugins/lifecycle.js";
import { installAgentPlugin, type AgentPluginArchiveEntry } from "../../agent-plugins/lifecycle.js";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";

import { buildSourceControlProviders, buildSourceControlProviderForApi, type LoadedSourceControlProvider, type SourceControlProviderRegistry, buildLoadedSourceControlProvider, findReservedPath, isUnderWorkflowPath, loadSourceControlProviderRegistry, noSourceControlProviderMessage, parseSourceControlProvidersFile, pickSourceControlProviderForApi, SOURCE_CONTROL_PROVIDERS_FILENAME } from "../provider-registry.js";
import type { SourceControlProvider } from "@jini-ai/devops/source-control/site/provider-module";

/**
 * @file `provider-registry.ts` — the seam that lets an Agent Plugin add a git host. Loading a module
 * runs its code in-process, so only an ENABLED plugin whose installed digest is the one Tovu's own
 * seed recorded is loaded, every refusal says why, and a switched-off plugin is remembered so the
 * caller can say which one to turn back on. Every case installs a REAL package through
 * `installAgentPlugin`. Mirrors `agent-plugins/__tests__/unit/mail-adapter-registry.unit.test.ts`.
 */

const WORKSPACE_ID = "workspace-local";

const FIXTURE_MODULE = `export default {
  create() {
    return { readAccountLabel: async () => "fixture-account" };
  },
};
`;

function fileEntry(entryPath: string, content: string): AgentPluginArchiveEntry {
  const bytes = Buffer.from(content, "utf8");
  return {
    kind: "file",
    entryPath,
    declaredSize: bytes.byteLength,
    executable: false,
    async *openReadStream() {
      yield bytes;
    },
  };
}

function descriptorJson(providers: readonly Record<string, unknown>[]): string {
  return JSON.stringify({ schemaVersion: 1, providers });
}

const FIXTURE_FILES = {
  [SOURCE_CONTROL_PROVIDERS_FILENAME]: descriptorJson([{ id: "fixture-git", label: "Fixture Git", apiOrigin: "https://git.fixture.test", maxFileBytes: 1024, module: "source-control/fixture.mjs" }]),
  "source-control/fixture.mjs": FIXTURE_MODULE,
};

async function installPackage(pluginId: string, files: Readonly<Record<string, string>>): Promise<string> {
  const entries = [
    fileEntry("plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" })),
    ...Object.entries(files).map(([entryPath, content]) => fileEntry(entryPath, content)),
  ];
  const archive = new Uint8Array(Buffer.from(`${pluginId}:${JSON.stringify(files)}`));
  const installed = await installAgentPlugin({
    archive,
    expectedSha256: createHash("sha256").update(archive).digest("hex"),
    archiveReader: {
      async *entries() {
        yield* entries;
      },
    },
    layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId: WORKSPACE_ID,
  });
  return installed.archiveDigest;
}

async function withWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-source-control-providers-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn(resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_ID }).root);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

async function markBundled(workspaceRoot: string, pluginId: string, archiveDigest: string, enabled = true): Promise<void> {
  await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest }] });
  await setAgentPluginActivation({ workspaceRoot, pluginId, enabled, actor: "test" }, { origin: "bundled" });
}

test("lists a provider from an enabled, Tovu-bundled plugin and builds it from its module", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const digest = await installPackage("fixture-git", FIXTURE_FILES);
    await markBundled(workspaceRoot, "fixture-git", digest);

    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() }).loadPluginContributions });

    assert.deepEqual(registry.refusals, []);
    assert.deepEqual(registry.list().map((loaded) => [loaded.descriptor.id, loaded.descriptor.label, loaded.pluginId]), [["fixture-git", "Fixture Git", "fixture-git"]]);
    const provider = buildLoadedSourceControlProvider({ loaded: registry.get({ providerId: "fixture-git" })!, kit: {} as never });
    // The host facts come from the plugin's DECLARED descriptor, the operations from its module.
    assert.deepEqual([provider.id, provider.label, provider.apiOrigin, provider.maxFileBytes], ["fixture-git", "Fixture Git", "https://git.fixture.test", 1024]);
    assert.equal(await provider.readAccountLabel("t"), "fixture-account");
    assert.deepEqual([...(registry.switchedOff ?? [])], []);
  });
});

test("refuses a plugin whose installed digest is not the one Tovu shipped", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const digest = await installPackage("fixture-git", FIXTURE_FILES);
    await setAgentPluginActivation({ workspaceRoot, pluginId: "fixture-git", enabled: true, actor: "test" }, { origin: "operator-installed" });

    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() }).loadPluginContributions });

    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.refusals, [
      `source-control providers from 'fixture-git' were not loaded: only plugins shipped with Tovu may add source-control providers (installed digest ${digest.slice(0, 12)} is not the one this build shipped)`,
    ]);
  });
});

test("a switched-off bundled plugin contributes nothing, is not an error, and is remembered by provider id", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const digest = await installPackage("fixture-git", FIXTURE_FILES);
    await markBundled(workspaceRoot, "fixture-git", digest, false);

    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() }).loadPluginContributions });

    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.refusals, []);
    assert.deepEqual([...(registry.switchedOff ?? [])], [["fixture-git", "fixture-git"]]);
    assert.equal(
      noSourceControlProviderMessage({ registry }, { providerId: "fixture-git" }),
      "No enabled Agent Plugin provides 'fixture-git' source control: the 'fixture-git' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'fixture-git'.",
    );
  });
});

test("a disabled plugin with damaged provider data contributes no guessed host or executable module", async () => {
  await withWorkspace(async workspaceRoot => {
    const digest = await installPackage('fixture-git', {
      [SOURCE_CONTROL_PROVIDERS_FILENAME]: '{',
      'source-control/fixture.mjs': 'throw new Error("disabled modules must not execute");',
    });
    await markBundled(workspaceRoot, 'fixture-git', digest, false);
    const lifecycle = createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() });
    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: lifecycle.loadPluginContributions });
    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.refusals, []);
    assert.deepEqual([...(registry.switchedOff ?? [])], []);
    assert.equal(registry.get({ providerId: 'fixture-git' }), undefined);
  });
});

test("a module without create() is refused, and a module path escaping the plugin root is refused", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const digest = await installPackage("fixture-git", {
      [SOURCE_CONTROL_PROVIDERS_FILENAME]: descriptorJson([
        { id: "no-create", label: "No Create", apiOrigin: "https://a.test", module: "source-control/empty.mjs" },
        { id: "escapes", label: "Escapes", apiOrigin: "https://b.test", module: "../x.mjs" },
      ]),
      "source-control/empty.mjs": "export default {};\n",
    });
    await markBundled(workspaceRoot, "fixture-git", digest);

    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() }).loadPluginContributions });

    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.refusals, [
      "source-control provider 'no-create' from 'fixture-git' was not loaded: its module has no create() function",
      "source-control provider 'escapes' from 'fixture-git' was not loaded: module path '../x.mjs' escapes the plugin root",
    ]);
  });
});

test("parseSourceControlProvidersFile rejects bad JSON, a bad schema version, a non-.mjs module, an empty label, a duplicate id, a bad apiOrigin and a bad maxFileBytes", () => {
  assert.deepEqual(parseSourceControlProvidersFile({ raw: "{" }), { ok: false, reason: "not valid JSON" });
  assert.deepEqual(parseSourceControlProvidersFile({ raw: JSON.stringify({ schemaVersion: 2, providers: [] }) }), { ok: false, reason: "schemaVersion must be 1" });
  const entry = { id: "a", label: "A", apiOrigin: "https://a.test", module: "a.mjs" };
  assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, module: "a.js" }]) }), { ok: false, reason: "providers[0].module must be a relative path ending in .mjs" });
  assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, label: "" }]) }), { ok: false, reason: "providers[0].label must be a non-empty string" });
  assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([entry, entry]) }), { ok: false, reason: "providers[1].id 'a' is declared twice" });
  for (const apiOrigin of ["http://a.test", "https://a.test/api", "not a url", undefined]) {
    assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, apiOrigin }]) }), { ok: false, reason: "providers[0].apiOrigin must be an https origin with no path" });
  }
  for (const maxFileBytes of [0, -1, 1.5, "100"]) {
    assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, maxFileBytes }]) }), { ok: false, reason: "providers[0].maxFileBytes must be a positive integer" });
  }
});

test("reservedPaths: parsed from the descriptor, carried on the built provider, and a malformed list refuses the file", () => {
  const entry = { id: "a", label: "A", apiOrigin: "https://a.test", module: "a.mjs" };
  const parsed = parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, reservedPaths: [".example-ci", "ci/hooks"] }]) });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.descriptors[0]?.reservedPaths, [".example-ci", "ci/hooks"]);
  const provider = buildLoadedSourceControlProvider({ loaded: { descriptor: parsed.descriptors[0]!, pluginId: "a", module: { create: () => ({}) as never } }, kit: {} as never });
  assert.deepEqual(provider.reservedPaths, [".example-ci", "ci/hooks"]);

  const noneDeclared = parseSourceControlProvidersFile({ raw: descriptorJson([entry]) });
  assert.ok(noneDeclared.ok);
  assert.equal("reservedPaths" in noneDeclared.descriptors[0]!, false);

  const reason = "providers[0].reservedPaths must be a list of at most 20 relative folder paths";
  for (const reservedPaths of ["x", [""], ["/abs"], ["a/../b"], ["./a"], [1], Array.from({ length: 21 }, (_, i) => `d${i}`)]) {
    assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, reservedPaths }]) }), { ok: false, reason });
  }
});

test("findReservedPath matches the folder itself or anything under it, case-insensitively, and nothing that merely shares a prefix", () => {
  assert.equal(findReservedPath({ folder: ".example-ci", reservedPaths: [".example-ci"] }), ".example-ci");
  assert.equal(findReservedPath({ folder: ".Example-ci/workflows", reservedPaths: [".example-ci"] }), ".example-ci");
  assert.equal(findReservedPath({ folder: ".example-ci-backup", reservedPaths: [".example-ci"] }), undefined);
  assert.equal(findReservedPath({ folder: "site/.example-ci", reservedPaths: [".example-ci"] }), undefined);
  assert.equal(findReservedPath({ folder: ".example-ci", reservedPaths: undefined }), undefined);
});

test("workflowPaths: parsed from the descriptor, carried on the built provider, and a malformed list refuses the file", () => {
  const entry = { id: "a", label: "A", apiOrigin: "https://a.test", module: "a.mjs" };
  const parsed = parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, workflowPaths: [".ci/pipelines"] }]) });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.descriptors[0]?.workflowPaths, [".ci/pipelines"]);
  const provider = buildLoadedSourceControlProvider({ loaded: { descriptor: parsed.descriptors[0]!, pluginId: "a", module: { create: () => ({}) as never } }, kit: {} as never });
  assert.deepEqual(provider.workflowPaths, [".ci/pipelines"]);

  const noneDeclared = parseSourceControlProvidersFile({ raw: descriptorJson([entry]) });
  assert.ok(noneDeclared.ok);
  assert.equal("workflowPaths" in noneDeclared.descriptors[0]!, false);

  const reason = "providers[0].workflowPaths must be a list of at most 20 relative folder paths";
  for (const workflowPaths of ["x", [""], ["/abs"], ["a/../b"], [1]]) {
    assert.deepEqual(parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, workflowPaths }]) }), { ok: false, reason });
  }
});


test("isUnderWorkflowPath matches exactly the declared directory, from the repository root, case-sensitively", () => {
  const exampleProvider = [".example-ci/workflows"];
  assert.equal(isUnderWorkflowPath({ filePath: ".example-ci/workflows/example-host-deploy.yml", workflowPaths: exampleProvider }), true);
  assert.equal(isUnderWorkflowPath({ filePath: "example-host.toml", workflowPaths: exampleProvider }), false);
  assert.equal(isUnderWorkflowPath({ filePath: ".example-ci/workflow/example-host-deploy.yml", workflowPaths: exampleProvider }), false, "singular 'workflow' is not the real directory Example Git reads");
  assert.equal(isUnderWorkflowPath({ filePath: "sub/.example-ci/workflows/example-host-deploy.yml", workflowPaths: exampleProvider }), false, "a nested .example-ci is not the repo-root one Example Git Actions reads");
  assert.equal(isUnderWorkflowPath({ filePath: ".Example-ci/workflows/example-host-deploy.yml", workflowPaths: exampleProvider }), false, "Example Git reads only the exact spelling");
  assert.equal(isUnderWorkflowPath({ filePath: ".example-ci/workflows/example-host-deploy.yml", workflowPaths: undefined }), false, "a host that declares none flags nothing");
});

test("a module whose validateTarget is not a function is refused", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const digest = await installPackage("fixture-git", {
      [SOURCE_CONTROL_PROVIDERS_FILENAME]: descriptorJson([{ id: "bad-validate", label: "Bad", apiOrigin: "https://a.test", module: "source-control/bad.mjs" }]),
      "source-control/bad.mjs": "export default { create() { return {}; }, validateTarget: 'no' };\n",
    });
    await markBundled(workspaceRoot, "fixture-git", digest);

    const registry = await loadSourceControlProviderRegistry({ workspaceId: WORKSPACE_ID }, { loadContributions: createTovuAgentPluginLifecycle({ layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }) }, { bundledSourceRoot: bundledAgentPluginsDir() }).loadPluginContributions });

    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.refusals, ["source-control provider 'bad-validate' from 'fixture-git' was not loaded: its module's validateTarget is not a function"]);
  });
});

test("pickSourceControlProviderForApi matches by API origin, falls back to a sole provider, and otherwise says why", () => {
  const exampleProvider = { apiOrigin: "https://api.example-ci.com" } as SourceControlProvider;
  const other = { apiOrigin: "https://git.example.test" } as SourceControlProvider;
  assert.deepEqual(pickSourceControlProviderForApi({ providers: [exampleProvider, other], baseUrl: "https://api.example-ci.com/repos" }), { ok: true, provider: exampleProvider });
  assert.deepEqual(pickSourceControlProviderForApi({ providers: [other], baseUrl: "https://self-hosted.test/api" }), { ok: true, provider: other });
  assert.deepEqual(pickSourceControlProviderForApi({ providers: [exampleProvider, other], baseUrl: "https://nope.test" }), { ok: false, message: "No enabled Agent Plugin provides source control for https://nope.test." });
  assert.deepEqual(pickSourceControlProviderForApi({ providers: [], baseUrl: "https://nope.test" }, { noProviderMessage: "custom why" }), { ok: false, message: "custom why" });
  assert.equal(
    noSourceControlProviderMessage({ registry: {} }),
    "No enabled Agent Plugin provides source control, and no installed one declares it. Open the admin's Add-Ons > Agent Plugins screen to install or turn on a plugin that provides it.",
  );
});

test("provider guidance selects only the requested disabled host and deduplicates shared plugin names", () => {
  const registry = { switchedOff: new Map([
    ['alpha', 'shared-git'], ['beta', 'shared-git'], ['gamma', 'other-git'],
  ]) };
  assert.equal(noSourceControlProviderMessage({ registry }, { providerId: 'missing' }),
    "No enabled Agent Plugin provides 'missing' source control, and no installed one declares it. Open the admin's Add-Ons > Agent Plugins screen to install or turn on a plugin that provides it.");
  assert.equal(noSourceControlProviderMessage({ registry }, { providerId: 'beta' }),
    "No enabled Agent Plugin provides 'beta' source control: the 'shared-git' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'shared-git'.");
  assert.equal(noSourceControlProviderMessage({ registry }),
    "No enabled Agent Plugin provides source control: the 'shared-git' or 'other-git' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'shared-git' or 'other-git'.");
});

test("provider descriptors preserve credential forms and translations and reject malformed extensions", () => {
  const entry = { id: 'fixture-git', label: 'Fixture Git', apiOrigin: 'https://git.fixture.test', module: 'fixture.mjs' };
  const credential = { tokenField: 'token', fields: [{ name: 'token', label: 'Access token', required: true, secret: true }] };
  const i18n = { fr: { 'Fixture Git': 'Git de test' } };
  const parsed = parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, credential, i18n }]) });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) assert.fail('valid provider extensions must parse');
  assert.equal(parsed.descriptors.length, 1);
  assert.deepEqual(parsed.descriptors[0]?.credential, credential);
  assert.deepEqual(parsed.descriptors[0]?.i18n, i18n);
  const badCredential = parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, credential: 'not-an-object' }]) });
  assert.equal(badCredential.ok, false);
  if (badCredential.ok) assert.fail('malformed credential form must refuse');
  assert.match(badCredential.reason, /^providers\[0\]\.credential /);
  const badTranslation = parseSourceControlProvidersFile({ raw: descriptorJson([{ ...entry, i18n: 'not-an-object' }]) });
  assert.equal(badTranslation.ok, false);
  if (badTranslation.ok) assert.fail('malformed translations must refuse');
  assert.equal(badTranslation.reason, 'providers[0].i18n must map locales to translations');
});


test("provider builders load the requested workspace, forward HTTP, select by origin and preserve refusals", async () => {
  const httpClient = { send: async () => { throw new Error("unexpected network call"); } };
  const loaded: LoadedSourceControlProvider[] = ["alpha", "beta"].map((id) => ({
    pluginId: `plugin-${id}`,
    descriptor: { id, label: id, apiOrigin: `https://${id}.test`, module: "provider.mjs" },
    module: { create: ({ kit }) => {
      assert.equal(kit.httpClient, httpClient);
      return { readAccountLabel: async (token: string) => `${id}:${token}` } as never;
    } },
  }));
  const refusals = ["plugin-gamma refused"];
  const registry: SourceControlProviderRegistry = { list: () => loaded, get: ({ providerId: id }) => loaded.find((p) => p.descriptor.id === id), refusals };
  const load = async ({ workspaceId }: { workspaceId: string }) => { assert.equal(workspaceId, WORKSPACE_ID); return registry; };
  const built = await buildSourceControlProviders({ load, workspaceId: WORKSPACE_ID, httpClient });
  assert.deepEqual(built.providers.map((p) => p.id), ["alpha", "beta"]);
  assert.deepEqual(await Promise.all(built.providers.map((p) => p.readAccountLabel("secret"))), ["alpha:secret", "beta:secret"]);
  assert.deepEqual(built.refusals, refusals);
  const selected = await buildSourceControlProviderForApi({ load, workspaceId: WORKSPACE_ID, httpClient, baseUrl: "https://beta.test/repos" });
  assert.equal(selected.ok, true);
  assert.equal(selected.ok ? await selected.provider.readAccountLabel("selected") : null, "beta:selected");
  assert.deepEqual(await buildSourceControlProviderForApi({ load, workspaceId: WORKSPACE_ID, httpClient, baseUrl: "https://missing.test" }), {
    ok: false, message: "No enabled Agent Plugin provides source control for https://missing.test.", refusals,
  });
  const empty = async () => ({ ...registry, list: () => [], switchedOff: new Map([["alpha", "plugin-alpha"]]) });
  assert.deepEqual(await buildSourceControlProviderForApi({ load: empty, workspaceId: WORKSPACE_ID, httpClient, baseUrl: "https://alpha.test" }), {
    ok: false, message: "No enabled Agent Plugin provides source control: the 'plugin-alpha' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'plugin-alpha'.", refusals,
  });
});

test('bundled sources aggregate neutral providers in source order and refuse every duplicate claimant', async () => {
  const { loadBundledSourceControlProviderRegistry } = await import('../provider-registry.js');
  const { exampleRegistry } = await import('./fixtures/example-provider.js');
  const a = exampleRegistry({ ids: ['example-a', 'example-shared'] });
  const b = exampleRegistry({ ids: ['example-b', 'example-shared'] });
  const requests: unknown[] = [];
  const registry = await loadBundledSourceControlProviderRegistry({ sourceRoot: '/product/content/agent-plugins' }, {
    sources: required => { requests.push(required); return [{ pluginId: 'a', packageRoot: '/product/a' }, { pluginId: 'b', packageRoot: '/product/b' }]; },
    load: async plugin => ({ ...(plugin.pluginId === 'a' ? a : b), refusals: plugin.pluginId === 'a' ? ['example-invalid: malformed declaration'] : [] }),
  });
  assert.deepEqual(requests, [{ sourceRoot: '/product/content/agent-plugins', filename: SOURCE_CONTROL_PROVIDERS_FILENAME }]);
  assert.deepEqual(registry.list().map(provider => provider.descriptor.id), ['example-a', 'example-b']);
  assert.equal(registry.get({ providerId: 'example-shared' }), undefined);
  assert.equal(registry.get({ providerId: 'example-b' })?.descriptor.id, 'example-b');
  assert.deepEqual(registry.refusals, ['example-invalid: malformed declaration', "source-control provider 'example-shared' was not loaded: declared more than once"]);
});

test('missing bundled sources and empty payloads never prevent boot or load executable code', async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { logs.push(args); });
  const { loadBundledSourceControlProviderRegistry } = await import('../provider-registry.js');
  const missing = await loadBundledSourceControlProviderRegistry({ sourceRoot: '/missing/product/root' });
  assert.deepEqual(missing.list(), []);
  assert.equal(missing.get({ providerId: 'example-git' }), undefined);
  assert.deepEqual(missing.refusals, ['bundled source-control provider sources could not be read']);
  logs.length = 0;
  const failed = await loadBundledSourceControlProviderRegistry({ sourceRoot: '/product/root' }, {
    sources: () => { throw new Error('boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET'); },
  });
  assert.deepEqual(failed.refusals, missing.refusals);
  assert.equal(logs.length, 1);
  const log = logs[0]?.join(' ') ?? '';
  assert.match(log, /source-control provider sources could not be read/);
  assert.match(log, /boom/);
  assert.match(log, /provider-registry\.unit\.test\.ts/);
  assert.doesNotMatch(log, /SECRETSECRETSECRETSECRET/);
  let loads = 0;
  const empty = await loadBundledSourceControlProviderRegistry({ sourceRoot: '/product/root' }, {
    sources: () => [], load: async () => { loads++; throw new Error('an empty payload executes no code'); },
  });
  assert.deepEqual(empty.list(), []);
  assert.deepEqual(empty.refusals, []);
  assert.equal(loads, 0);
});

test('a rejected package load refuses only that package and never logs exception details', async () => {
  const { loadBundledSourceControlProviderRegistry } = await import('../provider-registry.js');
  const { exampleRegistry } = await import('./fixtures/example-provider.js');
  const requested: string[] = [];
  const registry = await loadBundledSourceControlProviderRegistry({ sourceRoot: '/product/root' }, {
    sources: () => ['unreadable', 'healthy', 'missing-module'].map(pluginId => ({ pluginId, packageRoot: `/product/${pluginId}` })),
    load: async plugin => {
      requested.push(plugin.pluginId);
      if (plugin.pluginId !== 'healthy') throw new Error('/private/token=do-not-log\nforged log entry');
      return exampleRegistry({ probe: false, ids: ['example-healthy'] });
    },
  });
  assert.deepEqual(requested, ['unreadable', 'healthy', 'missing-module']);
  assert.deepEqual(registry.list().map(provider => provider.descriptor.id), ['example-healthy']);
  assert.equal(registry.get({ providerId: 'example-healthy' })?.pluginId, 'example-healthy');
  assert.deepEqual(registry.refusals, [
    "source-control provider package 'unreadable' was not loaded: package could not be read or imported",
    "source-control provider package 'missing-module' was not loaded: package could not be read or imported",
  ]);
  assert.doesNotMatch(JSON.stringify(registry.refusals), /do-not-log|private|forged/);
});

test('bundled malformed data drops only its package, while valid sources remain available', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { loadBundledSourceControlProviderRegistry } = await import('../provider-registry.js');
  const sourceRoot = await mkdtemp(path.join(tmpdir(), 'tovu-bundled-source-control-'));
  try {
    for (const name of ['example-good', 'example-bad', 'example-missing', 'example-not-package']) await mkdir(path.join(sourceRoot, name));
    for (const name of ['example-good', 'example-bad', 'example-missing']) await writeFile(path.join(sourceRoot, name, 'plugin.json'), '{}');
    await writeFile(path.join(sourceRoot, 'example-bad', SOURCE_CONTROL_PROVIDERS_FILENAME), '{broken');
    await writeFile(path.join(sourceRoot, 'example-not-package', SOURCE_CONTROL_PROVIDERS_FILENAME), '{broken');
    await writeFile(path.join(sourceRoot, 'example-good', SOURCE_CONTROL_PROVIDERS_FILENAME), descriptorJson([{ id: 'example-git', label: 'Example Git', apiOrigin: 'https://git.example.test', module: 'provider.mjs' }]));
    await writeFile(path.join(sourceRoot, 'example-good', 'provider.mjs'), FIXTURE_MODULE);
    const registry = await loadBundledSourceControlProviderRegistry({ sourceRoot });
    assert.deepEqual(registry.list().map(provider => provider.descriptor.id), ['example-git']);
    assert.equal(registry.refusals.length, 1);
    assert.match(registry.refusals[0]!, /example-bad/);
  } finally { await forceRemove(sourceRoot); }
});
