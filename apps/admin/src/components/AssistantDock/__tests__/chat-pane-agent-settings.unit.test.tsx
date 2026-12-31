import { render, screen, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { JiniChatProvider, useI18n, type ChatTransport } from "@jini-ai/chat/react";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import type { AssistantSubagentsPort } from "@jini-ai/admin/shell/lib/assistant-subagents";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { useDockAgentPermissions } from "../../../features/ai-assistant/hooks/use-admin-subagents.hooks";
import { ChatPaneWithAgentSettings } from "../ChatPaneWithAgentSettings";

vi.mock("@jini-ai/admin/shell/lib/router", async importOriginal => ({
  ...await importOriginal<typeof import("@jini-ai/admin/shell/lib/router")>(),
  navigate: vi.fn(),
}));

const transport: ChatTransport = {
  startRun: vi.fn(),
  reattachRun: vi.fn(),
  fetchRunStatus: vi.fn(),
  stopRun: vi.fn(),
};

it("offers execution settings when inventory settles without a usable agent", async () => {
  const user = userEvent.setup();
  render(<JiniChatProvider transport={transport}><ChatPaneWithAgentSettings transport={transport} agents={[]} useI18nHook={useI18n} /></JiniChatProvider>);
  expect(await screen.findByRole("alert")).toHaveTextContent("No usable CLI is selected.");
  const settings = await screen.findByRole("button", { name: "Choose an AI agent" });
  expect(settings).toHaveClass("btn-secondary");
  await user.click(settings);
  expect(navigate).toHaveBeenCalledWith({ routePath: "/settings?tab=execution" });
});

it("does not warn the owner to enable personal MCP for a CLI covered by Full CLI access", async () => {
  const agents = [{ id: "opencode", name: "OpenCode", available: true,
    supportsNativeToolAccess: false, requiresPersonalMcp: true }];
  const runtimeAccess = { listAgents: async () => agents, rescanAgents: async () => agents, daemonOnline: async () => true };
  const port: AssistantSubagentsPort = {
    read: async () => ({ ...assistantCliPermissions({ enabled: true }), canEdit: true, permissionMode: "bypass" }),
    write: vi.fn(),
  };
  function DockPane() {
    const { nativeToolPolicy } = useDockAgentPermissions({ t: key => key, port });
    if (!nativeToolPolicy) return null;
    return <ChatPaneWithAgentSettings transport={transport} runtimeAccess={runtimeAccess} selection={{ agentId: "opencode" }}
      nativeToolPolicy={nativeToolPolicy} useI18nHook={useI18n} />;
  }
  render(<JiniChatProvider transport={transport}><DockPane /></JiniChatProvider>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Choose agent" })).toHaveTextContent("OpenCode"));
  expect(screen.queryByRole("button", { name: "Agent permissions required" })).not.toBeInTheDocument();
});
