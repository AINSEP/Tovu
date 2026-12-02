import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { useState } from "react";
import type { MemoryTopTab, NotificationsPreferences, PrivacyConsentState } from "@jini-ai/ui";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import type { createExecutionPort } from "@/lib/execution-settings";
import { useAdminExecutionMode } from "@/features/ai-assistant/hooks/use-admin-execution-mode.hooks";
import { DEFAULT_INSTRUCTIONS, DEFAULT_PRIVACY, type InterfaceConfig } from "@jini-ai/admin/core/settings-tabs";
import { DEFAULT_INTERFACE, DEFAULT_LOCALE, INTERFACE_NAMESPACE } from "../../../lib/admin-settings-defaults";
import { DEFAULT_NOTIFICATIONS_PREFERENCES as DEFAULT_NOTIFICATIONS } from "@jini-ai/ui";
import { INSTRUCTIONS_NAMESPACE, LANGUAGE_NAMESPACE, NOTIFICATIONS_NAMESPACE, PRIVACY_NAMESPACE } from "@jini-ai/core/settings";
import {
  loadInstructions,
  loadInterface,
  loadLanguage,
  loadNotifications,
  loadPrivacy,
  saveInstructions,
  saveInterface,
  saveLanguage,
  saveNotifications,
  savePrivacy,
} from "@/lib/settings-tabs";
import { mergeSaveStates, useSettingsSlice, type SaveState, type SettingsSlice } from "@jini-ai/ui/panel-kit";
import { areAnySlicesLoading, firstLoadError } from "@jini-ai/admin/screens/settings/rules";

/** Settings keeps six independent ledger slices. The execution slice and credential-aware port
 * use the same per-mount binding as AI Assistant; other tabs retain their own save lifecycles. */

export interface SettingsUiController {
  /** Which segment of the inert-wrapped `MemorySettingsPanel` mount is showing. Local view state
   *  only — nothing here persists, matching every other prop that tab's `inert` control feeds. */
  memoryTopTab: MemoryTopTab;
  setMemoryTopTab: (tab: MemoryTopTab) => void;

  port: ReturnType<typeof createExecutionPort>;

  execution: SettingsSlice<ExecutionConfig>;
  instructions: SettingsSlice<string>;
  notifications: SettingsSlice<NotificationsPreferences>;
  privacy: SettingsSlice<PrivacyConsentState>;
  language: SettingsSlice<string>;
  /** Settings → User Interface (`core.interface`, per operator). */
  interface: SettingsSlice<InterfaceConfig>;

  /** `true` until every mounted slice has settled — see `rules.ts`'s `areAnySlicesLoading`. */
  loading: boolean;
  loadError: string | null;
  save: SaveState;
}

/** Aggregate the six fixed settings slices without sharing their drafts or save queues. */
export function useSettingsUi(_required = {}, { useAdminExecutionModeHook = useAdminExecutionMode }: { useAdminExecutionModeHook?: typeof useAdminExecutionMode } = {}): SettingsUiController {
  const { port, execution } = useAdminExecutionModeHook();
  const [memoryTopTab, setMemoryTopTab] = useState<MemoryTopTab>("memories");
  const instructions = useSettingsSlice<string>({
    refreshPort: settingsRefreshPort,
    load: loadInstructions,
    save: saveInstructions,
    defaultValue: DEFAULT_INSTRUCTIONS,
    namespaces: [INSTRUCTIONS_NAMESPACE],
  });
  const notifications = useSettingsSlice<NotificationsPreferences>({
    refreshPort: settingsRefreshPort,
    load: loadNotifications,
    save: ({ next, previous }, _optional = {}) => saveNotifications(next, previous),
    defaultValue: DEFAULT_NOTIFICATIONS,
    namespaces: [NOTIFICATIONS_NAMESPACE],
  });
  const privacy = useSettingsSlice<PrivacyConsentState>({
    refreshPort: settingsRefreshPort,
    load: loadPrivacy,
    save: ({ next, previous }, _optional = {}) => savePrivacy(next, previous),
    defaultValue: DEFAULT_PRIVACY,
    namespaces: [PRIVACY_NAMESPACE],
  });
  const language = useSettingsSlice<string>({
    refreshPort: settingsRefreshPort,
    load: loadLanguage,
    save: saveLanguage,
    defaultValue: DEFAULT_LOCALE,
    namespaces: [LANGUAGE_NAMESPACE],
  });
  const interfacePrefs = useSettingsSlice<InterfaceConfig>({
    refreshPort: settingsRefreshPort,
    load: loadInterface,
    save: ({ next, previous }, _optional = {}) => saveInterface(next, previous),
    defaultValue: DEFAULT_INTERFACE,
    namespaces: [INTERFACE_NAMESPACE],
  });

  const slices = [execution, instructions, notifications, privacy, language, interfacePrefs];
  const save = mergeSaveStates({ states: slices.map(slice => slice.saveState) });
  return {
    memoryTopTab, setMemoryTopTab, port: port.current,
    execution, instructions, notifications, privacy, language,
    interface: interfacePrefs,
    loading: areAnySlicesLoading({ slices }),
    loadError: firstLoadError({ slices }),
    save,
  };
}
