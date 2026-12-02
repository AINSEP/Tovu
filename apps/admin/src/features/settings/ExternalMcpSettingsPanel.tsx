import { bindExternalMcpSettingsPanel, type ExternalMcpSettingsPanelProps } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel";
import { useSavedAllowedToolNamesById } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { grantWriteFieldValue, describeDriftHeadline, parseSavedToolNames } from "@jini-ai/admin/screens/settings/external-mcp-tool-drift";
import { EXTERNAL_MCP_DRIFT_COPY } from "@jini-ai/admin/screens/settings/external-mcp-drift-copy";
import { ExternalMcpSharedChoice } from "@jini-ai/admin/screens/settings/ExternalMcpSharedChoice";
import { useHostExternalMcpSharedChoice } from "../../integrations/jini-admin/settings-external-mcp-shared-choice.hooks";
import { Icon, SourceConfigAddForm, SourceConfigItemCard, sourceDisplayLabel, useT, useWiredSourceConfigList } from "@jini-ai/ui";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { ExternalMcpRemoveConfirmDialog } from "@jini-ai/admin/screens/settings/ExternalMcpRemoveConfirmDialog";
import { useExternalMcpRemoveConfirm } from "@jini-ai/admin/screens/settings/hooks/use-external-mcp-remove-confirm.hooks";
import { useFocusTrap } from "@jini-ai/ui/panel-kit";
import { ConfirmActionDialog } from "@jini-ai/admin/shell/components/ConfirmActionDialog";
import { ExternalMcpToolsModal } from "@jini-ai/admin/screens/settings/ExternalMcpToolsModal";
import { useExternalMcpToolsModalEscape } from "@jini-ai/admin/screens/settings/ExternalMcpToolsModal.hooks";
import { useT as useKitT } from "@jini-ai/admin/react/kit";
import { EXTERNAL_MCP_PICKER_COLLABORATORS } from "./hooks/use-external-mcp-tool-picker.hooks";
import { useExternalMcpAddForm, useExternalMcpDriftCopy } from "./ExternalMcpSettingsPanel.hooks";
import { useWiredExternalMcpAdmissions } from "./hooks/use-external-mcp-admissions.hooks";
import { SETTINGS_EXECUTION_PRODUCT_VARS } from "../../integrations/jini-admin/settings-execution-copy";
import { useHostExternalMcpOAuthConnect } from "../../integrations/jini-admin/settings-external-mcp-oauth-connect.hooks";
import { buildExternalMcpRemoveConfirmCopy, isBuiltInExternalMcpSource, buildExternalMcpFieldSpecs, EXTERNAL_MCP_ADD_FORM_HANDLE, externalMcpNeedsSignIn, resolveExternalMcpEffectiveAuthMode, buildExternalMcpCardHandles, resolveExternalMcpEffectiveTransport } from "@jini-ai/admin/screens/settings/rules";

/** Host bindings for Jini's External MCP panel and draft controller
 * (`@jini-ai/mcp/react/external-mcp`). The shared controller owns reactive field-spec sync and
 * cancel/reset behavior. Removal still requires human confirmation because sealed secrets cannot
 * be recovered. Agent credential-entry restrictions remain enforced by the browser tools.
 * Tool probing mounts only when the operator opens a server's Tools dialog. */

export const hooks: ExternalMcpSettingsPanelProps["hooks"] = {
  useTHook: useT,
  useExternalMcpDriftCopyHook: useExternalMcpDriftCopy,
  useWiredSourceConfigListHook: useWiredSourceConfigList,
  useExternalMcpAddFormHook: useExternalMcpAddForm,
  useSavedAllowedToolNamesByIdHook: useSavedAllowedToolNamesById,
  useExternalMcpAdmissionsHook: useWiredExternalMcpAdmissions,
  useConnect: useHostExternalMcpOAuthConnect,
  useKitT, useFocusTrap, useExternalMcpToolsModalEscape,
  useExternalMcpRemoveConfirm, useHostExternalMcpSharedChoice,
};

export const kit: ExternalMcpSettingsPanelProps["kit"] = {
  Icon, InfoTip, SourceConfigAddForm, SourceConfigItemCard,
  ExternalMcpSharedChoice, ExternalMcpToolsModal, ExternalMcpRemoveConfirmDialog,
  ConfirmActionDialog,
};

export const deps: ExternalMcpSettingsPanelProps["deps"] = {
  buildExternalMcpCardHandles, buildExternalMcpFieldSpecs, sourceDisplayLabel,
  isBuiltInExternalMcpSource, externalMcpNeedsSignIn,
  resolveExternalMcpEffectiveTransport, resolveExternalMcpEffectiveAuthMode,
  parseSavedToolNames, grantWriteFieldValue, describeDriftHeadline,
  buildExternalMcpRemoveConfirmCopy, driftCopy: EXTERNAL_MCP_DRIFT_COPY,
  pickerCollaborators: EXTERNAL_MCP_PICKER_COLLABORATORS, EXTERNAL_MCP_PRODUCT_VARS: SETTINGS_EXECUTION_PRODUCT_VARS,
  EXTERNAL_MCP_ADD_FORM_HANDLE,
};

export const ExternalMcpSettingsPanel = bindExternalMcpSettingsPanel({ hooks, kit, deps });
