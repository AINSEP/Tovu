import { createContext, useContext, type ComponentProps } from "react";
import { bindSettingsAboutPanel, createSettingsUiKitAdapters } from "@jini-ai/admin/screens/settings/settings-ui-bindings";
import { bindSettingsUi, type SettingsUiProps } from "@jini-ai/admin/screens/settings/SettingsUi";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { createAdminByokKeyPanelTranslator } from "@jini-ai/admin/shell/components/AdminByokKeyPanel.hooks";
import { resolveAdminByokFooterStatusLine, useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { createSettingsTabChange } from "@jini-ai/admin/screens/settings/SettingsUi.hooks";
import { t as tApp } from "../../app-i18n";
import { tSettingsCapabilities as tCapability } from "../../lib/i18n-common";
import { useAdminThemeBoundary } from "../../admin-themes/use-admin-theme.hooks";
import { useTovuSettingsExecution } from "../../hooks/use-tovu-execution-adapters.hooks";
import { useTovuExecutionPolicy } from "../../hooks/use-tovu-execution-policy.hooks";
import { HostExecutionTab } from "../../components/HostExecutionTab";
import { useI18n, InstructionsTab, LanguageTab, MemorySettingsPanel, NotificationsTab, PrivacyTab, SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/ui";
import { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { I18nProvider, SettingsDialogShell } from "@jini-ai/admin/react/kit";
import "@jini-ai/ui/settings-dialog.css";
import { DEFAULT_PROVIDER_PRESETS } from "@jini-ai/integrations/media-providers/catalog";
import { ADMIN_LOCALES } from "@tovu/contracts/admin-locales";
import { DEFAULT_INSTRUCTIONS } from "@jini-ai/admin/core/settings-tabs";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { Workspace } from "../workspace/Workspace";
import { t as tWorkspace } from "../workspace/workspace-i18n";
import { DEFAULT_EXECUTION_CONFIG } from "../../lib/execution-settings";
import { useWiredSettingsLocaleSync } from "../../integrations/jini-admin/settings-locale-sync.hooks";
import { DisposableRetentionPanel } from "./DisposableRetentionPanel";
import { AgentBehaviorPanel } from "./AgentBehaviorPanel";
import { t as tHostSettings } from "./host-settings-i18n";
import { ProviderKeysSetting } from "./ProviderKeysSetting";
import { CredentialMessageSettings } from "./CredentialMessageSettings";
import { LocalAccessSettingsPanel } from "./LocalAccessSettingsPanel";
import { useSettingsUi } from "./hooks/use-settings-ui.hooks";
import { useSettingsActiveTabScroll } from "@jini-ai/admin/screens/settings/hooks/use-settings-active-tab-scroll.hooks";
import { AdminByokKeyFooter, AdminByokMigrationPrompt, AdminByokSettingsFooter } from "@jini-ai/integrations/react/admin-credentials/AdminByokKeyPanel";
import { TOVU_ADMIN_VERSION } from "../../lib/app-version";
import { createProbeErrorDescriber } from "../../lib/shell-collaborators";
import { SETTINGS_EXECUTION_PRODUCT_VARS } from "../../integrations/jini-admin/settings-execution-copy";
import { useAiAgentPresentation } from "@jini-ai/chat/react/admin-execution/hooks/use-ai-agent-presentation.hooks";
import { isDesktopAdmin, scopeKeys } from "./ai-agent-presentation";
import "@jini-ai/admin/screens/settings/user-interface-settings.css";
import { useUserInterfaceTab } from "./hooks/use-user-interface-tab.hooks";
import { useAdminBrowserAgentSettings, webMcpT } from "../webmcp/browser-agent-settings.hooks";
import { BrowserAgentSettingsPanel } from "@jini-ai/admin/screens/webmcp/BrowserAgentSettingsPanel";

/** Host bindings for Jini's Settings shell and tabs (`@jini-ai/admin/screens/settings/SettingsUi`
 * and `SettingsUiTabs`). The host keeps independent ledger slices, credential-aware execution,
 * the version-only About body, and Workspace's own controller. The inline shell mounts once;
 * legacy Skills/Appearance links and the local-CLI option remain wired through the shared tabs. */

export const hooks: SettingsUiProps["hooks"] = {
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useSettingsUiHook: useSettingsUi,
  useSettingsActiveTabScrollHook: useSettingsActiveTabScroll,
  useSettingsLocaleSyncHook: useWiredSettingsLocaleSync,
  useSettingsExecutionHook: useTovuSettingsExecution,
  useExecutionPolicy: useTovuExecutionPolicy,
  useAiAgentPresentationHook: useAiAgentPresentation,
  useAdminExecutionCredentialHook: useWiredAdminExecutionCredential,
  useAdminLocale, useUserInterfaceTab, useAdminBrowserAgentSettings,
};

export const kit: SettingsUiProps["kit"] = {
  BrowserAgentSettingsPanel,
  I18nProvider,
  ...createSettingsUiKitAdapters({
    SettingsDialogShell: props => <SettingsShellWithHostTabs {...props} useI18nHook={useI18n} />,
    ExecutionTab: HostExecutionTab,
  }),
  InstructionsTab, NotificationsTab, LanguageTab, MemorySettingsPanel, Workspace,
  PrivacyTab: (props) => <><PrivacyTab {...props} /><CredentialMessageSettings useI18nHook={useI18n} useSettingsSliceHook={useSettingsSlice} /><LocalAccessSettingsPanel /></>,
  AboutPanel: bindSettingsAboutPanel({
    version: `Tovu Admin ${TOVU_ADMIN_VERSION}`,
    explanationKey: "Tovu is a server CMS — new versions ship with a deployment, not an in-app updater.",
  }),
  AdminByokMigrationPrompt, AdminByokKeyFooter,
  AdminByokSettingsFooter: (props) => <><AdminByokSettingsFooter {...props} /><ProviderKeysSetting t={props.t} /></>,
};

export const deps: SettingsUiProps["deps"] = {
  createAdminByokKeyPanelTranslator,
  SETTINGS_DIALOG_DICTIONARIES, ADMIN_LOCALES, DEFAULT_INSTRUCTIONS, DEFAULT_EXECUTION_CONFIG,
  tApp, tCapability, tWorkspace, navigate, createSettingsTabChange, DEFAULT_PROVIDER_PRESETS,
  isDesktopAdmin, defaultLocalAgentId: "claude", scopeKeys,
  SETTINGS_EXECUTION_PRODUCT_VARS, createProbeErrorDescriber, resolveAdminByokFooterStatusLine,
  webMcpT,
  memoryUnavailableNote: "Tovu's assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.",
  localCliDataAttribute: "data-tovu-local-cli",
  legacySkillsPath: "/addons/skills",
  legacyAppearancePath: "/admin-ui?tab=appearance",
  now: () => Date.now(),
};

const HOST_SETTINGS_TABS = [
  { id: "storage", label: "Storage", panel: <DisposableRetentionPanel useI18nHook={useI18n} useSettingsSliceHook={useSettingsSlice} /> },
  { id: "agent-behavior", label: "Agent behavior", panel: <AgentBehaviorPanel useI18nHook={useI18n} useSettingsSliceHook={useSettingsSlice} /> },
];
const RequestedHostTab = createContext<string | undefined>(undefined);

/** The shared settings screen filters requested IDs against its built-in tabs. Preserve a
 * host tab's deep link when augmenting the shared shell through its existing kit seam.
 */
function SettingsShellWithHostTabs({ tabs, activeTabId, useI18nHook, ...props }: ComponentProps<typeof SettingsDialogShell> & {
  useI18nHook: typeof useI18n;
}) {
  const selected = useContext(RequestedHostTab) ?? activeTabId;
  const { locale } = useI18nHook();
  const hostTabs = HOST_SETTINGS_TABS.map(tab => ({ ...tab, label: tHostSettings({ locale, key: tab.label }) }));
  return <SettingsDialogShell {...props} tabs={[...tabs, ...hostTabs]} {...(selected === undefined ? {} : { activeTabId: selected })} />;
}

const BoundSettingsUi = bindSettingsUi({ hooks, kit, deps });

export function SettingsUi(props: Pick<SettingsUiProps, "tabId">) {
  const hostTab = HOST_SETTINGS_TABS.find(({ id }) => id === props.tabId);
  return (
    <RequestedHostTab.Provider value={hostTab?.id}>
      <BoundSettingsUi {...props} />
    </RequestedHostTab.Provider>
  );
}
