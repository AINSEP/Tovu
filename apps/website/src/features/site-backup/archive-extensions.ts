import { resolveThemeOriginalSource } from "@jini-ai/cms/themes/files/original-source";
import { prepareArchiveExtensions as prepareExtensions, type ArchiveExtensionsDeps } from "@jini-ai/devops/backup/site/archive-extensions";
import type { ArchivePlugin } from "@jini-ai/devops/backup/site/archive-manifest";
import type { PlannedDiskFile } from "@jini-ai/devops/backup/site/sources";
import { createTovuAgentPluginLifecycle } from "#src/features/agent-plugins/lifecycle";
import { TOVU_SITE_PLUGIN_MANIFEST_FILENAMES } from "#src/contracts/core/site-plugin-vocabulary";
import { runtimeToArchivePath } from "./archive-paths.js";
import { collectSiteBackupFiles, readPlannedFile, type SiteBackupSources } from "./sources.js";

/** Tovu's plugin lifecycle, theme originals, archive path map and manifest names, handed to the engine's extension preparation. */
const EXTENSION_DEPS: Omit<ArchiveExtensionsDeps, "collectSiteBackupFiles"> = {
  readPlannedFile,
  createLifecycle: createTovuAgentPluginLifecycle,
  resolveThemeOriginalSource,
  runtimeToArchivePath,
  pluginManifestFilenames: TOVU_SITE_PLUGIN_MANIFEST_FILENAMES,
};

/** Selects installed package versions through the lifecycle owner; includes reset baselines.
 * @throws SiteShareRefusal for multiple workspaces, unsafe originals or stale planned files.
 * @complexity O(files × (themes + plugins) + package bytes), bounded by share caps.
 */
export function prepareArchiveExtensions(required: { sources: SiteBackupSources; files: readonly PlannedDiskFile[] }, optional: { packageThemesRoot?: string } = {}): Promise<{ files: PlannedDiskFile[]; plugins: ArchivePlugin[]; notices?: readonly string[] }> {
  // The engine walks the sources it was given; this host's bundled-plugin ids ride along with them.
  const { bundledPluginIds } = required.sources;
  const deps: ArchiveExtensionsDeps = {
    ...EXTENSION_DEPS,
    collectSiteBackupFiles: (input, walk) => collectSiteBackupFiles({ ...input, sources: { ...input.sources, bundledPluginIds } }, walk),
  };
  return prepareExtensions({ ...required, deps }, optional);
}
