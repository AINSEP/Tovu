import { cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { ChatSettingsDialog } from "@jini-ai/chat/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveChatContext, useChatAlwaysOn } from "../hooks/use-chat-always-on.hooks";

afterEach(cleanup);

function settings({ locked = false } = {}) {
  const load = vi.fn(async () => ({ on: !locked, locked }));
  const save = vi.fn(async ({ on }: { id: string; on: boolean }) => ({ on, locked }));
  function Dialog() {
    const alwaysOn = useChatAlwaysOn({ open: true }, { load, save });
    return <ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} alwaysOn={alwaysOn}
      permissions={{ enabled: false, canEdit: true, capabilities: [], onChange: vi.fn() }} />;
  }
  render(<ActiveChatContext.Provider value="chat-7"><Dialog /></ActiveChatContext.Provider>);
  fireEvent.click(screen.getByText("Agent permissions"));
  return { save, toggle: screen.getByRole("switch", { name: "Always on" }) };
}

it("saves the active chat's choice and shows the saved value", async () => {
  const { save, toggle } = settings();
  await waitFor(() => expect(toggle).toBeChecked());
  fireEvent.click(toggle);
  expect(save).toHaveBeenCalledWith({ id: "chat-7", on: false });
  await waitFor(() => expect(toggle).not.toBeChecked());
});

it("shows a locked host setting off and disables changes", async () => {
  const { save, toggle } = settings({ locked: true });
  await screen.findByText("Your host has turned Always on off for every chat.");
  expect(toggle).toBeDisabled();
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  expect(save).not.toHaveBeenCalled();
});

it("keeps the previous choice and explains a failed save", async () => {
  const { save, toggle } = settings();
  await waitFor(() => expect(toggle).toBeChecked());
  save.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(toggle);
  expect(await screen.findByRole("alert")).toHaveTextContent("Reopen chat settings");
  expect(toggle).toBeChecked();
});
