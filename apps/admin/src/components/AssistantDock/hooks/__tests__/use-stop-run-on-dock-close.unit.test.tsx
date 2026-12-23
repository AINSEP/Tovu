// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { publishAssistantDockState, resetAssistantDockBus } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { afterEach, expect, it, vi } from "vitest";
import { settingsApi } from "../../../../lib/admin-http/settings-api";
import { useStopRunOnDockClose } from "../use-stop-run-on-dock-close.hooks";

afterEach(() => { cleanup(); resetAssistantDockBus(); vi.restoreAllMocks(); });

async function openThenClose(data: Array<{ key: string; value: unknown }>) {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data } as never);
  const stopRun = vi.fn();
  const composerHandle = { current: { stopRun } };
  renderHook(() => useStopRunOnDockClose({ composerHandle }));
  act(() => publishAssistantDockState({ open: true }));
  await act(async () => publishAssistantDockState({ open: false }));
  return stopRun;
}

it("stops the running reply when the dock closes and the setting is on", async () => {
  expect(await openThenClose([{ key: "stop_on_exit", value: true }])).toHaveBeenCalledTimes(1);
});

it("leaves the reply running when the setting was never saved", async () => {
  expect(await openThenClose([])).not.toHaveBeenCalled();
});

it("does not read the setting or stop anything for a dock that was never open", () => {
  const read = vi.spyOn(settingsApi, "getSettingsEffective");
  const stopRun = vi.fn();
  renderHook(() => useStopRunOnDockClose({ composerHandle: { current: { stopRun } } }));
  expect(read).not.toHaveBeenCalled();
  expect(stopRun).not.toHaveBeenCalled();
});
