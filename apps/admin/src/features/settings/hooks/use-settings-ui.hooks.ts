import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { useMemo, useRef, useState } from "react";
import { type MemoryTopTab, type NotificationsPreferences, type PrivacyConsentState } from "@jini-ai/ui";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { DEFAULT_EXECUTION_CONFIG, createExecutionPort, loadExecutionConfig, saveExecutionConfig } from "@/lib/execution-settings";
import { EXECUTION_NAMESPACE, reconcileExecutionConfigRefresh } from "@jini-ai/admin/shell/lib/execution-settings-ledger";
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
import { mergeSaveStates, useSettingsSlice, type SaveState, type SettingsSlice } from "@jini-ai/ui/panel-kit";
import { areAnySlicesLoading, firstLoadError } from "@jini-ai/admin/screens/settings/rules";

/**
 * @file `SettingsUi`'s port/slice/save-merge bootstrap, so `SettingsUi` in `SettingsUi.tsx` is only
 * markup (the 9-tab `SettingsDialogTab[]` array and the shell mounts).
 *
 * Extracted verbatim — same state, same declaration order, same slice configs. `ADMIN_LOCALES` and
 * `DEFAULT_INSTRUCTIONS` stay imported directly by `SettingsUi.tsx` rather than being threaded
 * through this controller: they are static render-only data (a locale list, a fallback string),
 * not state this hook owns.
 *
 * Six independent `useSettingsSlice` instances are mounted — one per ledger-backed tab (Execution,
 * Instructions, Notifications, Privacy, Language, User Interface) — each with its
 * own load, debounce, save chain, and diff base (owned by Jini's panel-kit hook). Appearance moved with its slice to `AdminAppearance` (Admin UI).
 * Memory and About mount no slice. Skills live under Add-Ons.
 * Workspace (folded in 2026-09-10 — see `SettingsUi.tsx`'s own header), mounts no slice either, for
 * a different reason from the other three: it has a REAL Tovu backend, just not this one — its own
 * `useWiredWorkspace()` (`features/workspace/hooks/use-workspace.hooks.ts`) owns its fetch/save/
 * error state independently of `s`, so this controller has nothing to expose for it at all.
 *
 * The External MCP controller (and a since-removed Composio one) this hook used to expose left on
 * 2026-09-10 with their tabs — see `SettingsUi.tsx`'s header. External MCP is composed by
 * `features/providers/hooks/use-providers.hooks.ts` now, which deliberately does NOT reuse this
 * hook: it was never settings-ledger-backed, and mounting its six slices to reach it would have
 * put the Providers page behind five loads it never displays (`language`, feeds the
 * locale `Providers.tsx` already reads itself through `useAdminLocale()`).
 */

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

/**
 * @complexity Time: O(1) beyond the six constant-shaped slice mounts; `save`'s `useMemo` body is
 * O(n) in slice count (fixed at 6). Space: O(1) — no caller-controlled collections.
 */
export function useSettingsUi(): SettingsUiController {
  // Same option, same reasoning as `features/ai-assistant/hooks/use-admin-execution-mode.hooks.ts`
  // — this is the SECOND mount of `ExecutionTab` over the same `core.execution` ledger and the same
  // stored credential, and the two must not drift in their port options.
  const port = useRef(
    createExecutionPort({
      // Opts model discovery and "Test connection" into the ADMIN'S OWN server-side credential — the
      // key this very screen configures, encrypted and write-only since 2026-08-05. Without it the
      // probes were sent with the empty browser field and the provider (correctly) answered "No API
      // key", so `ByokProviderForm` never reached `modelDiscovery.status === 'ok'` and rendered its
      // free-text Model input instead of the live picker it already contains.
      //
      // NOT `useStoredCredential` — that is the SITE's visitor key, a different row belonging to a
      // different subject, and opting into it here would silently probe the wrong credential. The two
      // flags are separate for exactly this reason; see `lib/execution-settings.ts`'s option docs.
      useAdminStoredCredential: true,
    }),
  );

  // Which segment of the inert-wrapped `MemorySettingsPanel` mount below is
  // showing. Local view state only — nothing here persists, matching every
  // other prop this tab's `inert` control feeds.
  const [memoryTopTab, setMemoryTopTab] = useState<MemoryTopTab>("memories");

  const execution = useSettingsSlice<ExecutionConfig>({
    refreshPort: settingsRefreshPort,
    load: loadExecutionConfig,
    save: ({ next, previous }, _optional = {}) => saveExecutionConfig(next, previous),
    defaultValue: DEFAULT_EXECUTION_CONFIG,
    namespaces: [EXECUTION_NAMESPACE],
    // Without this, an external refresh (a same-tab echo of this slice's own write over the
    // settings-changed SSE feed, another tab, another operator) wipes a typed-but-unsaved API key
    // out of the form — see `reconcileExecutionConfigRefresh`'s own doc.
    reconcileRefresh: reconcileExecutionConfigRefresh,
  });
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
  const save = useMemo(
    () => mergeSaveStates({ states: [execution.saveState, instructions.saveState, notifications.saveState, privacy.saveState, language.saveState, interfacePrefs.saveState] }),
    [execution.saveState, instructions.saveState, notifications.saveState, privacy.saveState, language.saveState, interfacePrefs.saveState],
  );

  return {
    memoryTopTab,
    setMemoryTopTab,

    port: port.current,

    execution,
    instructions,
    notifications,
    privacy,
    language,
    interface: interfacePrefs,

    loading: areAnySlicesLoading({ slices }),
    loadError: firstLoadError({ slices }),
    save,
  };
}
