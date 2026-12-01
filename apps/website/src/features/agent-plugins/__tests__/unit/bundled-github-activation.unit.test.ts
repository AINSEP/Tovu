// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../activation-effects.js";
const { readAgentPluginActivations, recordBundledAgentPluginIfAbsent, setAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { forceRemove } from "../fixtures/force-remove.js";
import { selectedPluginSourceRoot } from "../fixtures/bundled-source-root.js";

import { resolveAgentPluginLayout } from "../../layout.js";
import { seedBundledAgentPlugins } from "../../lifecycle.js";
import { createTovuAgentPluginLifecycle } from "../../lifecycle.js";
import { loadSourceControlProviderRegistry } from "#src/features/source-control/provider-registry";
import { buildSourceControlProvider, buildSourceControlProviders } from "#src/features/source-control/provider-registry";

/**
 * @file The bundled `github` plugin hosts the only git-host provider (site commit, write-files, site
 * backup, the Source Control form's account-name probe). Those paths predate the plugin, so an
 * existing site must keep them after upgrade with no user action: the seeder's own untouched
 * disabled record is switched on at boot, and an operator's own "off" is kept — with a refusal that
 * says exactly where to switch it back on.
 */

// github ships as `@jini-ai/agent-plugins/github` (D-W5): seed a bundled root holding just it.
const BUNDLED_SOURCE = await selectedPluginSourceRoot({ pluginIds: ["github"] });
after(() => BUNDLED_SOURCE.dispose());
const CONTENT_ROOT = BUNDLED_SOURCE.root;
const WORKSPACE_ID = "workspace-local";

// Stateless refusal port shared by the enable/disable cases; no request can reach the network.
const offlineHttpClient = { send: async () => { throw new Error("no network in this test"); } };

/** Runs `fn` against a temp agent-plugins dir, restoring the env and removing the frozen tree after. */
async function withAgentPluginsDir<T>(fn: (layout: ReturnType<typeof resolveAgentPluginLayout>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-github-plugin-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn(resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR! }));
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

test("existing site: the seeder's own earlier DISABLED github record is switched on at boot, so commit and backup still work", async () => {
  await withAgentPluginsDir(async (layout) => {
    const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE_ID }).root;
    // What every workspace seeded before this change carries: the seeder's untouched disabled record.
    await recordBundledAgentPluginIfAbsent({ workspaceRoot, pluginId: "github" });
    assert.equal((await readAgentPluginActivations({ workspaceRoot: workspaceRoot })).plugins.github?.enabled, false);

    await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: CONTENT_ROOT });
    assert.equal((await readAgentPluginActivations({ workspaceRoot: workspaceRoot })).plugins.github?.enabled, true);

    // The exact resolution source_control_execute_commit makes.
    const commit = await buildSourceControlProvider({ load: ({ workspaceId }) => loadSourceControlProviderRegistry({ workspaceId }, { loadContributions: createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: CONTENT_ROOT }).loadPluginContributions }), workspaceId: WORKSPACE_ID, providerId: "github" });
    assert.equal(commit.ok, true, JSON.stringify(commit));
    assert.equal(typeof commit.provider.commitSite, "function");

    // The exact resolution site_backup_* makes.
    const backup = await buildSourceControlProviders({ load: ({ workspaceId }) => loadSourceControlProviderRegistry({ workspaceId }, { loadContributions: createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: CONTENT_ROOT }).loadPluginContributions }), workspaceId: WORKSPACE_ID, httpClient: offlineHttpClient });
    assert.deepEqual(backup.refusals, []);
    assert.deepEqual(backup.providers.map((provider) => provider.apiOrigin), ["https://api.github.com"]);
    assert.equal(typeof backup.providers[0]?.uploadBackupBlob, "function");
    assert.deepEqual(await backup.providers[0]!.planFileWrite({
      baseUrl: "https://api.github.com", authorization: "Bearer offline-token", owner: "octo", repo: "demo",
      branch: "main", files: [{ path: "page.html", content: "offline page" }],
    }), {
      ok: false, code: "network-unreachable",
      message: "GitHub could not be reached: the request failed before any response arrived (a network error or timeout).",
      logDetail: "Error",
    });
  });
});

test("fresh site: github seeds ENABLED with no user action", async () => {
  await withAgentPluginsDir(async (layout) => {
    await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: CONTENT_ROOT });
    assert.equal((await readAgentPluginActivations({ workspaceRoot: layout.forWorkspace({ workspaceId: WORKSPACE_ID }).root })).plugins.github?.enabled, true);
  });
});

test("an operator who switched github off stays off across boots, and a commit is refused with how to switch it back on", async () => {
  await withAgentPluginsDir(async (layout) => {
    await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: CONTENT_ROOT });
    const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE_ID }).root;
    await setAgentPluginActivation({ workspaceRoot, pluginId: "github", enabled: false, actor: "test:operator" });

    await seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE_ID, sourceRoot: CONTENT_ROOT });
    assert.equal((await readAgentPluginActivations({ workspaceRoot: workspaceRoot })).plugins.github?.enabled, false);

    const commit = await buildSourceControlProvider({ load: ({ workspaceId }) => loadSourceControlProviderRegistry({ workspaceId }, { loadContributions: createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: CONTENT_ROOT }).loadPluginContributions }), workspaceId: WORKSPACE_ID, providerId: "github" });
    assert.equal(commit.ok, false, JSON.stringify(commit));
    assert.equal(
      commit.message,
      "No enabled Agent Plugin provides 'github' source control: the 'github' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'github'.",
    );

    // What site_backup_* refuses with (NO_PROVIDER) when no host is left at all.
    const backup = await buildSourceControlProviders({ load: ({ workspaceId }) => loadSourceControlProviderRegistry({ workspaceId }, { loadContributions: createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: CONTENT_ROOT }).loadPluginContributions }), workspaceId: WORKSPACE_ID, httpClient: offlineHttpClient });
    assert.deepEqual(backup.providers, []);
    assert.equal(
      backup.noProviderMessage,
      "No enabled Agent Plugin provides source control: the 'github' Agent Plugin is switched off. To switch it back on, open the admin's Add-Ons > Agent Plugins screen and turn on 'github'.",
    );
  });
});

test("github-activation workspace fixture restores absent and existing overrides and removes trees after callback failure", async (t) => {
  const originalEnv = process.env;
  process.env = { ...originalEnv };
  t.after(() => { process.env = originalEnv; });
  delete process.env.TOVU_AGENT_PLUGINS_DIR;
  let completedRoot = "";
  const result = await withAgentPluginsDir(async (layout) => {
    completedRoot = layout.root;
    assert.equal(process.env.TOVU_AGENT_PLUGINS_DIR, completedRoot);
    return "callback-result";
  });
  assert.equal(result, "callback-result");
  assert.equal(Object.hasOwn(process.env, "TOVU_AGENT_PLUGINS_DIR"), false);
  await assert.rejects(stat(completedRoot), { code: "ENOENT" });

  process.env.TOVU_AGENT_PLUGINS_DIR = "/previous-agent-plugins-root";
  let failedRoot = "";
  const failure = new Error("fixture callback failed");
  await assert.rejects(withAgentPluginsDir(async (layout) => {
    failedRoot = layout.root;
    assert.equal(process.env.TOVU_AGENT_PLUGINS_DIR, failedRoot);
    throw failure;
  }), failure);
  assert.equal(process.env.TOVU_AGENT_PLUGINS_DIR, "/previous-agent-plugins-root");
  await assert.rejects(stat(failedRoot), { code: "ENOENT" });
});
