import { useState } from "react";
import type { PluginInstallPort } from "@jini-ai/admin/screens/plugins/hooks/plugin-install-port.hooks";
import { usePluginInstall, type PluginInstallController } from "@jini-ai/admin/screens/plugins/hooks/use-plugin-install.hooks";
import type { Translate } from "@jini-ai/core/text";
import { useSettlementGeneration } from "@jini-ai/ui/panel-kit";

import { ApiError } from "../../../lib/admin-http/request";
import { folderZipPort } from "../../plugins/hooks/use-plugins.hooks";
import { isApiError, pluginRules } from "../../plugins/rules";
import { NO_THEME_ID } from "../api/themes-api.types";
import type { ThemeBundlePlan } from "../api/theme-bundles-api";
import { themeActivationFailure } from "../theme-activation-failure";

/**
 * @file Activating a theme that needs plugins. Every Activate first asks what the theme needs: nothing
 * → the ordinary switch, unchanged. Otherwise a review opens; a missing plugin is added right there
 * with the Plugins screen's own ZIP install (its own preview and consent), and the last button turns
 * the plugins on and switches. A plugin added this way stays installed, and off, if the person cancels.
 */

export interface ThemeBundlePort {
  plan(required: { themeId: string }): Promise<ThemeBundlePlan>;
  activate(required: { themeId: string; planId: string }): Promise<unknown>;
  /** Whether this server accepts a plugin file (`installSources`, as on the Plugins screen). */
  canInstall(): Promise<boolean>;
  pluginInstall: PluginInstallPort;
}

export interface ThemeBundleController {
  /** The theme being checked or switched to, for the card's busy state. */
  busyTheme: string | null;
  /** The open review, or `null`. */
  review: ThemeBundlePlan | null;
  /** The install panel, only while a plugin still has to be added and the server takes files. */
  install: PluginInstallController | null;
  /** A plugin has to be added but this server takes no plugin files. */
  installUnavailable: boolean;
  error: string | null;
  requestActivate: (required: { themeId: string }) => Promise<void>;
  confirm: () => Promise<void>;
  cancel: () => void;
  t: Translate;
}

interface ThemeBundleDependencies {
  port: ThemeBundlePort;
  /** This feature's own strings. */
  t: Translate;
  /** The install panel's strings (the Plugins dictionary). */
  tPlugins: Translate;
  /** The ordinary switch, for a theme without plugins. */
  activate: (required: { themeId: string }) => Promise<void>;
  onActivated: () => void;
  /** Reports a failed check on the Themes screen itself: no review is open to show it. */
  onCheckFailed: (required: { message: string | null }) => void;
}

/** A plugin the person has to supply a file for: absent, or present in a version the theme refuses. @complexity O(p). */
function needsFile({ plan }: { plan: ThemeBundlePlan }): boolean {
  return plan.plugins.some(({ action, conflict }) => action === "missing" || conflict === "version");
}

/** The Plugins screen's line about a new plugin staying off; here the theme's own switch turns it on. */
const PLUGIN_STAYS_OFF = "It stays off in every workspace until you turn it on.";

const CHECK_FAILED = "Could not check which plugins this theme needs.";

/** @complexity O(1) per call: one plan per activation or install, one switch per confirm. */
export function useThemeBundle({ port, t, tPlugins, activate, onActivated, onCheckFailed }: ThemeBundleDependencies): ThemeBundleController {
  const [review, setReview] = useState<ThemeBundlePlan | null>(null);
  const [busyTheme, setBusyTheme] = useState<string | null>(null);
  const [installAllowed, setInstallAllowed] = useState(false);
  const [failure, setFailure] = useState<{ cause: unknown; fallbackKey: string } | null>(null);
  // A newer Activate, or a cancel, makes an answer still on its way stale.
  const settlement = useSettlementGeneration();

  const load = async ({ themeId }: { themeId: string }) => {
    const plan = await port.plan({ themeId });
    return { plan, allowed: needsFile({ plan }) && await port.canInstall() };
  };
  const show = ({ plan, allowed }: Awaited<ReturnType<typeof load>>) => { setReview(plan); setInstallAllowed(allowed); };
  // Kept as what failed, not as text: the Themes screen's own formatter words and redacts it.
  const messageOf = ({ cause, fallbackKey }: { cause: unknown; fallbackKey: string }) => {
    const changed = cause instanceof ApiError && cause.code === "THEME_BUNDLE_CHANGED";
    return changed ? t("Something changed since you opened this. Check the list again.") : themeActivationFailure({ error: cause, fallbackKey, t });
  };

  async function requestActivate({ themeId }: { themeId: string }) {
    const generation = settlement.next();
    onCheckFailed({ message: null });
    if (themeId === NO_THEME_ID) return activate({ themeId });
    setBusyTheme(themeId);
    try {
      const loaded = await load({ themeId });
      if (!settlement.isCurrent({ generation })) return;
      if (loaded.plan.plugins.length === 0) await activate({ themeId });
      else { setFailure(null); show(loaded); }
    } catch (cause) {
      if (settlement.isCurrent({ generation })) onCheckFailed({ message: messageOf({ cause, fallbackKey: CHECK_FAILED }) });
    } finally {
      if (settlement.isCurrent({ generation })) setBusyTheme(null);
    }
  }

  /** Read the plan again after an install or a refusal; the open review stays until the answer is here. */
  async function refresh({ themeId, generation }: { themeId: string; generation: number }) {
    try {
      const loaded = await load({ themeId });
      if (settlement.isCurrent({ generation })) show(loaded);
    } catch (cause) {
      if (settlement.isCurrent({ generation })) setFailure({ cause, fallbackKey: CHECK_FAILED });
    }
  }

  async function confirm() {
    if (!review?.ready || busyTheme) return;
    const { themeId, planId } = review;
    const generation = settlement.next();
    setBusyTheme(themeId);
    setFailure(null);
    try {
      await port.activate({ themeId, planId });
      onActivated();
      if (settlement.isCurrent({ generation })) setReview(null);
    } catch (cause) {
      // The switch may have been stored even though its reply was lost, so the grid re-reads either way.
      onActivated();
      if (!settlement.isCurrent({ generation })) return;
      setFailure({ cause, fallbackKey: "Could not switch to this theme." });
      await refresh({ themeId, generation });
    } finally {
      if (settlement.isCurrent({ generation })) setBusyTheme(null);
    }
  }

  const install = usePluginInstall({
    port: port.pluginInstall, t: (key) => key === PLUGIN_STAYS_OFF ? t("It stays off until you turn on this theme.") : tPlugins(key), isApiError, folderZip: folderZipPort, rules: pluginRules,
    onInstalled: async () => {
      if (!review) return;
      setFailure(null);
      await refresh({ themeId: review.themeId, generation: settlement.next() });
    },
  });
  const wantsFile = review !== null && needsFile({ plan: review });

  return {
    busyTheme, review, error: failure && messageOf(failure), requestActivate, confirm, t,
    // No "installed, turn it on in Downloaded" note: the list above already shows the plugin as ready.
    install: wantsFile && installAllowed ? { ...install, installedMessage: null } : null,
    installUnavailable: wantsFile && !installAllowed,
    cancel: () => { settlement.next(); install.cancelReview(); setReview(null); setFailure(null); setBusyTheme(null); },
  };
}
