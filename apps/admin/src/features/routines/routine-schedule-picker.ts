import { useRecurringSchedulePicker } from "@jini-ai/ui";
import type { RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import { bindRoutineSchedulePicker, type SchedulePickerHook } from "@jini-ai/admin/screens/routines/Routines";

/**
 * @file Bridges Jini's routine schedule (core) to the ui schedule picker.
 * The ui picker edits every schedule kind, so a once or cron routine opens on its own schedule
 * and the owner can keep or change it. The helpers below are the picker-only subset of the kinds;
 * `integrations/jini-kits.ts` still reads them for the Routines form's tab list.
 */
export type PickerSchedule = Exclude<RoutineSchedule, { kind: "once" | "cron" }>;
type PickerKind = PickerSchedule["kind"];

export function isPickerSchedule(schedule: RoutineSchedule): schedule is PickerSchedule {
  return schedule.kind !== "once" && schedule.kind !== "cron";
}

export function isPickerKind(kind: RoutineSchedule["kind"]): kind is PickerKind {
  return kind !== "once" && kind !== "cron";
}

export function toPickerSchedule(schedule: RoutineSchedule): PickerSchedule {
  return isPickerSchedule(schedule) ? schedule : { kind: "daily", time: "09:00", timezone: schedule.timezone };
}

/** The `SchedulePickerHook` Tovu hands the Routines screen: the ui picker over a routine schedule,
 *  with once and cron enabled so Jini's form shows the stored schedule instead of a daily default. */
export const useRoutineSchedulePicker: SchedulePickerHook = bindRoutineSchedulePicker({ useRecurringSchedulePicker, allowOnceAndCron: true });
