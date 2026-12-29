/**
 * @file Which installed files a site export leaves out because they are a bundled plugin's own tests.
 * Current builds do not pack test folders, but a site keeps every revision it ever installed, and
 * older ones carry them: dead weight in the export, and fake secrets that raise credential warnings.
 * Tests change nothing at runtime. A plugin the owner installed themselves is left exactly as it is.
 *
 * The packaged catalogue belongs to the agent-plugins feature, so composition hands its ids in
 * (`SiteBackupSources.bundledPluginIds`) rather than this module reading it.
 */

/** Bundled plugins whose source lives in this repository (`content/agent-plugins`), not in a package. */
const REPOSITORY_PLUGIN_IDS = ["how-tovu-works", "tovu-theme"];

/**
 * Every id whose installed revisions are a bundled plugin's: the packaged catalogue's ids plus this
 * repository's own plugins.
 * @param required.packagedIds Selected and retired packaged ids. Retired ids stay listed: their old revisions are still on disk.
 * @complexity O(n) in ids.
 */
export function bundledPluginIdSet({ packagedIds }: { packagedIds: Iterable<string> }, _optional = {}): ReadonlySet<string> {
  return new Set([...packagedIds, ...REPOSITORY_PLUGIN_IDS]);
}

const INSTALLED_PACKAGE_PATH = /^agent-plugins\/ws\/[^/]+\/([^/]+)\/package\/sha256\/[^/]+\/(.+)$/;

export function isBundledPluginTestPath({ path, bundledPluginIds }: { path: string; bundledPluginIds: ReadonlySet<string> }, _optional = {}): boolean {
  const match = INSTALLED_PACKAGE_PATH.exec(path);
  return match !== null && bundledPluginIds.has(match[1]!) && match[2]!.split("/").includes("__tests__");
}
