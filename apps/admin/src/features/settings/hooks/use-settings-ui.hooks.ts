import { useState } from "react";
import { type MemoryTopTab, type NotificationsPreferences, type PrivacyConsentState } from "@jini-ai/ui";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import type { createExecutionPort } from "@/lib/execution-settings";
import { useAdminExecutionMode } from "@/features/ai-assistant/hooks/use-admin-execution-mode.hooks";
import {
  DEFAULT_INSTRUCTIONS,
  DEFAULT_INTERFACE,
  DEFAULT_LOCALE,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_PRIVACY,
  INSTRUCTIONS_NAMESPACE,
  INTERFACE_NAMESPACE,
  LANGUAGE_NAMESPACE,
  NOTIFICATIONS_NAMESPACE,
  PRIVACY_NAMESPACE,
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
  type InterfaceConfig,
} from "@/lib/settings-tabs";
import { mergeSaveStates, useSettingsSlice, type SaveState, type SettingsSlice } from "@/hooks/use-settings-slice.hooks";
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
    load: loadInstructions,
    save: (next, previous) => saveInstructions({ next, previous }),
    defaultValue: DEFAULT_INSTRUCTIONS,
    namespaces: [INSTRUCTIONS_NAMESPACE],
  });
  const notifications = useSettingsSlice<NotificationsPreferences>({
    load: loadNotifications,
    save: saveNotifications,
    defaultValue: DEFAULT_NOTIFICATIONS,
    namespaces: [NOTIFICATIONS_NAMESPACE],
  });
  const privacy = useSettingsSlice<PrivacyConsentState>({
    load: loadPrivacy,
    save: savePrivacy,
    defaultValue: DEFAULT_PRIVACY,
    namespaces: [PRIVACY_NAMESPACE],
  });
  const language = useSettingsSlice<string>({
    load: loadLanguage,
    save: (next, previous) => saveLanguage({ next, previous }),
    defaultValue: DEFAULT_LOCALE,
    namespaces: [LANGUAGE_NAMESPACE],
  });
  const interfacePrefs = useSettingsSlice<InterfaceConfig>({
    load: loadInterface,
    save: saveInterface,
    defaultValue: DEFAULT_INTERFACE,
    namespaces: [INTERFACE_NAMESPACE],
  });

  const slices = [execution, instructions, notifications, privacy, language, interfacePrefs];
  const save = mergeSaveStates(slices.map(slice => slice.saveState));
  return {
    memoryTopTab, setMemoryTopTab, port: port.current,
    execution, instructions, notifications, privacy, language,
    interface: interfacePrefs,
    loading: areAnySlicesLoading({ slices }),
    loadError: firstLoadError({ slices }),
    save,
  };
}
