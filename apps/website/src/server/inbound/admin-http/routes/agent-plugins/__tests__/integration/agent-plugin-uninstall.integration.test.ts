import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import express from "express";
import { createNoopTracker } from "@jini-ai/observability";

import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { registerAuthRoutes, requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { agentPluginActivations } from "#src/features/agent-plugins/activation-effects";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { installAgentPlugin, listInstalledPlugins, type AgentPluginArchiveReaderPort } from "#src/features/agent-plugins/lifecycle";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";
import { registerAgentPluginsListRoute } from "#src/server/runtime/composition/modules/agent-plugins-routes";
import { registerAgentPluginUninstallRoute } from "#src/server/runtime/composition/modules/agent-plugin-uninstall-route";
import type { AgentPluginsRouteDeps } from "../../deps.js";

/**
 * @file `DELETE /api/admin/v1/workspaces/:workspaceId/agent-plugins/:pluginId`, over real installs
 * under a temporary `TOVU_AGENT_PLUGINS_DIR`: a built-in plugin is refused and keeps its files, a
 * plugin the user added is removed, and the list reports which is which through `origin`.
 */

const WORKSPACE = "workspace-local";

function oneSkillReader(pluginId: string): AgentPluginArchiveReaderPort {
  const files = {
    "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" }),
    [`skills/${pluginId}/SKILL.md`]: `---\nname: ${pluginId}\n---\n# ${pluginId}\nSkill body.`,
  };
  return {
    async *entries() {
      for (const [entryPath, content] of Object.entries(files)) {
        const bytes = Buffer.from(content, "utf8");
        yield { kind: "file" as const, entryPath, declaredSize: bytes.byteLength, executable: false, async *openReadStream() { yield bytes; } };
      }
    },
  };
}

function layout() {
  const siteDir = process.env.TOVU_AGENT_PLUGINS_DIR;
  assert.ok(siteDir, "boot() selects the temporary site first");
  return resolveAgentPluginLayout({ siteDir });
}

function workspaceRoot(): string {
  return layout().forWorkspace({ workspaceId: WORKSPACE }).root;
}

async function install(pluginId: string): Promise<void> {
  const archive = new Uint8Array(Buffer.from(`uninstall-${pluginId}`));
  await installAgentPlugin({
    archive,
    expectedSha256: createHash("sha256").update(archive).digest("hex"),
    archiveReader: oneSkillReader(pluginId),
    layout: layout(),
    workspaceId: WORKSPACE,
  });
}

async function installBuiltIn(pluginId: string): Promise<void> {
  await install(pluginId);
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot: workspaceRoot(), pluginId, enabled: true, actor: "system:seed" }, { origin: "bundled" });
}

async function installedIds(): Promise<string[]> {
  return (await listInstalledPlugins({ workspaceRoot: workspaceRoot() })).map((plugin) => plugin.pluginId).sort();
}

/** A file standing in for what a plugin keeps beside its packages (its memory notes). */
async function writeKeptNote(pluginId: string): Promise<string> {
  const root = layout().forWorkspace({ workspaceId: WORKSPACE }).pluginRootDir({ pluginId });
  const note = path.join(root, "kept-note.md");
  await mkdir(root, { recursive: true });
  await writeFile(note, "remember this");
  return note;
}

const exists = (file: string) => access(file).then(() => true, () => false);

