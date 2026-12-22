import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { readTemplate } from "#src/platform/site-dir/index";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { HOST_SOON_AGENT_PLUGINS } from "../../bundled-catalog.js";
import { createTovuAgentPluginLifecycle, explicitRootAgentPluginActivations } from "../../lifecycle.js";
import { resolveAgentPluginLayout } from "../../layout.js";
import { setAgentPluginEnabled } from "../../set-enabled.js";
import { loadAgentPluginSearchCandidates } from "../../tool-registrations.js";
import { readHostPluginMaturity } from "@jini-ai/agent-plugins/site/soon-lock";
import { restoreImportedPluginState } from "../../../site-backup/import-plugin-state.js";
import { forceRemove } from "../fixtures/force-remove.js";
import { composePluginProviderFaces } from "#src/server/runtime/composition/agent-plugin-service-ports";
import { AgentPluginLinkedError } from "../../provider-plugin-link.js";

/**
 * @file "Soon" is only a label (owner's no-gates rule): a Soon plugin turns on like any other, follows
 * its provider's switch, survives a backup import and is left alone at boot; the list still says Soon.
 * Driven against a real temp agent-plugins root.
 */

const WORKSPACE = "workspace-local";

type Fixture = { pluginId?: string; displayName?: string; maturity?: "untested" | "soon"; providerPlugin?: string };

/** A plugin manifest carrying Tovu's metadata under Jini's portable `extensions.jini` key. */
async function writePluginSource(dir: string, { pluginId = "notes", displayName = "Notes", maturity, providerPlugin }: Fixture = {}): Promise<void> {
  await mkdir(path.join(dir, "skills", pluginId), { recursive: true });
  await writeFile(path.join(dir, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0",
    description: "Keeps notes.", extensions: { jini: { displayName, ...(maturity ? { maturity } : {}), ...(providerPlugin ? { providerPlugin } : {}) } } }));
  await writeFile(path.join(dir, "skills", pluginId, "SKILL.md"), `---\nname: ${pluginId}\ndescription: Take notes.\n---\nWrite things down.`);
}

async function installed(t: TestContext, fixture: Fixture = {}) {
  const pluginId = fixture.pluginId ?? "notes";
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-soon-lock-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR; else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  });
  const layout = resolveAgentPluginLayout({ siteDir: process.cwd() }, { env: { TOVU_AGENT_PLUGINS_DIR: dir } });
  const lifecycle = createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: bundledAgentPluginsDir() });
  const source = path.join(dir, "source", pluginId);
  await writePluginSource(source, fixture);
  const packed = await lifecycle.packAgentPluginDirectory({ sourceDir: source });
  await lifecycle.installAgentPlugin({ archive: packed.bytes, expectedSha256: packed.sha256, archiveReader: lifecycle.createBundledSourceArchiveReader(), layout, workspaceId: WORKSPACE });
  const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE }).root;
  await explicitRootAgentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: false, actor: "owner" });
  const isActive = async () => (await explicitRootAgentPluginActivations.resolveAgentPluginActivation({ workspaceRoot, pluginId })).verdict === "active";
  return { layout, lifecycle, workspaceRoot, isActive };
}

test("composed provider faces discover linked plugins and preserve typed refusal identity", async t => {
  const { workspaceRoot } = await installed(t, { maturity: "soon", providerPlugin: "analytics-notes" });
  const faces = composePluginProviderFaces({ workspaceRoot: () => workspaceRoot });
  assert.equal(await faces.linkedProvider({ pluginId: "notes" }), "analytics-notes");
  assert.deepEqual(await faces.affectedPluginIds!({ pluginId: "analytics-notes" }), ["analytics-notes", "notes"]);
  assert.deepEqual(await faces.affectedPluginIds!({ pluginId: "unrelated" }), ["unrelated"]);
  const linked = faces.describeLinkedFace({ pluginId: "notes", providerPluginId: "analytics-notes" });
  assert.equal(linked instanceof AgentPluginLinkedError, true);
  assert.equal(linked.code, "AGENT_PLUGIN_LINKED");
  assert.equal(linked.providerPluginId, "analytics-notes");
  assert.equal(linked.message, "'notes' is part of the 'analytics-notes' plugin and turns on and off with it. Switch 'analytics-notes' instead: Add-Ons → Plugins, or plugins_set_enabled with family 'site-runtime' and pluginId 'analytics-notes'.");
  assert.equal(faces.describeLinkedError({ error: linked }), linked);
  assert.equal(faces.describeLinkedError({ error: new Error("unrelated") }), undefined);
  assert.equal(faces.describeNotReady, undefined);
});

test("the admin switch, plugins_set_enabled and connect defaults turn a Soon plugin on; an owner's off stays off", async t => {
  const { layout, lifecycle, isActive } = await installed(t, { maturity: "soon" });
  const change = (enabled: boolean) => setAgentPluginEnabled({ agentPluginLayout: layout, workspaceId: WORKSPACE, pluginId: "notes", enabled, actor: "owner" });
  assert.equal((await lifecycle.setAgentPluginEnabled({ workspaceId: WORKSPACE, pluginId: "notes", enabled: true, actor: "owner" })).enabled, true);
  assert.equal((await change(false)).enabled, false);
  assert.equal((await change(true)).enabled, true);
  assert.equal(await isActive(), true);
  assert.equal((await change(false)).enabled, false);
  // A sign-in's connect defaults take the conditional write, which never overrides the owner's off.
  const connected = await setAgentPluginEnabled({ agentPluginLayout: layout, workspaceId: WORKSPACE, pluginId: "notes", enabled: true, actor: "system:connect" }, { unlessOperatorDisabled: true });
  assert.equal(connected.enabled, false);
  assert.equal(await isActive(), false);
});

