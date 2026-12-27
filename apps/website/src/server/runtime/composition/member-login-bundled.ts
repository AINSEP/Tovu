import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { readAgentPluginPortableExtension } from "@jini-ai/agent-plugins/manifest";
import { parseLoginProviders } from "@jini-ai/user-management/server";
import { loadBundledLoginProviders as loadBundled } from "@jini-ai/user-management/member-login/providers";
import { bundledContributionSources } from "#src/features/agent-plugins/bundled-contribution-sources";
import { loadPluginContributionsFromSource } from "#src/features/agent-plugins/lifecycle";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";

/** @file The member-login presets the bundled Agent Plugins ship, read from the build's bundled
 * plugin folder. Composition binds this to `createTovuReadyLoginProviderList`, so the member-login
 * feature does not reach into the agent-plugins feature for the bundled sources or manifest policy. */

export function loadBundledLoginProviders(required: { sourceRoot: string }, _options = {}) {
  return loadBundled({ ...required, bundledContributionSources, loadPluginContributionsFromSource, parseLoginProviders,
    sha256Hex: ({ text }) => createHash("sha256").update(text).digest("hex"),
    readManifest: async ({ plugin }) => JSON.parse(await readFile(path.join(plugin.packageRoot, "plugin.json"), "utf8")),
    // Bundled presets ship under the canonical Jini publisher id; N-1 installs still carry `tovu/<id>`.
    acceptsManifest: ({ manifest, plugin }) => [`jini/${plugin.pluginId}`, `tovu/${plugin.pluginId}`]
      .includes(String(readAgentPluginPortableExtension({ value: manifest }, TOVU_AGENT_PLUGIN_IDENTITY_READ)?.id)),
  });
}
