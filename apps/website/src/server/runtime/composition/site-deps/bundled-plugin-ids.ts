import { RETIRED_BUNDLED_AGENT_PLUGINS, SELECTED_AGENT_PLUGIN_PACKAGES } from "#src/features/agent-plugins/bundled-catalog";
import { bundledPluginIdSet } from "#src/features/site-backup/bundled-test-files";

/** The bundled agent plugins a share leaves test folders out of (`SiteBackupSources.bundledPluginIds`):
 *  the catalogue's selected and retired ids plus this repository's own plugins. */
export const TOVU_BUNDLED_PLUGIN_IDS: ReadonlySet<string> = bundledPluginIdSet({
  packagedIds: [...SELECTED_AGENT_PLUGIN_PACKAGES.keys(), ...RETIRED_BUNDLED_AGENT_PLUGINS.keys()],
});
