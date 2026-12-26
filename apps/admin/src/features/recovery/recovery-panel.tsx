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

type RecoveryController = ReturnType<typeof useWiredRecovery>;

function restoreRowNames({ points, locale }: Pick<RecoveryController, "points" | "locale">) {
  const byName = new Map<string, string[]>();
  for (const point of points ?? []) {
    if (point.costClass === "unavailable") continue;
    const name = restoreButtonAccessibleName({ locale, point, viewerTimeZone: VIEWER_TIME_ZONE });
    const rows = byName.get(name) ?? [];
    rows.push(point.id);
    byName.set(name, rows);
  }
  const byId = new Map<string, string>();
  for (const [name, rows] of byName) {
    // Multiple points may share the displayed minute. Keep the visible label and number only ties.
    rows.forEach((id, index) => byId.set(id, rows.length === 1 ? name : `${name} (${index + 1})`));
  }
  return byId;
}

export function Recovery({ useRecoveryHook = useWiredRecovery, useRestoreFlowHook = useWiredRestoreFlow,
  useRecoveryNavigationHook = useRecoveryNavigation, ...props }: Pick<RecoveryProps, "tabId"> & Partial<Pick<RecoveryProps, "useRecoveryHook" | "useRestoreFlowHook" | "useRecoveryNavigationHook">>) {
  const recovery = useRecoveryHook();
  const names = restoreRowNames(recovery);
  return <JiniRecovery {...props} useRecoveryHook={() => recovery} useRestoreFlowHook={useRestoreFlowHook}
    useRecoveryNavigationHook={useRecoveryNavigationHook} navigationPort={recoveryNavigationPort}
    kit={recoveryKit} ServerLabel={ServerLabel}
    dictionaries={SETTINGS_DIALOG_DICTIONARIES} viewerTimeZone={VIEWER_TIME_ZONE}
    copy={{ t, sinceDiscardMessage, discardCountLine, baselineUnavailableMessage, restorePlanReadyMessage, restoreDoneMessage,
      categoryLabel, costClassLabel, isAssertiveRecoveryBanner, recoveryBannerTone,
      restoreButtonAccessibleName: input => {
        const pointId = "id" in input.point && typeof input.point.id === "string" ? input.point.id : undefined;
        return (pointId && names.get(pointId)) || restoreButtonAccessibleName(input);
      } }} />;
}