test("a Soon provider face is refused like any face: its provider's switch decides", async t => {
  const { layout, isActive } = await installed(t, { maturity: "soon", providerPlugin: "analytics-notes" });
  await assert.rejects(setAgentPluginEnabled({ agentPluginLayout: layout, workspaceId: WORKSPACE, pluginId: "notes", enabled: true, actor: "owner" }), AgentPluginLinkedError);
  assert.equal(await isActive(), false);
});

test("the provider-face mirror turns a Soon face on with its provider", async t => {
  const { workspaceRoot, isActive } = await installed(t, { maturity: "soon" });
  assert.equal(await explicitRootAgentPluginActivations.reconcileAgentPluginActivation({ workspaceRoot, pluginId: "notes", resolveEnabled: async () => true, actor: "system:provider-plugin" }), true);
  assert.equal(await isActive(), true);
});

test("an untested plugin is only a warning: it still switches on", async t => {
  const { layout, isActive } = await installed(t, { maturity: "untested" });
  assert.equal((await setAgentPluginEnabled({ agentPluginLayout: layout, workspaceId: WORKSPACE, pluginId: "notes", enabled: true, actor: "owner" })).enabled, true);
  assert.equal(await isActive(), true);
});

test("Tovu's host list marks the faces Jini ships without a flag as Soon; a manifest flag still wins", () => {
  for (const pluginId of HOST_SOON_AGENT_PLUGINS) assert.equal(readHostPluginMaturity({ manifest: {}, pluginId, hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }), "soon", "each host-listed plugin is Soon without a manifest flag");
  assert.equal(readHostPluginMaturity({ manifest: {}, pluginId: "github", hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }), undefined);
  assert.equal(readHostPluginMaturity({ manifest: { extensions: { jini: { maturity: "untested" } } }, pluginId: "github", hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }), "untested");
  assert.equal(readHostPluginMaturity({ manifest: { extensions: { jini: { maturity: "untested" } } }, pluginId: "posthog", hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }), "untested");
});

test("a host-listed plugin with no flag turns on, and the admin listing still shows it as Soon", async t => {
  const { layout } = await installed(t, { pluginId: "posthog", displayName: "PostHog" });
  assert.equal((await setAgentPluginEnabled({ agentPluginLayout: layout, workspaceId: WORKSPACE, pluginId: "posthog", enabled: true, actor: "owner" })).enabled, true);
  const candidates = await loadAgentPluginSearchCandidates({ workspaceId: WORKSPACE, agentPluginLayout: layout });
  assert.equal(candidates.find(candidate => candidate.pluginId === "posthog")?.maturity, "soon");
});

test("a backup import keeps a Soon plugin on when the exported site had it on, and off when it had it off", async t => {
  const siteDir = await mkdtemp(path.join(tmpdir(), "tovu-soon-import-"));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, "bundled");
  await writePluginSource(path.join(sourceRoot, "notes"), { maturity: "soon" });
  await writePluginSource(path.join(sourceRoot, "quiet"), { pluginId: "quiet", displayName: "Quiet", maturity: "soon" });
  const layout = resolveAgentPluginLayout({ siteDir }, { env: {} });
  const archived = (id: string, enabled: boolean) => ({ kind: "agent" as const, id, version: "1.0.0", digest: "0".repeat(64), enabled, shipped: true });
  const stage = path.join(siteDir, "stage");
  await mkdir(stage, { recursive: true });
  await restoreImportedPluginState({ root: stage, dir: siteDir, layout, files: [],
    state: { plugins: [archived("notes", true), archived("quiet", false)], trustedPlugins: [], modified: [] } }, { sourceRoot });
  const workspaceRoot = layout.forWorkspace({ workspaceId: readTemplate({ templateId: "starter" }).seed.workspace.id }).root;
  const verdict = async (pluginId: string) => (await explicitRootAgentPluginActivations.resolveAgentPluginActivation({ workspaceRoot, pluginId })).verdict;
  assert.equal(await verdict("notes"), "active");
  assert.equal(await verdict("quiet"), "inactive");
});

test("boot's seeding leaves every Soon plugin as the owner set it", async t => {
  const siteDir = await mkdtemp(path.join(tmpdir(), "tovu-soon-boot-"));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, "bundled");
  await writePluginSource(path.join(sourceRoot, "notes"), { maturity: "soon" });
  await writePluginSource(path.join(sourceRoot, "quiet"), { pluginId: "quiet", displayName: "Quiet", maturity: "soon" });
  const layout = resolveAgentPluginLayout({ siteDir }, { env: {} });
  const seed = () => createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: sourceRoot }).seedBundledAgentPlugins({ layout, workspaceId: WORKSPACE, sourceRoot });
  await seed();
  const workspaceRoot = layout.forWorkspace({ workspaceId: WORKSPACE }).root;
  await explicitRootAgentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: "notes", enabled: true, actor: "owner" });
  await explicitRootAgentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId: "quiet", enabled: false, actor: "owner" });
  await seed();
  const verdict = async (pluginId: string) => (await explicitRootAgentPluginActivations.resolveAgentPluginActivation({ workspaceRoot, pluginId })).verdict;
  assert.equal(await verdict("notes"), "active");
  assert.equal(await verdict("quiet"), "inactive");
});
