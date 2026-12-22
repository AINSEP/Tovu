import { useRecurringSchedulePicker } from "@jini-ai/ui";
import type { RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import type { SchedulePickerHook } from "@jini-ai/admin/screens/routines/Routines";

/**
 * @file Bridges Jini's routine schedule (core) to the ui schedule picker.
 * The Admin Routines hook edits hourly, daily, weekdays and weekly schedules. A once/cron
 * routine opens on a daily default and retains its stored schedule until a replacement is saved.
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

/** The `SchedulePickerHook` Tovu hands the Routines screen: the ui picker over a routine schedule. */
export const useRoutineSchedulePicker: SchedulePickerHook = ({ value, onChange }) => {
  const picker = useRecurringSchedulePicker({ value: toPickerSchedule(value), onChange });
  return { ...picker, setKind: (kind) => { if (isPickerKind(kind)) picker.setKind(kind); } };
};
