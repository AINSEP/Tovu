import { RETIRED_BUNDLED_AGENT_PLUGINS, SELECTED_AGENT_PLUGIN_PACKAGES } from "../agent-plugins/bundled-catalog.js";

/**
 * @file Which installed files a site export leaves out because they are a bundled plugin's own tests.
 * Current builds do not pack test folders, but a site keeps every revision it ever installed, and
 * older ones carry them: dead weight in the export, and fake secrets that raise credential warnings.
 * Tests change nothing at runtime. A plugin the owner installed themselves is left exactly as it is.
 */

/** Bundled plugins whose source lives in this repository (`content/agent-plugins`), not in a package. */
const REPOSITORY_PLUGIN_IDS = ["how-tovu-works", "tovu-theme"];

/** Retired ids stay listed: their old revisions are still on disk. */
const BUNDLED_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...SELECTED_AGENT_PLUGIN_PACKAGES.keys(), ...RETIRED_BUNDLED_AGENT_PLUGINS.keys(), ...REPOSITORY_PLUGIN_IDS,
]);

const INSTALLED_PACKAGE_PATH = /^agent-plugins\/ws\/[^/]+\/([^/]+)\/package\/sha256\/[^/]+\/(.+)$/;

export function isBundledPluginTestPath({ path }: { path: string }): boolean {
  const match = INSTALLED_PACKAGE_PATH.exec(path);
  return match !== null && BUNDLED_PLUGIN_IDS.has(match[1]!) && match[2]!.split("/").includes("__tests__");
}
