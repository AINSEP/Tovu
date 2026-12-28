import type { ComponentProps } from "react";
import { useAgentScreenEntry } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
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

/** The shared inspector supplies the selected installed row and unmounts when it closes. */
function PluginDetailsWithScreenEntry({ useAgentScreenEntryHook, ...props }: ComponentProps<typeof AgentPluginDetailsModal> & {
  useAgentScreenEntryHook: typeof useAgentScreenEntry;
}) {
  const { plugin } = props;
  useAgentScreenEntryHook({ entry: { id: plugin.id, kind: "agent-plugin", title: plugin.displayName } });
  return <AgentPluginDetailsModal {...props} />;
}

export const AgentPlugins = bindAgentPlugins(createAgentPluginsBinding({
  DetailsModal: (props) => <PluginDetailsWithScreenEntry {...props} useAgentScreenEntryHook={useAgentScreenEntry} />,
  useHostAdminSurfaceFrame,
  kit: { AgentPluginMemoryPanel },
  hooks: { useAgentPluginConfirmationHook: useAgentPluginConfirmation, useAgentPluginTabHook: useAgentPluginTab,
    useAdminThemeBoundaryHook: useAdminThemeBoundary, useAgentPluginsHook: useWiredAgentPlugins,
    useDetails: useWiredAgentPluginDetailsModal, useAgentPluginMemoryHook: useWiredAgentPluginMemory },
  deps: {
    productName: "Tovu", isApiError, folderZip, pluginRules, translateAdminNavLabel, agentPluginsPort: agentPluginsScreenPort,
    agentPluginInstallPort: defaultAgentPluginInstallPort, defaultAgentPluginSurfacesPort,
    dictionaries: SETTINGS_DIALOG_DICTIONARIES,
    uninstallNote: "Plugins that ship with Tovu can't be uninstalled: they come back on the next restart. To remove one you added, use its Uninstall button.",
    // No `downloadedNote`: the screen has no Downloaded tab any more (Installed lists every package), so a hint pointing there would send owners to a tab that does not exist.
    marketplaceNote: "Marketplace is planned for a future release. Tovu does not fetch, install, or list marketplace packages yet.",
  },
}));
