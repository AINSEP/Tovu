import { ConfirmActionDialog } from "@jini-ai/admin/shell/components/ConfirmActionDialog";
import { bindExternalMcpSettingsPanel, type ExternalMcpSettingsPanelProps } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel";
import { useSavedAllowedToolNamesById } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { createExternalMcpSettingsHooks, createExternalMcpSettingsKit, createExternalMcpSettingsDeps } from "@jini-ai/admin/screens/settings/external-mcp-settings-binding";
import { useT as useKitT } from "@jini-ai/admin/react/kit";
import { useExternalMcpToolsModalEscape } from "@jini-ai/admin/screens/settings/ExternalMcpToolsModal.hooks";
import { useExternalMcpRemoveConfirm } from "@jini-ai/admin/screens/settings/hooks/use-external-mcp-remove-confirm.hooks";
import { createElement, type ComponentProps } from "react";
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
  // Keep the factory's same-package defaults explicit for the published structural contract.
  useKitT, useExternalMcpToolsModalEscape, useExternalMcpRemoveConfirm,
  useTHook: useT, useExternalMcpDriftCopyHook: useExternalMcpDriftCopy,
  useWiredSourceConfigListHook: useWiredSourceConfigList, useExternalMcpAddFormHook: useExternalMcpAddForm,
  useSavedAllowedToolNamesByIdHook: useSavedAllowedToolNamesById,
  useExternalMcpAdmissionsHook: useWiredExternalMcpAdmissions,
  useConnect: useHostExternalMcpOAuthConnect, useFocusTrap, useHostExternalMcpSharedChoice,
});
export const kit: ExternalMcpSettingsPanelProps["kit"] = createExternalMcpSettingsKit({
  Icon, InfoTip, SourceConfigAddForm, SourceConfigItemCard: ExternalMcpSourceCard, ConfirmActionDialog,
});
export const deps: ExternalMcpSettingsPanelProps["deps"] = createExternalMcpSettingsDeps({
  sourceDisplayLabel, pickerCollaborators: EXTERNAL_MCP_PICKER_COLLABORATORS, EXTERNAL_MCP_PRODUCT_VARS: SETTINGS_EXECUTION_PRODUCT_VARS,
});
export const ExternalMcpSettingsPanel = bindExternalMcpSettingsPanel({ hooks, kit, deps });

/** MCP has no trust selector; ui 0.7.5 requires that capability alongside the other actions. */
function ExternalMcpSourceCard({ capabilities, ...props }: ComponentProps<ExternalMcpSettingsPanelProps["kit"]["SourceConfigItemCard"]>, _optional: Record<string, never> = {}) {
  return createElement(SourceConfigItemCard, { ...props, capabilities: { ...capabilities, canSetTrust: false } });
}
