import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { request } from "../../../lib/admin-http/request";

/**
 * @file The admin API calls for a theme that needs plugins: ask what it needs, then turn those plugins
 * on and switch to it as one step. The path is `theme-bundles`, not `themes/...`, for the same reason
 * as `held-back-themes-api.ts`.
 */

/** One plugin the theme's manifest names, and what stands between it and being on. */
export interface ThemeBundlePlugin {
  id: string;
  name: string;
  /** The versions the theme accepts (`^1`). */
  range: string;
  /** `present` = already on; `enable` = installed but off; `missing` = not installed. */
  action: "present" | "enable" | "missing" | "conflict";
  version?: string;
  /** Why it cannot be used, on `conflict` only. */
  conflict?: "version" | "unusable" | "taken";
  /** The plugin already doing this one's job, on `taken` only. */
  heldBy?: string;
}

export interface ThemeBundlePlan {
  themeId: string;
  /** Names exactly what was reviewed; the switch is refused when anything has changed since. */
  planId: string;
  ready: boolean;
  /** Empty for an ordinary theme. */
  plugins: ThemeBundlePlugin[];
}

const BASE_PATH = `/workspaces/${WORKSPACE_ID}/theme-bundles`;

export const themeBundlesApi = {
  /** Read what the theme needs. Changes nothing. Needs `theme.set`. */
  plan: ({ themeId }: { themeId: string }, _optional: Record<string, never> = {}) =>
    request<ThemeBundlePlan>({ path: `${BASE_PATH}/plan` }, { init: { method: "POST", body: JSON.stringify({ themeId }) } }),
  /** Turn on the reviewed plugins and switch. Refused with `THEME_BUNDLE_CHANGED` when the plan is stale. */
  activate: ({ themeId, planId }: { themeId: string; planId: string }, _optional: Record<string, never> = {}) =>
    request<{ activeThemeId: string }>({ path: `${BASE_PATH}/activate` }, { init: { method: "POST", body: JSON.stringify({ themeId, planId }) } }),
};
