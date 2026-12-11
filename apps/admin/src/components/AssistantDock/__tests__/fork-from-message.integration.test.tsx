import { fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, expect, it, vi } from "vitest";
import { useApplyConversationDeepLink } from "@jini-ai/admin/shell/hooks/use-conversation-deep-link";
import { emptyComposerCapabilityProjection } from "@jini-ai/admin/screens/plugins/composer-capabilities";
import type { ChatMessage, ChatTransport } from "@jini-ai/chat/core";
import { createFakeAssistantChatsPort, defaultAssistantChatsPort } from "@/hooks/assistant-chats-dependencies.hooks";
import { DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import { AssistantDock } from "../AssistantDock";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("continues a capped turn through the real dock, loads only the child and renders the source link", async () => {
  const id = "chat/7?x=1&tab=source";
  const source: ChatMessage[] = [
    { id: "a", role: "user", content: "Build a bookstore" },
    { id: "b", role: "assistant", content: "Added the catalog", runStatus: "succeeded",
      events: [{ kind: "status", code: "max_tool_turns", label: "Step limit reached" }] },
  ];
  const port = createFakeAssistantChatsPort({
    conversations: [{ id, title: "Bookstore", titleSource: "manual", createdAt: 1, updatedAt: 1, messageCount: 2 }],
    messages: { [id]: source },
  });
  const load = vi.spyOn(defaultAssistantChatsPort, "loadMessages").mockImplementation(port.loadMessages);
  vi.spyOn(defaultAssistantChatsPort, "listConversations").mockImplementation(port.listConversations);
  vi.spyOn(defaultAssistantChatsPort, "createConversation").mockImplementation(port.createConversation);
  vi.spyOn(defaultAssistantChatsPort, "saveMessage").mockImplementation(port.saveMessage);
  const startRun = vi.fn<ChatTransport["startRun"]>();
  const config = { ...DEFAULT_EXECUTION_CONFIG, mode: "byok" as const };
  const lookupConversation = vi.fn(async ({ id: key }: { id: string }) => key === id);
  render(<AssistantDock principalId="owner" query={new URLSearchParams({ conversation: id })}
    useConversationDeepLink={useApplyConversationDeepLink} deepLinkPorts={{ lookupConversation }}
    useAdminLocale={() => "en"}
    useExecutionConfig={() => ({ executionConfig: config, executionConfigRef: { current: config },
      setExecutionConfig: vi.fn(), handleExecutionModeChange: vi.fn(), hasStoredAdminKey: true, configLoaded: true })}
    useByokRuntime={() => ({ byokRuntime: { model: "test", models: [] }, handleByokModelChange: vi.fn() })}
    useLocalCliSelection={() => ({ localCliSelection: { agentId: "claude" }, handleLocalCliSelectionChange: vi.fn() })}
    useComposerCapabilities={() => ({ composerCapabilities: emptyComposerCapabilityProjection() })}
    useAssistantTransport={() => ({ startRun, stopRun: async () => {}, reattachRun: async () => {}, fetchRunStatus: async () => null })}
    useRuntimeAccess={() => ({ listAgents: async () => [], rescanAgents: async () => [], daemonOnline: async () => true })}
    useAttachmentUploader={() => async () => []} useAttachmentValidator={() => async () => []} />);

  const button = await screen.findByRole("button", { name: "Continue in new chat" });
  load.mockClear();
  lookupConversation.mockClear();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByTestId("admin-chat-driver-root")).toHaveAttribute("data-conversation-id", "fake-1"));
  expect(lookupConversation).toHaveBeenCalledExactlyOnceWith({ id });
  expect(load).toHaveBeenCalledExactlyOnceWith({ conversationId: "fake-1" });
  expect(screen.getByRole("link", { name: "Open earlier chat" })).toHaveAttribute("href",
    "/admin/ai-assistant?conversation=chat%2F7%3Fx%3D1%26tab%3Dsource");
  expect(screen.queryByRole("button", { name: "Continue in new chat" })).toBeNull();
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/Continue.*bookstore/i);
  expect(port.saved.get("fake-1")).toEqual([expect.objectContaining({
    role: "assistant", content: expect.stringContaining("You: Build a bookstore\nAssistant: Added the catalog"),
  })]);
  expect(port.saved.has(id)).toBe(false);
  expect(startRun).not.toHaveBeenCalled();
});
