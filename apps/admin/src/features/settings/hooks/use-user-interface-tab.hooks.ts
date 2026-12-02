import type { UserInterfaceSettingsPanelTab } from "@jini-ai/admin/screens/settings/UserInterfaceSettingsPanel";
import { DEFAULT_INTERFACE } from "../../../lib/admin-settings-defaults";
import type { InterfaceConfig } from "@jini-ai/admin/core/settings-tabs";

/**
 * @file Settings → User Interface's toggle state. The slice (`useSettingsUi`'s `interface`, a
 * `useSettingsSlice` over `core.interface`) owns load, debounce and autosave; this only maps the
 * switches onto it, so `UserInterfaceSettingsPanel.tsx` stays markup. It is the host binding the Jini
 * panel (`@jini-ai/admin/screens/settings/UserInterfaceSettingsPanel`) takes as its required
 * `useUserInterfaceTabHook`; its result satisfies the panel's `UserInterfaceSettingsPanelTab`.
 */

interface UserInterfaceTabSlice {
  /** `null` until the slice loads; the panel only mounts after Settings' loading gate, but the
   *  default keeps the switch honest if it ever renders earlier. */
  value: InterfaceConfig | null;
  onChange: (next: InterfaceConfig) => void;
}

/** @complexity O(1). */
export function useUserInterfaceTab(slice: UserInterfaceTabSlice): UserInterfaceSettingsPanelTab {
  const value = slice.value ?? DEFAULT_INTERFACE;
  const { onChange } = slice;
  return {
    hideChatFabWhileOpen: value.hideChatFabWhileOpen,
    toggleHideChatFabWhileOpen: () => onChange({ ...value, hideChatFabWhileOpen: !value.hideChatFabWhileOpen }),
    wrapTabs: value.wrapTabs,
    toggleWrapTabs: () => onChange({ ...value, wrapTabs: !value.wrapTabs }),
  };
}
