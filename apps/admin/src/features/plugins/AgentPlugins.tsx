import { AgentPluginMemoryPanel } from "@jini-ai/admin/screens/plugins/AgentPluginMemoryPanel";
import { useAgentPluginConfirmation } from "@jini-ai/admin/screens/plugins/AgentPlugins.hooks";
import { useAgentPluginTab } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-tab.hooks";
import { bindAgentPlugins } from "@jini-ai/admin/screens/plugins/AgentPlugins";
import { createAgentPluginsBinding } from "@jini-ai/admin/screens/plugins/agent-plugins-binding";
import { AgentPluginDetailsModal } from "@jini-ai/agent-plugins/react/AgentPluginDetailsModal";
import { SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/ui";
import "@jini-ai/ui/settings-dialog.css";
import "@jini-ai/admin/shell/components/InstallTabCard/install-tab-card.css";
import { useAdminThemeBoundary } from "../../admin-themes/use-admin-theme.hooks";
import { translateAdminNavLabel } from "@/lib/admin-nav-i18n";
import { folderZipPort as folderZip } from "./hooks/use-plugins.hooks";
import { useHostAdminSurfaceFrame } from "./hooks/use-host-admin-surface-frame.hooks";
import { useWiredAgentPluginDetailsModal } from "./hooks/use-agent-plugin-details-modal.hooks";
import { useWiredAgentPluginMemory } from "./hooks/use-agent-plugin-memory.hooks";
import { useWiredAgentPlugins } from "./hooks/use-agent-plugins.hooks";
import { defaultAgentPluginSurfacesPort } from "./hooks/agent-plugin-surfaces-dependencies.hooks";
import { defaultAgentPluginInstallPort } from "./hooks/agent-plugin-install-dependencies.hooks";
import { isApiError, pluginRules } from "./rules";
import { agentPluginsScreenPort } from "./agent-plugin-uninstall-port";

export const AgentPlugins = bindAgentPlugins(createAgentPluginsBinding({
  DetailsModal: AgentPluginDetailsModal, useHostAdminSurfaceFrame,
  kit: { AgentPluginMemoryPanel },
  hooks: { useAgentPluginConfirmationHook: useAgentPluginConfirmation, useAgentPluginTabHook: useAgentPluginTab,
    useAdminThemeBoundaryHook: useAdminThemeBoundary, useAgentPluginsHook: useWiredAgentPlugins,
    useDetails: useWiredAgentPluginDetailsModal, useAgentPluginMemoryHook: useWiredAgentPluginMemory },
  deps: {
    productName: "Tovu", isApiError, folderZip, pluginRules, translateAdminNavLabel, agentPluginsPort: agentPluginsScreenPort,
    agentPluginInstallPort: defaultAgentPluginInstallPort, defaultAgentPluginSurfacesPort,
    dictionaries: SETTINGS_DIALOG_DICTIONARIES,
    uninstallNote: "Plugins that ship with Tovu can't be uninstalled: they come back on the next restart. To remove one you added, use its Uninstall button.",
    marketplaceNote: "Marketplace is planned for a future release. Tovu does not fetch, install, or list marketplace packages yet.",
    downloadedNote: "Until then, the downloaded packages on the Downloaded tab are the ones Tovu ships.",
  },
}));
