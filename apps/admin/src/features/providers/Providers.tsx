import { navigate } from "@jini-ai/admin/shell/lib/router";
import { bindProviders } from "@jini-ai/admin/screens/providers/Providers";
import { createProvidersBinding } from "@jini-ai/admin/screens/providers/providers-binding";
import { actionsForWebhookLabel, deleteWebhookBody } from "@jini-ai/admin/screens/integrations/integrations-i18n";
import { I18nProvider, IntegrationsTab, SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/ui";
import { TabBar } from "@jini-ai/ui/tab-strip";
import { ComingSoonPanel } from "@jini-ai/ui/admin-widgets";
import { Integrations } from "@jini-ai/integrations/react/webhooks/Integrations";
import "@jini-ai/ui/settings-dialog.css";
import "@jini-ai/admin/screens/providers/always-allow.css";
import { routinesKit } from "@/integrations/jini-kits";
import { ServerLabel } from "@/components/status-labels";
import { useAdminThemeBoundary } from "../../admin-themes/use-admin-theme.hooks";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { tProviders as t, tIntegrations } from "../../lib/i18n-common";
import { ExternalMcpSettingsPanel } from "../settings/ExternalMcpSettingsPanel";
import { useExternalMcp } from "@/features/settings/ExternalMcpSettingsPanel.hooks";
import { useWiredAlwaysAllow } from "./hooks/use-always-allow.hooks";
import { useWiredIntegrations } from "../integrations/hooks/integrations-dependencies.hooks";

export const Providers = bindProviders(createProvidersBinding({
  hooks: { useAdminThemeBoundary, useAdminLocale, useExternalMcp: () => useExternalMcp({}), useIntegrationsHook: useWiredIntegrations },
  useAlwaysAllowHook: useWiredAlwaysAllow,
  kit: { TabBar, I18nProvider, ExternalMcpSettingsPanel, ComingSoonPanel,
    McpServer: () => <IntegrationsTab serverName="tovu" agentHandle="settings-mcp-server" />,
    Webhooks: (props) => <Integrations {...props} kit={routinesKit} ServerLabel={ServerLabel} translate={tIntegrations} actionsForWebhookLabel={actionsForWebhookLabel} deleteWebhookBody={deleteWebhookBody} /> },
  // Keep tab deep links in this host route, replacing history so Back leaves the page.
  deps: { onTabChange: ({ nextTabId }) => navigate({ routePath: `/addons/integrations?tab=${nextTabId}` }, { replace: true }),
    dictionaries: SETTINGS_DIALOG_DICTIONARIES, t, tIntegrations,
    restartLabel: ({ locale }) => t({ locale, key: "Saved — restart Tovu to connect" }),
    mcpServerHandleLabel: "Switch to the MCP Server tab — connect an MCP client to this Tovu install (soon)" },
}));
