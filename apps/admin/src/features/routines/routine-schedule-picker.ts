import { useRecurringSchedulePicker } from "@jini-ai/ui";
import type { RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import type { SchedulePickerHook } from "@jini-ai/admin/screens/routines/Routines";

/**
 * @file Bridges Jini's routine schedule (core) to the ui schedule picker.
 * Why: core 0.7.23 added `once` and `cron` routines, but the ui picker still edits only
 * hourly/daily/weekdays/weekly. A once/cron routine opens the picker on a daily default; its
 * saved schedule changes only if the user picks a new one and presses Done.
 */
/** The four kinds the ui picker edits (its root entry does not export the type itself). */
export type PickerSchedule = Parameters<typeof useRecurringSchedulePicker>[0]["value"];
type PickerKind = PickerSchedule["kind"];

export function isPickerSchedule(schedule: RoutineSchedule): schedule is Extract<RoutineSchedule, PickerSchedule> {
  return schedule.kind !== "once" && schedule.kind !== "cron";
}

export function isPickerKind(kind: RoutineSchedule["kind"]): kind is PickerKind {
  return kind !== "once" && kind !== "cron";
}

export function toPickerSchedule(schedule: RoutineSchedule): PickerSchedule {
  return isPickerSchedule(schedule) ? schedule : { kind: "daily", time: "09:00", timezone: schedule.timezone };
}

/** The `SchedulePickerHook` Tovu hands the Routines screen: the ui picker over a routine schedule. */
export const useRoutineSchedulePicker: SchedulePickerHook = ({ value, onChange }) => {
  const picker = useRecurringSchedulePicker({ value: toPickerSchedule(value), onChange });
  return { ...picker, setKind: (kind) => { if (isPickerKind(kind)) picker.setKind(kind); } };
};
