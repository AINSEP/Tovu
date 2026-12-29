import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import { render, screen } from "@/__tests__/render-with-jini-kits";
import { useRoutineSchedulePicker } from "../../features/routines/routine-schedule-picker";
import { routinesKit } from "../jini-kits";

/** The Routines form's schedule picker over Tovu's real kit binding and hook, so an existing once or cron
 *  routine is shown, opened and saved with its own schedule and not a daily 09:00 default. */
function renderPicker(value: RoutineSchedule) {
  const onChange = vi.fn();
  const Picker = routinesKit.RecurringSchedulePicker;
  render(<Picker value={value} onChange={onChange} useRecurringSchedulePicker={useRoutineSchedulePicker} allowOnceAndCron />);
  return onChange;
}

describe("Tovu's routines kit schedule picker", () => {
  it("names a once routine by its own schedule and saves it unchanged", async () => {
    const once = { kind: "once", at: Date.UTC(2100, 0, 1, 9, 0, 0), timezone: "Europe/Paris" } as const;
    const onChange = renderPicker(once);
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: /^Once at .* · Europe\/Paris$/ });
    expect(screen.queryByRole("button", { name: /^Daily at / })).toBeNull();
    await user.click(trigger);
    expect(screen.getByRole("tab", { name: "Once" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Daily" }).getAttribute("aria-selected")).toBe("false");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith(once);
  });

  it("names a cron routine by its own expression and saves it unchanged", async () => {
    const cron = { kind: "cron", expression: "0 9 * * 1-5", timezone: "America/Los_Angeles" } as const;
    const onChange = renderPicker(cron);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Cron at 0 9 * * 1-5 · America/Los_Angeles" }));
    expect(screen.getByRole("tab", { name: "Cron" }).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("textbox", { name: "Cron expression" }) as HTMLInputElement).value).toBe("0 9 * * 1-5");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith(cron);
  });

  it("still offers the recurring tabs and keeps a weekly routine on its own day", async () => {
    const weekly = { kind: "weekly", weekday: 2, time: "08:30", timezone: "America/Los_Angeles" } as const;
    const onChange = renderPicker(weekly);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Tuesday at 8:30 AM · America\/Los_Angeles$/ }));
    expect(screen.getByRole("tab", { name: "Weekly" }).getAttribute("aria-selected")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith(weekly);
  });
});
