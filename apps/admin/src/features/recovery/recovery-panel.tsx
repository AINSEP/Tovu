import { Recovery as JiniRecovery, type RecoveryProps } from "@jini-ai/db/react/recovery/Recovery";
import { DataTable } from "@jini-ai/admin/react";
import { I18nProvider, SettingsDialogShell } from "@jini-ai/admin/react/kit";
import { SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/ui";
import "@jini-ai/ui/settings-dialog.css";
import { ServerLabel } from "@/components/status-labels";
import { useRecoveryNavigation } from "@jini-ai/admin/recovery/hooks/use-recovery-navigation.hooks";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import { categoryLabel, costClassLabel, isAssertiveRecoveryBanner, recoveryBannerTone, restoreButtonAccessibleName } from "@jini-ai/admin/recovery/rules";
import { t, sinceDiscardMessage, discardCountLine, baselineUnavailableMessage, restorePlanReadyMessage, restoreDoneMessage } from "@jini-ai/admin/recovery/recovery-i18n";
import { useWiredRecovery } from "./hooks/recovery-dependencies.hooks";
import { useWiredRestoreFlow } from "./hooks/restore-flow-dependencies.hooks";

/** The shared kit slots, narrowed to the props Recovery passes (the slot type also accepts a kit hook). */
const RecoveryI18nProvider: RecoveryProps["kit"]["I18nProvider"] = props => <I18nProvider {...props} />;
const RecoverySettingsDialogShell: RecoveryProps["kit"]["SettingsDialogShell"] = props => <SettingsDialogShell {...props} />;
const recoveryKit: RecoveryProps["kit"] = { DataTable, I18nProvider: RecoveryI18nProvider, SettingsDialogShell: RecoverySettingsDialogShell };

/** Module-level so `useRecoveryNavigation`'s memoized handlers stay stable across renders. */
const recoveryNavigationPort = { navigate };

// Display times have minute precision. Keep ordinary labels stable and number only collisions.
function restoreLabels({ points, locale }: ReturnType<RecoveryProps["useRecoveryHook"]>): RecoveryProps["copy"]["restoreButtonAccessibleName"] {
  const counts = new Map<string, number>();
  const positions = new Map<object, number>();
  for (const point of points ?? []) {
    if (point.costClass === "unavailable") continue;
    const label = restoreButtonAccessibleName({ point, locale, viewerTimeZone: VIEWER_TIME_ZONE });
    const position = (counts.get(label) ?? 0) + 1;
    counts.set(label, position);
    positions.set(point, position);
  }
  return args => {
    const label = restoreButtonAccessibleName(args);
    const position = positions.get(args.point);
    return position && (counts.get(label) ?? 0) > 1 ? `${label} (${position})` : label;
  };
}

export function Recovery({ useRecoveryHook = useWiredRecovery, useRestoreFlowHook = useWiredRestoreFlow,
  useRecoveryNavigationHook = useRecoveryNavigation, ...props }: Pick<RecoveryProps, "tabId"> & Partial<Pick<RecoveryProps, "useRecoveryHook" | "useRestoreFlowHook" | "useRecoveryNavigationHook">>) {
  const controller = useRecoveryHook();
  return <JiniRecovery {...props} useRecoveryHook={() => controller} useRestoreFlowHook={useRestoreFlowHook}
    useRecoveryNavigationHook={useRecoveryNavigationHook} navigationPort={recoveryNavigationPort}
    kit={recoveryKit} ServerLabel={ServerLabel}
    dictionaries={SETTINGS_DIALOG_DICTIONARIES} viewerTimeZone={VIEWER_TIME_ZONE}
    copy={{ t, sinceDiscardMessage, discardCountLine, baselineUnavailableMessage, restorePlanReadyMessage, restoreDoneMessage,
      categoryLabel, costClassLabel, isAssertiveRecoveryBanner, recoveryBannerTone, restoreButtonAccessibleName: restoreLabels(controller) }} />;
}
