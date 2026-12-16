import { describe, expect, it } from "vitest";
import { isPickerSchedule, toPickerSchedule } from "../routine-schedule-picker";

describe("routine schedule → ui picker bridge", () => {
  it("passes the four picker kinds through unchanged", () => {
    const weekly = { kind: "weekly", weekday: 2, time: "08:30", timezone: "America/Los_Angeles" } as const;
    expect(isPickerSchedule(weekly)).toBe(true);
    expect(toPickerSchedule(weekly)).toBe(weekly);
  });

  it("opens once and cron routines on a daily default in their own timezone", () => {
    const once = { kind: "once", at: 1_800_000_000_000, timezone: "Europe/Paris" } as const;
    expect(isPickerSchedule(once)).toBe(false);
    expect(toPickerSchedule(once)).toEqual({ kind: "daily", time: "09:00", timezone: "Europe/Paris" });
  });
});
