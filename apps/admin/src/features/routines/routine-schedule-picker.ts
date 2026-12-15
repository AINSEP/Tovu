import { useRecurringSchedulePicker, type ScheduleValue } from "@jini-ai/ui";
import type { RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import type { SchedulePickerHook } from "@jini-ai/admin/screens/routines/Routines";

/**
 * @file Bridges Jini's routine schedule (core) to the ui schedule picker.
 * Why: core 0.7.23 added `once` and `cron` routines, but the ui picker still edits only
 * hourly/daily/weekdays/weekly. A once/cron routine opens the picker on a daily default; its
 * saved schedule changes only if the user picks a new one and presses Done.
 */
export function isPickerSchedule(schedule: RoutineSchedule): schedule is ScheduleValue {
  return schedule.kind !== "once" && schedule.kind !== "cron";
}

export function toPickerSchedule(schedule: RoutineSchedule): ScheduleValue {
  return isPickerSchedule(schedule) ? schedule : { kind: "daily", time: "09:00", timezone: schedule.timezone };
}

/** The `SchedulePickerHook` Tovu hands the Routines screen: the ui picker over a routine schedule. */
export const useRoutineSchedulePicker: SchedulePickerHook = ({ value, onChange }) =>
  useRecurringSchedulePicker({ value: toPickerSchedule(value), onChange });