async function boot(t: TestContext, { operatorTools = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-uninstall-test-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  });
  const baseDeps = createRouteDeps();
  const deps: AgentPluginsRouteDeps = testSiteLayoutContext({
    tracker: createNoopTracker({}),
    agentPluginLayout: layout(),
    workspaceId: baseDeps.workspaceId,
    authorize: baseDeps.authorize,
    clock: baseDeps.clock,
    externalMcpServerRepo: baseDeps.externalMcpServerRepo,
    siteAssistantSecretSealer: baseDeps.siteAssistantSecretSealer,
    siteAssistantSecretKeyring: baseDeps.siteAssistantSecretKeyring,
  });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps: baseDeps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(baseDeps));
  registerAgentPluginsListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAgentPluginUninstallRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  if (operatorTools) {
    const { errors } = createRouteIncidentReporter();
    createAssistantByokModule({ routeDeps: { ...baseDeps, agentPluginLayout: deps.agentPluginLayout, mcp: deps.mcp }, reporter: errors.reporter })
      .registerAdminToolCallRoute({ app, errors });
  }
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const collection = `${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/agent-plugins`;
  return {
    list: async () => {
      const response = await fetch(collection, { headers: { cookie } });
      return (await response.json()) as { agentPlugins: Array<{ pluginId: string; origin: string }> };
    },
    uninstall: (pluginId: string, body: unknown = {}) => fetch(`${collection}/${pluginId}`, {
      method: "DELETE", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    invokeUninstall: ({ pluginId, deleteMemory }: { pluginId: string; deleteMemory: boolean }) =>
      fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE}/tools/call`, {
        method: "POST", headers: { cookie, origin: baseUrl, "content-type": "application/json" },
        body: JSON.stringify({ toolId: "plugins_uninstall", input: { family: "agent-plugin", pluginId, deleteMemory } }),
      }),
  };
}

test("the list marks a plugin Tovu ships as bundled and one the user added as operator-installed", async (t) => {
  const api = await boot(t);
  await installBuiltIn("shipped-plugin");
  await install("added-plugin");

  const origins = Object.fromEntries((await api.list()).agentPlugins.map((row) => [row.pluginId, row.origin]));

  assert.deepEqual(origins, { "shipped-plugin": "bundled", "added-plugin": "operator-installed" });
});

test("a built-in plugin is refused and keeps its files", async (t) => {
  const api = await boot(t);
  await installBuiltIn("shipped-plugin");

  const response = await api.uninstall("shipped-plugin", { deleteMemory: true });

  assert.equal(response.status, 409);
  assert.equal(((await response.json()) as { code: string }).code, "AGENT_PLUGIN_NOT_UNINSTALLABLE");
  assert.deepEqual(await installedIds(), ["shipped-plugin"]);
});

test("a plugin the user added is removed; what it kept stays unless deletion is asked for", async (t) => {
  const api = await boot(t);
  await install("added-plugin");
  await install("forgotten-plugin");
  const kept = await writeKeptNote("added-plugin");
  const forgotten = await writeKeptNote("forgotten-plugin");

  const response = await api.uninstall("added-plugin");
  const withMemory = await api.uninstall("forgotten-plugin", { deleteMemory: true });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { uninstalled: boolean; pluginId: string; memoryDeleted: boolean; restartRequired: boolean };
  assert.deepEqual([body.uninstalled, body.pluginId, body.memoryDeleted, body.restartRequired], [true, "added-plugin", false, true]);
  assert.equal(withMemory.status, 200);
  assert.deepEqual(await installedIds(), []);
  assert.equal(await exists(kept), true);
  assert.equal(await exists(forgotten), false);
  assert.deepEqual((await api.list()).agentPlugins, []);
});

test("an id that is not installed is a 404", async (t) => {
  const api = await boot(t);

  const response = await api.uninstall("never-installed");

  assert.equal(response.status, 404);
  assert.equal(((await response.json()) as { code: string }).code, "AGENT_PLUGIN_NOT_FOUND");
});

test("the operator tool transport preserves the uninstall refusal and memory choice", async (t) => {
  const api = await boot(t, { operatorTools: true });
  await installBuiltIn("shipped-plugin");
  await install("added-plugin");
  const note = await writeKeptNote("added-plugin");

  const direct = await api.uninstall("shipped-plugin", { deleteMemory: true });
  const refused = await api.invokeUninstall({ pluginId: "shipped-plugin", deleteMemory: true });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), await direct.json());

  const removed = await api.invokeUninstall({ pluginId: "added-plugin", deleteMemory: true });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).memoryDeleted, true);
  assert.equal(await exists(note), false);
  assert.deepEqual(await installedIds(), ["shipped-plugin"]);
});
