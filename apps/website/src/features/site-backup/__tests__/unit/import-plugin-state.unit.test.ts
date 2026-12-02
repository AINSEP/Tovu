import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createTovuAgentPluginLifecycle } from "../../../agent-plugins/lifecycle.js";
import { resolveAgentPluginLayout } from "../../../agent-plugins/layout.js";
import { readTemplate } from "../../../../platform/site-dir/read-template.js";
import { restoreImportedPluginState, type FindSoonAgentPlugin } from "../../import-plugin-state.js";

function pluginSources({ root, marker }: { root: string; marker: string }, _optional: Record<string, never> = {}): void {
  const packageRoot = path.join(root, "demo");
  mkdirSync(path.join(packageRoot, "skills", "demo"), { recursive: true });
  writeFileSync(path.join(packageRoot, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
    name: "demo", version: "1.0.0", description: "Import source fixture",
  }));
  writeFileSync(path.join(packageRoot, "skills", "demo", "SKILL.md"), "Fixture skill");
  writeFileSync(path.join(packageRoot, "server.mjs"), marker);
}

function fixture({ t }: { t: TestContext }, _optional: Record<string, never> = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "tovu-import-plugin-source-"));
  const previous = process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
    else process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = previous;
    // Installed plugin packages are frozen read-only (0o555/0o444); a non-root runner cannot remove
    // them until the tree is writable again (root ignores the modes, so this only fails in CI).
    for (const entry of readdirSync(base, { recursive: true }) as string[]) chmodSync(path.join(base, entry), 0o700);
    rmSync(base, { recursive: true, force: true });
  });
  const defaultSource = path.join(base, "default"), explicitSource = path.join(base, "explicit");
  // The same id in both bundles makes ignoring sourceRoot observable in the installed bytes.
  pluginSources({ root: defaultSource, marker: "export const source = 'default';" });
  pluginSources({ root: explicitSource, marker: "export const source = 'explicit';" });
  process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = defaultSource;
  const root = path.join(base, "stage"), dir = path.join(base, "site");
  mkdirSync(root);
  mkdirSync(dir);
  const layout = resolveAgentPluginLayout({ siteDir: dir }, { env: {} });
  return { root, dir, layout, defaultSource, explicitSource };
}

for (const source of ["default", "explicit"] as const) {
  test(`plugin restore seeds ${source} host sources and carries activation onto that local code`, async t => {
    const h = fixture({ t });
    const calls: { workspaceRoot: string; pluginId: string; installedIds: string[] }[] = [];
    const findSoonAgentPlugin: FindSoonAgentPlugin = async ({ catalog, workspaceRoot, pluginId }) => {
      calls.push({ workspaceRoot, pluginId, installedIds: (await catalog.list({ workspaceRoot })).map(plugin => plugin.pluginId) });
      return undefined;
    };
    const workspaceId = readTemplate({ templateId: "starter" }).seed.workspace.id;
    const workspaceRoot = h.layout.forWorkspace({ workspaceId }).root;
    const state = {
      plugins: [{ kind: "agent", id: "demo", digest: "0".repeat(64), enabled: true }],
      trustedPlugins: [], modified: [], keptOff: ["agent-plugins/demo"],
    };
    const placed = await restoreImportedPluginState({ ...h, state, files: [], findSoonAgentPlugin },
      source === "explicit" ? { sourceRoot: h.explicitSource } : {});

    assert.deepEqual([...placed], []);
    assert.deepEqual(calls, [{ workspaceRoot, pluginId: "demo", installedIds: ["demo"] }]);
    const lifecycle = createTovuAgentPluginLifecycle({ layout: h.layout }, {
      bundledSourceRoot: source === "explicit" ? h.explicitSource : h.defaultSource,
    });
    const installed = await lifecycle.listInstalledPlugins({ workspaceRoot });
    assert.deepEqual(installed.map(plugin => plugin.pluginId), ["demo"]);
    const plugin = installed.find(plugin => plugin.pluginId === "demo");
    assert.ok(plugin);
    assert.equal(readFileSync(path.join(plugin.packageRoot, "server.mjs"), "utf8"),
      source === "explicit" ? "export const source = 'explicit';" : "export const source = 'default';");
    assert.equal((await lifecycle.resolveAgentPluginActivation({ workspaceRoot, pluginId: "demo" })).verdict, "active");
    const activation = (await lifecycle.readAgentPluginActivations({ workspaceRoot })).plugins.demo;
    assert.deepEqual([activation?.enabled, activation?.updatedBy], [true, "system:import"]);
    assert.deepEqual(JSON.parse(readFileSync(path.join(h.root, ".archive-state.json"), "utf8")), { ...state, keptOff: [] });
    assert.deepEqual(state.keptOff, ["agent-plugins/demo"]);
  });
}
