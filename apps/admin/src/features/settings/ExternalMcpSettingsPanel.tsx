import { bindExternalMcpSettingsPanel, type ExternalMcpSettingsPanelProps } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel";
import { useSavedAllowedToolNamesById } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { createExternalMcpSettingsHooks, createExternalMcpSettingsKit, createExternalMcpSettingsDeps } from "@jini-ai/admin/screens/settings/external-mcp-settings-binding";
import { Icon, SourceConfigAddForm, SourceConfigItemCard, sourceDisplayLabel, useT, useWiredSourceConfigList } from "@jini-ai/ui";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { useFocusTrap } from "@jini-ai/ui/panel-kit";
import { useHostExternalMcpSharedChoice } from "../../integrations/jini-admin/settings-external-mcp-shared-choice.hooks";
import { useHostExternalMcpOAuthConnect } from "../../integrations/jini-admin/settings-external-mcp-oauth-connect.hooks";
import { EXTERNAL_MCP_PRODUCT_VARS } from "../../integrations/jini-admin/settings-external-mcp-copy";
import { EXTERNAL_MCP_PICKER_COLLABORATORS } from "./hooks/use-external-mcp-tool-picker.hooks";
import { useExternalMcpAddForm, useExternalMcpDriftCopy, useWiredExternalMcpAdmissions } from "@/features/settings/ExternalMcpSettingsPanel.hooks";

export const hooks: ExternalMcpSettingsPanelProps["hooks"] = createExternalMcpSettingsHooks({
  useTHook: useT, useExternalMcpDriftCopyHook: useExternalMcpDriftCopy,
  useWiredSourceConfigListHook: useWiredSourceConfigList, useExternalMcpAddFormHook: useExternalMcpAddForm,
  useSavedAllowedToolNamesByIdHook: useSavedAllowedToolNamesById,
  useExternalMcpAdmissionsHook: useWiredExternalMcpAdmissions,
  useConnect: useHostExternalMcpOAuthConnect, useFocusTrap, useHostExternalMcpSharedChoice,
});
export const kit: ExternalMcpSettingsPanelProps["kit"] = createExternalMcpSettingsKit({
  Icon, InfoTip, SourceConfigAddForm, SourceConfigItemCard,
});
export const deps: ExternalMcpSettingsPanelProps["deps"] = createExternalMcpSettingsDeps({
  sourceDisplayLabel, pickerCollaborators: EXTERNAL_MCP_PICKER_COLLABORATORS, EXTERNAL_MCP_PRODUCT_VARS,
});
export const ExternalMcpSettingsPanel = bindExternalMcpSettingsPanel({ hooks, kit, deps });
