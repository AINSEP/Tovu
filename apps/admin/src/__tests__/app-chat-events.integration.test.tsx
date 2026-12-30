import { act, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BootEventSource, finishRestoringConversation, renderSavedConversation } from "./app-boot-request-volume.fixture";

it("keeps an idle chat current from events and makes one healthy agent check per minute", async () => {
  const calls: URL[] = [];
  const remoteMessages: { id: string; content: string }[] = [];
  renderSavedConversation({ calls, remoteMessages, readLocale: () => "en", historyDelay: 100 });
  await finishRestoringConversation();
  // The pane subscribes as the restore settles, and subscribing re-reads once after its short delay
  // (a change can land between the first read and the subscription). Idle time starts after that.
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  const count = (path: string) => calls.filter(url => url.pathname === path).length;
  expect(count("/api/agents"), "boot reads agent inventory and health").toBe(2);
  const historyPath = "/api/assistant/chats/saved-chat/messages";
  const historyReads = count(historyPath);
  await act(async () => {
    vi.advanceTimersByTime(65_000);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(count(historyPath), "an idle open chat does not poll saved messages").toBe(historyReads);
  expect(count("/api/agents"), "one healthy daemon check in the next minute").toBe(3);

  const chatFeed = BootEventSource.sources.find(source => source.url === "/api/assistant/chats?watch=1" && source.readyState !== 2);
  if (!chatFeed) throw new Error("The open chat did not subscribe to saved messages");
  remoteMessages.push({ id: "tab-reply", content: "Reply saved by another tab" });
  act(() => chatFeed.emit("message"));
  await act(async () => { vi.advanceTimersByTime(501); });
  expect(count(historyPath), "the event starts a history read").toBe(historyReads + 1);

  chatFeed.readyState = 0;
  act(() => chatFeed.emit("error"));
  remoteMessages.push({ id: "background-reply", content: "Reply saved by a background run" });
  chatFeed.readyState = 1;
  act(() => chatFeed.emit("open"));
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(screen.getByText("Reply saved by another tab")).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(601); });
  expect(screen.getByText("Reply saved by another tab")).toBeInTheDocument();
  expect(screen.getByText("Reply saved by a background run")).toBeInTheDocument();
});
