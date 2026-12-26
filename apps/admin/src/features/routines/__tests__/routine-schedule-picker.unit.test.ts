import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRoutineSchedulePicker } from "../routine-schedule-picker";

describe("the picker hook the Routines form edits with", () => {
  it("opens a once routine on its own schedule, not a daily default", () => {
    const once = { kind: "once", at: Date.UTC(2100, 0, 1, 9, 0, 0), timezone: "Europe/Paris" } as const;
    const onChange = vi.fn();
    const { result } = renderHook(() => useRoutineSchedulePicker({ value: once, onChange }));
    expect(result.current.state.kind).toBe("once");
    expect(result.current.state.timezone).toBe("Europe/Paris");
    act(() => result.current.commit());
    expect(onChange).toHaveBeenCalledWith(once);
  });

  it("opens a cron routine on its own schedule and lets the owner change the expression", () => {
    const cron = { kind: "cron", expression: "0 9 * * 1-5", timezone: "America/Los_Angeles" } as const;
    const onChange = vi.fn();
    const { result } = renderHook(() => useRoutineSchedulePicker({ value: cron, onChange }));
    expect(result.current.state.kind).toBe("cron");
    act(() => result.current.setCronExpression?.("30 8 * * *"));
    act(() => result.current.commit());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: "cron", expression: "30 8 * * *", timezone: "America/Los_Angeles" }));
  });

  it("lets the owner switch a once routine to a recurring one", () => {
    const once = { kind: "once", at: Date.UTC(2100, 0, 1, 9, 0, 0), timezone: "Europe/Paris" } as const;
    const onChange = vi.fn();
    const { result } = renderHook(() => useRoutineSchedulePicker({ value: once, onChange }));
    act(() => result.current.setKind("daily"));
    act(() => result.current.commit());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: "daily", timezone: "Europe/Paris" }));
  });
});
