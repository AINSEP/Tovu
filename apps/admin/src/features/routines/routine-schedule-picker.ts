import { useRecurringSchedulePicker } from "@jini-ai/ui";
import { bindRoutineSchedulePicker, type SchedulePickerHook } from "@jini-ai/admin/screens/routines/Routines";

/**
 * @file The picker hook Tovu hands the Routines screen. The ui picker edits every schedule kind, so a
 * once or cron routine opens on its own schedule and the owner can keep or change it.
 * `integrations/jini-kits.ts` supplies ui's picker component itself; nothing here narrows the kinds.
 */

/** The `SchedulePickerHook` Tovu hands the Routines screen: the ui picker over a routine schedule,
 *  with once and cron enabled so Jini's form shows the stored schedule instead of a daily default. */
export const useRoutineSchedulePicker: SchedulePickerHook = bindRoutineSchedulePicker({ useRecurringSchedulePicker, allowOnceAndCron: true });
