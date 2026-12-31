import type { useConfirmRequest } from "@jini-ai/admin/react";
import type { NativeToolPolicyInput } from "@jini-ai/core/contracts/agents";
import { assistantSubagentsPort } from "@/lib/shell-collaborators";
import { SUBAGENT_DANGERS, type AssistantSubagentsPort, type AssistantSubagentsSettings } from "@jini-ai/admin/shell/lib/assistant-subagents";
import { useAssistantOwnerGrant, useAssistantOwnerGrantSettings } from "@jini-ai/admin/screens/assistant-settings/use-assistant-owner-grant.hooks";
import { assistantOwnerGrantDependencies } from "./assistant-owner-grant-dependencies.hooks";
import { ASSISTANT_CLI_CAPABILITIES, PERSONAL_MCP_CAPABILITY, ASSISTANT_SUBAGENTS_NAMESPACE as SUBAGENTS_NAMESPACE, type AssistantCliOwnerCapability, type AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
const settingsKey = ["admin-assistant", "subagents"] as const;
/** The panel and dock share the site-owner grant query. */
export function useAssistantSubagentsSettings(required: { port: AssistantSubagentsPort; mode: string; agentId: string | null }, _optional = {}) {
  const state = useAssistantOwnerGrantSettings({ ...required, refresh: assistantOwnerGrantDependencies.refresh, namespace: SUBAGENTS_NAMESPACE, key: settingsKey });
  // A stale cached ON value cannot establish the current grant after a failed refresh.
  const localAgent = required.mode === "local-cli" && required.agentId !== null;
  const granted = subagentsGranted({ settings: state.settings });
  const tooltipKey = !state.loadError && localAgent && granted ? "This chat can use subagents" : null;
  return { ...state, tooltipKey };
}
/** Subagent-specific copy and boolean payload; the shared hook owns locking and errors. */
export function useAdminSubagents(required: { port: AssistantSubagentsPort; t?: (key: string) => string }, optional: { useConfirmation?: typeof useConfirmRequest } = {}) {
  const state = useAssistantOwnerGrant({ ...required, ...assistantOwnerGrantDependencies,
    useConfirmation: optional.useConfirmation ?? assistantOwnerGrantDependencies.useConfirmation,
    namespace: SUBAGENTS_NAMESPACE, key: settingsKey,
    title: "Enable Full CLI access?", dangers: SUBAGENT_DANGERS,
    confirmLabel: "Enable Full CLI access", failure: required.t?.("failed to save subagent access") ?? "failed to save subagent access",
  }, { confirmEnable: false });
  return { ...state, settings: ownerSettings({ settings: state.settings }), setEnabled: async ({ enabled }: { enabled: boolean }, _options = {}) => {
    await state.save({ settings: ownerSwitches(assistantCliPermissions({ enabled })) });
  },
  // The shared settings screen still expects this handler.
  setAgentMcp: async (_required: { agentId: string; enabled: boolean }, _options = {}) => {},
  setCapability: async ({ key, enabled }: { key: AssistantCliOwnerCapability; enabled: boolean }, _options = {}) => {
    if (!state.settings) return;
    const current = ownerSwitches(assistantCliPermissions(state.settings));
    await state.save({ settings: { enabled: current.enabled, capabilities: { ...current.capabilities, [key]: enabled } } });
  } };
}

/** Only the owner's switches go to the server, which refuses the fixed personal-MCP key.
 * @complexity O(c) for the fixed capability list. */
function ownerSwitches(permissions: AssistantCliPermissions, _optional = {}): { enabled: boolean; capabilities: Record<AssistantCliOwnerCapability, boolean> } {
  const capabilities = Object.fromEntries(ASSISTANT_CLI_CAPABILITIES.map(({ key }) => [key, permissions.capabilities[key]]));
  return { enabled: permissions.enabled, capabilities: capabilities as Record<AssistantCliOwnerCapability, boolean> };
}

/** The shared screen uses a legacy agent list to render personal MCP controls. */
function ownerSettings({ settings }: { settings: AssistantSubagentsSettings | null }, _optional = {}): AssistantSubagentsSettings | null {
  if (!settings) return null;
  const { agents: _legacyMcpAgents, ...owner } = settings;
  return owner;
}

type DockGrantState = { settings: AssistantSubagentsSettings | null; loadError: string | null };
/** Pure owner/lock split for the dock: who may open the advanced entry vs who may flip switches.
 * @param required - Server grant (null until loaded) and the last refresh error.
 * @returns `owner` (server-confirmed local owner, fresh read) and `canEdit` (owner without an env lock).
 * @complexity O(1). */
function dockGrantAccess(required: DockGrantState, _optional = {}) {
  const owner = !!required.settings?.canEdit && !required.loadError;
  // unavailableReason with canEdit = a local env lock: the server reads every switch OFF, so a
  // clickable switch would save and snap straight back. Lock it and show the reason instead.
  return { owner, canEdit: owner && !required.settings?.unavailableReason };
}
/** Pure capability rows for the dock dialog; the master reads ON only when every capability is ON.
 * @param required - Server grant (null until loaded: everything OFF) and the translation port.
 * @returns The derived master value and one translated row per CLI capability.
 * @complexity O(c) for the fixed capability list. */
function dockCapabilities(required: { settings: AssistantSubagentsSettings | null; t: (key: string) => string }, _optional = {}) {
  const permissions = assistantCliPermissions({ enabled: required.settings?.enabled ?? false, capabilities: required.settings?.capabilities });
  return { enabled: ASSISTANT_CLI_CAPABILITIES.every(({ key }) => permissions.capabilities[key]),
    capabilities: ASSISTANT_CLI_CAPABILITIES.map(item => ({ ...item, label: required.t(item.label), description: required.t(item.description), enabled: permissions.capabilities[item.key] })) };
}
/** Narrows the dialog's free-form key; unknown keys must never reach the grant write. */
function isCliCapability(key: string): key is AssistantCliOwnerCapability {
  return ASSISTANT_CLI_CAPABILITIES.some(item => item.key === key);
}
/** Thin host port for Jini's advanced settings dialog; panel and dock share the grant query. */
export function useDockAgentPermissions(required: { t: (key: string) => string; port?: AssistantSubagentsPort; openSettings?: () => void }, _optional = {}) {
  const state = useAdminSubagents({ ...required, port: required.port ?? assistantSubagentsPort });
  const access = dockGrantAccess(state);
  const view = dockCapabilities({ settings: state.settings, t: required.t });
  // Reuse the effective server snapshot that drives the switches; changing a limit updates
  // preflight immediately, while the executor remains the authority at launch.
  const nativeToolPolicy: NativeToolPolicyInput | undefined = state.settings && !state.loadError ? {
    nativeToolAccess: view.capabilities.some(item => item.enabled),
    cliParity: view.capabilities.some(item => item.enabled),
    permissionMode: state.settings.permissionMode ?? "restricted",
    // Raw settings snapshot. The dock applies the selected CLI’s launch requirement for preflight.
    nativeCapabilities: { ...Object.fromEntries(view.capabilities.map(item => [item.key, item.enabled])), [PERSONAL_MCP_CAPABILITY]: false },
  } : undefined;
  return { enabled: view.enabled, nativeToolPolicy,
    // Hide the advanced entry until the server confirms the local-owner capability. Hosted and
    // non-owner chats retain the quick display menu without advertising unavailable permissions.
    onMoreSettings: access.owner ? required.openSettings : undefined,
    canEdit: access.canEdit, busy: state.busy,
    error: state.loadError ?? state.saveError,
    unavailableReason: state.settings?.unavailableReason,
    capabilities: view.capabilities,
    onChange: ({ key, enabled }: { key?: string; enabled: boolean }) => {
      if (key === undefined) {
        void state.setEnabled({ enabled });
        return;
      }
      if (isCliCapability(key)) void state.setCapability({ key, enabled });
    },
  };
}
/** Production binding stays outside the injected policy hook. */
export function useWiredAdminSubagents(required: { t?: (key: string) => string }, _optional = {}) {
  return useAdminSubagents({ ...required, port: assistantSubagentsPort });
}
export function useWiredAssistantSubagentsSettings(required: { mode: string; agentId: string | null }, _optional = {}) {
  return useAssistantSubagentsSettings({ ...required, port: assistantSubagentsPort });
}

/** Explicit per-capability grants override the legacy master flag, including explicit false. */
function subagentsGranted({ settings }: { settings: AssistantSubagentsSettings | null }, _options: Record<string, never> = {}) {
  return settings?.capabilities?.subagents ?? settings?.enabled;
}
