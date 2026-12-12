import { fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, expect, it, vi } from "vitest";
import { useApplyConversationDeepLink } from "@jini-ai/admin/shell/hooks/use-conversation-deep-link";
import { emptyComposerCapabilityProjection } from "@jini-ai/admin/screens/plugins/composer-capabilities";
import type { ChatMessage, ChatTransport } from "@jini-ai/chat/core";
import { createFakeAssistantChatsPort, defaultAssistantChatsPort } from "@/hooks/assistant-chats-dependencies.hooks";
import { DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import { AssistantDock } from "../AssistantDock";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("offers one Continue at the tool cap and resumes the original conversation with its history", async () => {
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
  vi.spyOn(defaultAssistantChatsPort, "loadMessages").mockImplementation(port.loadMessages);
  vi.spyOn(defaultAssistantChatsPort, "listConversations").mockImplementation(port.listConversations);
  const create = vi.spyOn(defaultAssistantChatsPort, "createConversation").mockImplementation(port.createConversation);
  vi.spyOn(defaultAssistantChatsPort, "saveMessage").mockImplementation(port.saveMessage);
  const startRun = vi.fn<ChatTransport["startRun"]>().mockResolvedValue({ runId: "continued" });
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

  const button = await screen.findByRole("button", { name: "Continue" });
  expect(screen.queryByRole("button", { name: "Continue in new chat" })).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(startRun).toHaveBeenCalledOnce());
  const [request] = startRun.mock.calls[0]!;
  expect(request.conversationId).toBe(id);
  expect(request.history.map(({ role, content }) => ({ role, content }))).toEqual([
    { role: "user", content: "Build a bookstore" },
    { role: "assistant", content: "Added the catalog" },
    { role: "user", content: "Continue" },
  ]);
  expect(create).not.toHaveBeenCalled();
});
