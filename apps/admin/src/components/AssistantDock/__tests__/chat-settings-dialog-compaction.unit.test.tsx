import { fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, expect, it, vi } from "vitest";
import { HISTORY_COMPACTION_INFO } from "@jini-ai/chat/react";
import { settingsApi } from "../../../lib/admin-http/settings-api";
import { ChatSettingsDialogWithCompaction } from "../ChatSettingsDialogWithCompaction";

afterEach(() => { vi.restoreAllMocks(); });

const dialogProps = { open: true, onClose: () => {}, displaySections: [], permissions: { enabled: true, canEdit: true, capabilities: [], onChange: () => {} } };
const toggle = () => screen.findByRole("switch", { name: /Compact chat history/i }).catch(() => screen.findByRole("checkbox", { name: /Compact chat history/i }));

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
