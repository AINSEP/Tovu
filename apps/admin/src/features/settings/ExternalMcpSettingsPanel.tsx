import { ConfirmActionDialog } from "@jini-ai/admin/shell/components/ConfirmActionDialog";
import { bindExternalMcpSettingsPanel, type ExternalMcpSettingsPanelProps } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel";
import { useSavedAllowedToolNamesById } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { createExternalMcpSettingsHooks, createExternalMcpSettingsKit, createExternalMcpSettingsDeps } from "@jini-ai/admin/screens/settings/external-mcp-settings-binding";
import { Icon, SourceConfigAddForm, SourceConfigItemCard, sourceDisplayLabel, useT, useWiredSourceConfigList } from "@jini-ai/ui";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { useFocusTrap } from "@jini-ai/ui/panel-kit";
import { useHostExternalMcpSharedChoice } from "../../integrations/jini-admin/settings-external-mcp-shared-choice.hooks";
import { useHostExternalMcpOAuthConnect } from "../../integrations/jini-admin/settings-external-mcp-oauth-connect.hooks";
import { SETTINGS_EXECUTION_PRODUCT_VARS } from "../../integrations/jini-admin/settings-execution-copy";
import { EXTERNAL_MCP_PICKER_COLLABORATORS } from "./hooks/use-external-mcp-tool-picker.hooks";
import { useExternalMcpAddForm, useExternalMcpDriftCopy, useWiredExternalMcpAdmissions } from "./ExternalMcpSettingsPanel.hooks";

/** Host bindings for Jini's External MCP panel and draft controller
 * (`@jini-ai/mcp/react/external-mcp`). The shared controller owns reactive field-spec sync and
 * cancel/reset behavior. Removal still requires human confirmation because sealed secrets cannot
 * be recovered. Agent credential-entry restrictions remain enforced by the browser tools.
 * Tool probing mounts only when the operator opens a server's Tools dialog. */

export const hooks: ExternalMcpSettingsPanelProps["hooks"] = createExternalMcpSettingsHooks({
  useTHook: useT, useExternalMcpDriftCopyHook: useExternalMcpDriftCopy,
  useWiredSourceConfigListHook: useWiredSourceConfigList, useExternalMcpAddFormHook: useExternalMcpAddForm,
  useSavedAllowedToolNamesByIdHook: useSavedAllowedToolNamesById,
  useExternalMcpAdmissionsHook: useWiredExternalMcpAdmissions,
  useConnect: useHostExternalMcpOAuthConnect, useFocusTrap, useHostExternalMcpSharedChoice,
});
export const kit: ExternalMcpSettingsPanelProps["kit"] = createExternalMcpSettingsKit({
  Icon, InfoTip, SourceConfigAddForm, SourceConfigItemCard, ConfirmActionDialog,
});
export const deps: ExternalMcpSettingsPanelProps["deps"] = createExternalMcpSettingsDeps({
  sourceDisplayLabel, pickerCollaborators: EXTERNAL_MCP_PICKER_COLLABORATORS, EXTERNAL_MCP_PRODUCT_VARS: SETTINGS_EXECUTION_PRODUCT_VARS,
});
export const ExternalMcpSettingsPanel = bindExternalMcpSettingsPanel({ hooks, kit, deps });
