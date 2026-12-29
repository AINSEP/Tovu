import { fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HISTORY_COMPACTION_INFO } from "@jini-ai/chat/react";
import { assistantLiveChatsApi } from "../../../lib/admin-http/assistant-live-chats-api";
import { ApiError } from "../../../lib/admin-http/request";
import { settingsApi } from "../../../lib/admin-http/settings-api";
import { ChatSettingsDialogWithCompaction } from "../ChatSettingsDialogWithCompaction";

beforeEach(() => { vi.spyOn(assistantLiveChatsApi, "status").mockResolvedValue({ locked: false }); });
afterEach(() => { vi.restoreAllMocks(); });

const dialogProps = { open: true, onClose: () => {}, displaySections: [], permissions: { enabled: true, canEdit: true, capabilities: [], onChange: () => {} } };
// The site switches sit on the "Agent behavior" tab, which appears once one of them has loaded.
const behaviorSwitch = async (name: string | RegExp) => {
  fireEvent.click(await screen.findByRole("tab", { name: "Agent behavior" }));
  return screen.findByRole("switch", { name }).catch(() => screen.findByRole("checkbox", { name }));
};
const toggle = () => behaviorSwitch(/Compact chat history/i);
const alwaysOnSwitch = () => behaviorSwitch(/Always on/i);

it("shows Compact chat history on by default with Jini's warning and writes the change at workspace scope", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  const write = vi.spyOn(settingsApi, "setSetting").mockResolvedValue({} as never);
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await toggle();
  expect(box).toBeChecked();
  expect(HISTORY_COMPACTION_INFO).toContain("grow substantially");
  fireEvent.click(box);
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({ namespace: "core.assistant-chat-history", key: "compact", scope: "workspace", valueJson: false }));
});

it("reads a stored off value, and does not read the setting while the dialog is closed", async () => {
  const read = vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [{ key: "compact", value: false }] } as never);
  const { rerender } = render(<ChatSettingsDialogWithCompaction {...dialogProps} open={false} />);
  expect(read).not.toHaveBeenCalled();
  rerender(<ChatSettingsDialogWithCompaction {...dialogProps} open />);
  expect(await toggle()).not.toBeChecked();
});

it("shows Always on as on by default and writes it off at workspace scope", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  const write = vi.spyOn(settingsApi, "setSetting").mockResolvedValue({} as never);
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await alwaysOnSwitch();
  expect(box).toBeChecked();
  fireEvent.click(box);
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({ namespace: "core.assistant-live-chats", key: "always_on", scope: "workspace", valueJson: false }));
});

it("shows Always on as off and locked when the host has turned it off", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  vi.spyOn(assistantLiveChatsApi, "status").mockResolvedValue({ locked: true });
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await alwaysOnSwitch();
  await waitFor(() => expect(box).not.toBeChecked());
  expect(box).toBeDisabled();
});

it("shows Stop on exit as off by default and writes it on at workspace scope", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  const write = vi.spyOn(settingsApi, "setSetting").mockResolvedValue({} as never);
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await behaviorSwitch("Stop the AI when I close the chat");
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({ namespace: "core.assistant-live-chats", key: "stop_on_exit", scope: "workspace", valueJson: true }));
});

it("keeps the switch unchanged and gives recovery copy when a settings change is refused", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  vi.spyOn(settingsApi, "setSetting").mockRejectedValue(new ApiError({ message: "You cannot change workspace settings.", status: 403 }));
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await toggle();
  fireEvent.click(box);
  expect(await screen.findByText("Could not save the change. Try again.")).toBeInTheDocument();
  expect(box).toBeChecked();
  expect(screen.queryByText("You cannot change workspace settings.")).not.toBeInTheDocument();
});

it("keeps an unsuccessful setting change and its private backend detail out of the control", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  vi.spyOn(settingsApi, "setSetting").mockRejectedValue(new ApiError({
    message: "The private storage description must stay on the server.",
    status: 500,
  }, { code: "INTERNAL_ERROR" }));
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await toggle();

  fireEvent.click(box);

  expect(await screen.findByText("Could not save the change. Try again.")).toBeInTheDocument();
  expect(box).toBeChecked();
  expect(screen.queryByText(/private storage description/)).not.toBeInTheDocument();
});

it("reads and writes Use multiple agents through the existing per-person preference", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockImplementation(async ({ namespace }) => ({
    data: namespace === "core.interface" ? [{ key: "preferSubagents", value: false }] : [],
  } as never));
  const write = vi.spyOn(settingsApi, "setSetting").mockResolvedValue({} as never);
  render(<ChatSettingsDialogWithCompaction {...dialogProps} />);
  const box = await behaviorSwitch("Use multiple agents");
  await waitFor(() => expect(box).not.toBeChecked());
  fireEvent.click(box);
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({
    namespace: "core.interface", key: "preferSubagents", scope: "user", valueJson: true,
  }));
});
