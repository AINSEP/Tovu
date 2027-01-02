import { defaultPluginInstallPort } from "../../plugins/hooks/plugin-install-dependencies.hooks";
import { defaultPluginsPort } from "../../plugins/hooks/plugins-dependencies.hooks";
import { themeBundlesApi } from "../api/theme-bundles-api";
import type { ThemeBundlePort } from "./use-theme-bundle.hooks";

/** The live binding of {@link ThemeBundlePort}: the theme-bundles API, plus the Plugins screen's own list and install calls. */
export const defaultThemeBundlePort: ThemeBundlePort = {
  plan: ({ themeId }) => themeBundlesApi.plan({ themeId }),
  activate: ({ themeId, planId }) => themeBundlesApi.activate({ themeId, planId }),
  canInstall: async () => (await defaultPluginsPort.listPlugins()).installSources?.includes("folder") === true,
  pluginInstall: defaultPluginInstallPort,
};
