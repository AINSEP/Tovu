import { fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_HISTORY_COMPACTION_INFO } from "@tovu/contracts/assistant-chat-history-policy";
import { settingsApi } from "../../../lib/admin-http/settings-api";
import { ChatHistoryCompactionPanel } from "../ChatHistoryCompactionPanel";

afterEach(() => { vi.restoreAllMocks(); });

it("shows the switch on by default with the plain warning, and writes the change at workspace scope", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [] } as never);
  const write = vi.spyOn(settingsApi, "setSetting").mockResolvedValue({} as never);
  render(<ChatHistoryCompactionPanel />);
  const box = await screen.findByRole("checkbox", { name: /Compact chat history/ });
  expect(box).toBeChecked();
  expect(screen.getByText(/memory and the database will grow substantially/)).toBeInTheDocument();
  expect(CHAT_HISTORY_COMPACTION_INFO).toContain("grow substantially");
  fireEvent.click(box);
  await waitFor(() => expect(box).not.toBeChecked());
  expect(write).toHaveBeenCalledExactlyOnceWith({ namespace: "core.assistant-chat-history", key: "compact", scope: "workspace", valueJson: false });
});

it("reads a stored off value and reports a failed save", async () => {
  vi.spyOn(settingsApi, "getSettingsEffective").mockResolvedValue({ data: [{ key: "compact", value: false }] } as never);
  vi.spyOn(settingsApi, "setSetting").mockRejectedValue(new Error("nope"));
  render(<ChatHistoryCompactionPanel />);
  const box = await screen.findByRole("checkbox", { name: /Compact chat history/ });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
  expect(box).not.toBeChecked();
});
