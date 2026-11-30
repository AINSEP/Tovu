import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { AgentPluginNotReadyError } from "@jini-ai/agent-plugins/site/soon-lock";
import { createTovuAgentPluginLifecycle } from "#src/features/agent-plugins/lifecycle";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";
import { AgentPluginLinkedError } from "#src/features/agent-plugins/provider-plugin-link";
import { composeAgentPluginConnectServices, composePluginProviderFaces } from "../agent-plugin-service-ports.js";

async function installedFaces({ t }: { t: TestContext }, _options: Record<string, never> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-face-ports-"));
  t.after(() => forceRemove(root));
  const layout = resolveAgentPluginLayout({ siteDir: root }, { env: {} });
  const lifecycle = createTovuAgentPluginLifecycle({ layout });
  const definitions = [
    { id: "notes-a", name: "Notes A", maturity: "soon", providerPlugin: "analytics-owner" },
    { id: "notes-b", name: "Notes B", maturity: "untested", providerPlugin: "analytics-owner" },
    { id: "standalone", name: "Standalone", maturity: "untested" },
  ];
  for (const definition of definitions) {
    const sourceDir = path.join(root, "sources", definition.id);
    await mkdir(path.join(sourceDir, "skills", definition.id), { recursive: true });
    await writeFile(path.join(sourceDir, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: definition.id, version: "1.0.0",
      extensions: { jini: { displayName: definition.name, maturity: definition.maturity, providerPlugin: definition.providerPlugin } },
    }));
    await writeFile(path.join(sourceDir, "skills", definition.id, "SKILL.md"), `---\nname: ${definition.id}\ndescription: Take notes.\n---\nWrite notes.`);
    const archive = await lifecycle.packAgentPluginDirectory({ sourceDir });
    await lifecycle.installAgentPlugin({ archive: archive.bytes, expectedSha256: archive.sha256,
      archiveReader: lifecycle.createBundledSourceArchiveReader(), layout, workspaceId: "site-a" });
  }
  return { workspaceRoot: layout.forWorkspace({ workspaceId: "site-a" }).root,
    emptyRoot: layout.forWorkspace({ workspaceId: "site-b" }).root };
}

test("provider-face refusals preserve the real switch and classify only the host's linked error", () => {
  const faces = composePluginProviderFaces({ workspaceRoot: () => assert.fail("error descriptions do not read plugin files") });
  const error = faces.describeLinkedFace({ pluginId: "metrics", providerPluginId: "analytics-metrics" });
  assert.ok(error instanceof AgentPluginLinkedError);
  assert.equal(error.code, "AGENT_PLUGIN_LINKED");
  assert.equal(error.providerPluginId, "analytics-metrics");
  assert.equal(error.message, "'metrics' is part of the 'analytics-metrics' plugin and turns on and off with it. " +
    "Switch 'analytics-metrics' instead: Add-Ons → Plugins, or plugins_set_enabled with family 'site-runtime' and pluginId 'analytics-metrics'.");
  assert.equal(faces.describeLinkedError({ error }), error);
  assert.equal(faces.describeLinkedError({ error: new Error(error.message) }), undefined);
  assert.equal(faces.describeLinkedError({ error: { code: "AGENT_PLUGIN_LINKED", message: error.message } }), undefined);
});

test("an unwired connection composition exposes no OAuth or API sign-in service and no credential cards", async () => {
  const services = composeAgentPluginConnectServices({ httpClient: {
    send: async () => assert.fail("listing absent credential cards must not make HTTP requests"),
  } });
  assert.equal(services.externalMcpOAuth, undefined);
  assert.equal(services.apiConnections, undefined);
  assert.deepEqual(await services.credentials.loadSafe({ workspaceId: "site-a" }), []);
});

test("provider-face queries include every linked face, exclude unrelated plugins and read the current workspace", async t => {
  const fixture = await installedFaces({ t });
  let root = fixture.workspaceRoot;
  const faces = composePluginProviderFaces({ workspaceRoot: () => root });
  assert.ok(faces.affectedPluginIds);
  assert.equal(await faces.linkedProvider({ pluginId: "notes-a" }), "analytics-owner");
  assert.equal(await faces.linkedProvider({ pluginId: "standalone" }), undefined);
  assert.deepEqual([...await faces.affectedPluginIds({ pluginId: "analytics-owner" })].sort(), ["analytics-owner", "notes-a", "notes-b"]);
  assert.deepEqual(await faces.affectedPluginIds({ pluginId: "notes-a" }), ["notes-a"]);
  root = fixture.emptyRoot;
  assert.equal(await faces.linkedProvider({ pluginId: "notes-a" }), undefined);
  assert.deepEqual(await faces.affectedPluginIds({ pluginId: "analytics-owner" }), ["analytics-owner"]);
});

test("provider-face readiness describes a Soon package by name and leaves untested or missing packages unblocked", async t => {
  const fixture = await installedFaces({ t });
  const faces = composePluginProviderFaces({ workspaceRoot: () => fixture.workspaceRoot });
  assert.ok(faces.describeNotReady);
  const error = await faces.describeNotReady({ pluginId: "notes-a" });
  assert.ok(error instanceof AgentPluginNotReadyError);
  assert.equal(error.code, "AGENT_PLUGIN_NOT_READY");
  assert.equal(error.message, "Notes A isn't ready yet, so it can't be turned on. You can still view its files.");
  assert.equal(await faces.describeNotReady({ pluginId: "notes-b" }), undefined);
  assert.equal(await faces.describeNotReady({ pluginId: "missing-plugin" }), undefined);
});
