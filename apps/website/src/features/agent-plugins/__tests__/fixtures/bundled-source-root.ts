import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { projectBundledAgentPluginPolicy } from "../../../../../../../development/scripts/project-bundled-agent-plugin-policy.js";
import { projectBundledAgentPluginMcp } from "../../../../../../../development/scripts/project-bundled-agent-plugin-mcp.js";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";
import { RETIRED_BUNDLED_AGENT_PLUGINS, SELECTED_AGENT_PLUGIN_PACKAGES } from "../../bundled-catalog.js";
import { forceRemove } from "./force-remove.js";

/**
 * @file Bundled source roots for tests that seed REAL bundled bytes.
 *
 * Plugins moved to Jini (`@jini-ai/agent-plugins/<id>`, D-W1 onward) are no longer under
 * `content/agent-plugins/`. The build composes Tovu's own plugins plus each selected package
 * (`compose-bundled-agent-plugins.mjs`, which stages through npm); tests build the same set from
 * `agentPluginSourceDir`, so they need no npm and never pin a plugin to a folder it has left.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../../../..");

export interface DisposableSourceRoot {
  readonly root: string;
  readonly dispose: () => Promise<void>;
}

/** Skips a retired id, as production does: Tovu no longer ships it, so it has no source folder here. */
async function copyPlugins(root: string, pluginIds: Iterable<string>): Promise<void> {
  for (const pluginId of pluginIds) {
    if (RETIRED_BUNDLED_AGENT_PLUGINS.has(pluginId)) continue;
    const pluginDir = path.join(root, pluginId);
    await cp(agentPluginSourceDir({ pluginId }), pluginDir, { recursive: true });
    if (SELECTED_AGENT_PLUGIN_PACKAGES.has(pluginId)) {
      projectBundledAgentPluginMcp({ pluginDir });
      projectBundledAgentPluginPolicy({ repoRoot: REPO_ROOT, pluginDir, pluginId });
    }
  }
}

/** The whole shipped bundle (Tovu's own plugins plus every selected package) in a throwaway folder. */
export async function composedBundledSourceRoot(): Promise<DisposableSourceRoot> {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-composed-bundle-"));
  await cp(path.join(REPO_ROOT, "content", "agent-plugins"), root, { recursive: true });
  await copyPlugins(root, SELECTED_AGENT_PLUGIN_PACKAGES.keys());
  return { root, dispose: () => forceRemove(root) };
}

/** A source root holding only `pluginIds`, each from where Tovu takes it (its selected package, or its content folder). */
export async function selectedPluginSourceRoot({ pluginIds }: { readonly pluginIds: readonly string[] }): Promise<DisposableSourceRoot> {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-selected-plugins-"));
  await copyPlugins(root, pluginIds);
  return { root, dispose: () => forceRemove(root) };
}

/**
 * Every shipped plugin folder (Tovu's own plus each selected package), by plugin id, read in place:
 * for synchronous readers of plugin data files that need no single root folder.
 */
export function composedBundledPluginDirs(): readonly { readonly pluginId: string; readonly dir: string }[] {
  const contentRoot = path.join(REPO_ROOT, "content", "agent-plugins");
  const contentIds = readdirSync(contentRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(path.join(contentRoot, entry.name, "plugin.json"))).map((entry) => entry.name);
  return [...new Set([...contentIds, ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()])].sort().map((pluginId) => ({ pluginId, dir: agentPluginSourceDir({ pluginId }) }));
}

let processRoot: Promise<string> | undefined;

/**
 * One composed bundle per test process, for fixtures that cache a registry loaded from it (its modules
 * may import siblings later, so the folder lives until the process exits).
 */
export function processComposedBundledSourceRoot(): Promise<string> {
  processRoot ??= Promise.resolve(processComposedBundledSourceRootSync());
  return processRoot;
}

let processRootSync: string | undefined;

/**
 * {@link processComposedBundledSourceRoot} for a side-effect import that must finish before its
 * sibling imports evaluate: a module's top-level await does not hold back siblings that don't import it.
 */
export function processComposedBundledSourceRootSync(): string {
  if (processRootSync !== undefined) return processRootSync;
  // Production bundles live under the host package; its installed peers must also resolve
  // from copied fixture modules. Keep the disposable copy in that same dependency ancestry.
  const cacheRoot = path.join(REPO_ROOT, 'node_modules', '.cache');
  mkdirSync(cacheRoot, { recursive: true });
  const root = mkdtempSync(path.join(cacheRoot, "tovu-composed-bundle-"));
  cpSync(path.join(REPO_ROOT, "content", "agent-plugins"), root, { recursive: true });
  for (const pluginId of SELECTED_AGENT_PLUGIN_PACKAGES.keys()) {
    const pluginDir = path.join(root, pluginId);
    cpSync(agentPluginSourceDir({ pluginId }), pluginDir, { recursive: true });
    projectBundledAgentPluginMcp({ pluginDir });
    projectBundledAgentPluginPolicy({ repoRoot: REPO_ROOT, pluginDir, pluginId });
  }
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  processRootSync = root;
  return root;
}
