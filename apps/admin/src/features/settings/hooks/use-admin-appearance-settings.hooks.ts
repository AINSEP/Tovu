import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { useSettingsAppearance } from "../../../hooks/use-admin-appearance.hooks";
import { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { useAdminThemeState } from "../../../admin-themes/use-admin-theme.hooks";
import { APPEARANCE_NAMESPACE } from "@jini-ai/core/settings";
import { DEFAULT_APPEARANCE } from "../../../lib/admin-settings-defaults";
import { adminThemeAccent, loadAppearance, saveAppearance } from "../../../lib/settings-tabs";
import { type AppearanceConfig } from "@jini-ai/admin/core/settings-tabs";

/** The former Settings Appearance tab: same ledger, debounce, diff base and accent preview.
 * Only this slice mounts here; unrelated Settings loads cannot delay editing appearance.
 * @complexity O(1): one fixed-shape slice; Jini owns save/refresh lifecycle and unmount flushing. */
export function useAdminAppearanceSettings(_required: object = {}, { root = document.documentElement } = {}) {
  const { themeId } = useAdminThemeState({}, { root });
  const appearance = useSettingsSlice<AppearanceConfig>({
    refreshPort: settingsRefreshPort,
    load: loadAppearance,
    save: ({ next, previous }, _optional = {}) => saveAppearance(next, previous),
    defaultValue: DEFAULT_APPEARANCE,
    namespaces: [APPEARANCE_NAMESPACE],
  });
  useSettingsAppearance({ accentColor: appearance.value ? adminThemeAccent({ appearance: appearance.value, themeId }, {}) : undefined, ready: appearance.value !== null }, { root });
  return appearance;
}
