import { CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import { ASSISTANT_LIVE_CHATS_NAMESPACE } from "@tovu/contracts/assistant-live-chat-policy";
import { screen, waitFor, within } from "@testing-library/react";
import { render as renderWithoutProvider } from "@/__tests__/chat-surfaces-render";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { AssistantDock as RealAssistantDock } from "../AssistantDock/AssistantDock";
import { CHAT_DISPLAY_NAMESPACE, DEFAULT_CHAT_DISPLAY } from "@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences";
import type { ChatDisplayPreferences, ChatDisplayPreferencesController } from "@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-display-preferences.hooks";
import { useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import type { ChatAgentPlugins } from "@jini-ai/admin/shell/components/AssistantDock/chat-agent-plugin-preferences";
import type { ChatAgentPluginsController } from "@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-agent-plugins.hooks";
import { useChatDisplayPreferences as useStoredDisplayPreferences } from "@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-display-preferences.hooks";
import { DEFAULT_EXECUTION_CONFIG } from "../../lib/execution-settings";
import { useTovuExecutionPolicy } from "../../hooks/use-tovu-execution-policy.hooks";
import type { UseAssistantChats } from "@jini-ai/admin/shell/hooks/use-assistant-chats.hooks";
import { DOCK_DEEP_LINK_OFF } from "../AssistantDock/__tests__/deep-link-off";

/**
 * @file The dock's chat display settings wiring (owner, 2026-10-11): the header gear's menu holds
 * them directly, and More settings opens the advanced dialog bound to those exact same choices.
 * A choice made in either surface reaches `ChatPane` as its display props on the next render.
 * `ChatPane` is a recorder that renders the dock's `header` (where the gear lives), as in
 * `AssistantDock.runtime-access.unit.test.tsx`; the display-preferences hook is the dock's
 * `useChatDisplayPreferences` seam, faked with local state so no settings ledger is involved.
 */

const chatPaneSpy = vi.fn();

function PaneRecorder(props: ComponentProps<NonNullable<ComponentProps<typeof RealAssistantDock>["ChatPane"]>>) {
  chatPaneSpy(props);
  return <div data-testid="chat-pane">{props.header}</div>;
}

const executionController = {
  executionConfig: DEFAULT_EXECUTION_CONFIG,
  executionConfigRef: { current: DEFAULT_EXECUTION_CONFIG },
  setExecutionConfig: vi.fn(),
  handleExecutionModeChange: vi.fn(),
  hasStoredAdminKey: false,
  configLoaded: true,
};

function fakeChats(): UseAssistantChats {
  return {
    conversations: [],
    activeId: null,
    paneKey: "pane-1",
    initialMessages: [],
    select: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    rename: vi.fn(),
    onMessagesChange: vi.fn(),
    persistUserTurn: vi.fn(async () => undefined),
    ensureConversationId: vi.fn(async () => null),
  };
}

/** Local-state stand-in for the stored preferences: `update` merges and re-renders the dock. */
const updates: Partial<ChatDisplayPreferences>[] = [];
function useFakeChatDisplayPreferences(): ChatDisplayPreferencesController {
  const [preferences, setPreferences] = useState(DEFAULT_CHAT_DISPLAY);
  return {
    preferences,
    update: (patch) => {
      updates.push(patch);
      setPreferences((current) => ({ ...current, ...patch }));
    },
    saveFailed: false,
  };
}

/** Local-state stand-in for the stored Agent plugins mode (Auto until changed). */
const pluginModes: ChatAgentPlugins[] = [];
function useFakeChatAgentPlugins(): ChatAgentPluginsController {
  const [mode, setMode] = useState<ChatAgentPlugins>("auto");
  return { mode, update: (next) => { pluginModes.push(next); setMode(next); }, saveFailed: false };
}

function AssistantDock(props: ComponentProps<typeof RealAssistantDock>) {
  return <RealAssistantDock ChatPane={PaneRecorder} useExecutionConfig={() => executionController}
    useExecutionPolicy={(input) => useTovuExecutionPolicy(input, { desktop: true })}
    useByokRuntime={() => ({ byokRuntime: { model: "", models: [] }, handleByokModelChange: vi.fn() })}
    useChatDisplayPreferences={useFakeChatDisplayPreferences}
    useChatAgentPlugins={useFakeChatAgentPlugins}
    {...props} />;
}

function render(ui: ReactElement) {
  return renderWithoutProvider(ui, { wrapper: FetchQueryProvider });
}

function latestPaneProps(): { toolCallDisplay?: string; showUsageLine?: boolean; showThinking?: boolean; agentPluginsMode?: string } {
  return chatPaneSpy.mock.calls.at(-1)?.[0] ?? {};
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
let fullCliBody: Record<string, unknown>;

beforeEach(() => {
  chatPaneSpy.mockReset();
  fullCliBody = { enabled: true, canEdit: true, permissionMode: "bypass" };
  updates.length = 0;
  pluginModes.length = 0;
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  // Unrelated dock effects (agents list, composer discovery) read over fetch; answer them benignly.
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const request = String(url);
    if (request.includes("assistant-full-cli")) return Response.json(fullCliBody);
    if ([CHAT_HISTORY_COMPACTION_NAMESPACE, ASSISTANT_LIVE_CHATS_NAMESPACE].some((namespace) => request.endsWith(`/settings/effective?namespace=${namespace}`))) {
      return Response.json({ data: [] });
    }
    return Response.json({});
  }));
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
  vi.unstubAllGlobals();
});

describe("AssistantDock Chat settings", () => {
  it("keeps the server's restricted mode in picker preflight even when native permissions are ON", async () => {
    fullCliBody = { enabled: true, canEdit: true, permissionMode: "restricted" };
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);
    await waitFor(() => expect(chatPaneSpy.mock.lastCall?.[0].nativeToolPolicy).toMatchObject({
      nativeToolAccess: true, cliParity: true, permissionMode: "restricted",
    }));
  });
  it("passes the effective current CLI limits to the picker before a message is sent", async () => {
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);
    await waitFor(() => expect(chatPaneSpy.mock.lastCall?.[0].nativeToolPolicy).toEqual({
      nativeToolAccess: true, cliParity: true, permissionMode: "bypass", nativeCapabilities: {
        shell: true, fileWrite: true, subagents: true,
        userSettings: true, web: true, workflows: true, loginEnvironment: true,
        // Always explicit: the runtime reads a missing personal-MCP value as on.
        userMcp: false,
      },
    }));
  });

  it("A8: dropdown and modal save through the same display owner and reload those values on remount", async () => {
    let stored: ChatDisplayPreferences = { toolCalls: "show", showUsageLine: true, showThinking: false };
    const port = {
      load: async () => ({ ...stored }),
      save: async ({ next }: { next: ChatDisplayPreferences }) => { stored = { ...next }; },
      subscribeToSettingsRefresh: () => () => {},
    };
    const useStoredDisplay = () => useStoredDisplayPreferences({ port, namespace: CHAT_DISPLAY_NAMESPACE, defaults: DEFAULT_CHAT_DISPLAY, useFetchQuery, useInvalidate });
    const user = userEvent.setup();
    const view = render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} useChatDisplayPreferences={useStoredDisplay} />);
    await waitFor(() => expect(latestPaneProps().toolCallDisplay).toBe("show"));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Hidden" }));
    await waitFor(() => expect(stored.toolCalls).toBe("hidden"));
    await user.click(await screen.findByRole("menuitem", { name: "More settings…" }));
    const modal = screen.getByRole("dialog", { name: "Chat settings" });
    expect(within(modal).getByRole("radio", { name: "Hidden" })).toBeChecked();
    await user.click(within(modal).getByRole("switch", { name: "Thinking" }));
    await waitFor(() => expect(stored).toEqual({ toolCalls: "hidden", showUsageLine: true, showThinking: true }));
    await user.click(within(modal).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Thinking" })).toHaveAttribute("aria-checked", "true");
    view.unmount();
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} useChatDisplayPreferences={useStoredDisplay} />);
    await waitFor(() => expect(latestPaneProps()).toMatchObject({ toolCallDisplay: "hidden", showUsageLine: true, showThinking: true }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("menuitemradio", { name: "Hidden" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "Thinking" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps quick settings and the advanced modal in sync and restores gear focus", async () => {
    const user = userEvent.setup();
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);
    const gear = within(screen.getByTestId("chat-pane")).getByRole("button", { name: "Settings" });
    await user.click(gear);
    await user.click(screen.getByRole("menuitemradio", { name: "Hidden" }));
    await user.click(await screen.findByRole("menuitem", { name: "More settings…" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const modal = screen.getByRole("dialog", { name: "Chat settings" });
    expect(within(modal).getByRole("radio", { name: "Hidden" })).toBeChecked();
    await user.click(within(modal).getByRole("radio", { name: "Show" }));
    await user.click(within(modal).getByRole("switch", { name: "Thinking" }));
    // Jini owner decision 2026-11-30: DEFAULT_CHAT_DISPLAY.showThinking is ON, so the switch turns it off.
    expect(latestPaneProps()).toMatchObject({ toolCallDisplay: "show", showThinking: false });
    await user.click(within(modal).getByRole("button", { name: "Close" }));
    expect(gear).toHaveFocus();
    await user.click(gear);
    expect(screen.getByRole("menuitemradio", { name: "Show" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "Thinking" })).toHaveAttribute("aria-checked", "false");
  });

  it("hands ChatPane the stored display choices from the first render", () => {
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);

    // Jini owner decision 2026-11-30: DEFAULT_CHAT_DISPLAY.showThinking is ON.
    expect(latestPaneProps()).toMatchObject({ toolCallDisplay: "collapsed", showUsageLine: true, showThinking: true });
  });

  it("changes the choices from the gear menu itself, reaching ChatPane at once, with no dialog", async () => {
    const user = userEvent.setup();
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);

    await user.click(within(screen.getByTestId("chat-pane")).getByRole("button", { name: "Settings" }));
    const menu = screen.getByRole("menu", { name: "Settings" });

    await user.click(within(menu).getByRole("menuitemradio", { name: "Hidden" }));
    expect(updates).toEqual([{ toolCalls: "hidden" }]);
    await waitFor(() => expect(latestPaneProps().toolCallDisplay).toBe("hidden"));
    expect(within(menu).getByRole("menuitemradio", { name: "Hidden" })).toHaveAttribute("aria-checked", "true");

    await user.click(within(menu).getByRole("menuitemcheckbox", { name: "Done line" }));
    await waitFor(() => expect(latestPaneProps().showUsageLine).toBe(false));
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: "Thinking" }));
    // Thinking starts ON (owner default 2026-11-30), so the click turns it off.
    await waitFor(() => expect(latestPaneProps().showThinking).toBe(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // Closing keeps the choices.
    expect(latestPaneProps()).toMatchObject({ toolCallDisplay: "hidden", showUsageLine: false, showThinking: false });
  });

  it("offers Agent plugins in the gear and More settings, and Off reaches ChatPane at once", async () => {
    const user = userEvent.setup();
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);
    expect(latestPaneProps().agentPluginsMode).toBe("auto");
    const gear = within(screen.getByTestId("chat-pane")).getByRole("button", { name: "Settings" });
    await user.click(gear);
    const menuGroup = within(screen.getByRole("menu", { name: "Settings" })).getByRole("group", { name: "Agent plugins" });
    expect(within(menuGroup).getByRole("menuitemradio", { name: "Auto" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(menuGroup).getByRole("menuitemradio", { name: "Off" }));
    expect(pluginModes).toEqual(["off"]);
    await waitFor(() => expect(latestPaneProps().agentPluginsMode).toBe("off"));
    await user.click(await screen.findByRole("menuitem", { name: "More settings…" }));
    const modalGroup = within(screen.getByRole("dialog", { name: "Chat settings" })).getByRole("group", { name: "Agent plugins" });
    expect(within(modalGroup).getByRole("radio", { name: "Off" })).toBeChecked();
    await user.click(within(modalGroup).getByRole("radio", { name: "Ask first" }));
    expect(pluginModes).toEqual(["off", "ask"]);
    await waitFor(() => expect(latestPaneProps().agentPluginsMode).toBe("ask"));
  });

  async function openPermissions(user: ReturnType<typeof userEvent.setup>) {
    render(<AssistantDock {...DOCK_DEEP_LINK_OFF} useChats={fakeChats} />);
    await user.click(within(screen.getByTestId("chat-pane")).getByRole("button", { name: "Settings" }));
    await user.click(await screen.findByRole("menuitem", { name: "More settings…" }));
    const modal = screen.getByRole("dialog", { name: "Chat settings" });
    await user.click(within(modal).getByRole("tab", { name: "Agent permissions" }));
    return modal;
  }

  it("defaults every local-owner permission ON, the master included, with no personal MCP switch", async () => {
    const modal = await openPermissions(userEvent.setup());
    // The master reads ON because every owner switch is ON (see assistantCliPermissions). Personal MCP
    // servers were removed on 2026-12-30, so the dialog no longer offers them.
    await waitFor(() => expect(within(modal).getByRole("switch", { name: "Bash/shell" })).toBeEnabled());
    expect(within(modal).getByRole("switch", { name: "Full CLI access" })).toBeChecked();
    expect(within(modal).queryByRole("switch", { name: "Your MCP servers" })).toBeNull();
    for (const name of ["Bash/shell", "File edit/write", "Your skills and settings", "Web fetch/search", "Workflows", "Your shell environment"]) {
      expect(within(modal).getByRole("switch", { name })).toBeChecked();
    }
    for (const toggle of within(modal).getAllByRole("switch")) expect(toggle).toBeEnabled();
    // Engine 0.7.65 moved the subagents switch to the Agent behavior tab, under this name.
    await userEvent.setup().click(within(modal).getByRole("tab", { name: "Agent behavior" }));
    expect(within(modal).getByRole("switch", { name: "Use multiple agents" })).toBeChecked();
    expect(within(modal).getByRole("switch", { name: "Use multiple agents" })).toBeEnabled();
  });

  // Regression (owner, 2026-10-17): an env kill switch made the server project every switch OFF
  // while they stayed clickable, so each click saved, re-read OFF and snapped back.
  it("locks the permission switches and says why when the server reports an env lock", async () => {
    fullCliBody = { enabled: false, canEdit: true, unavailableReason: "Turned off on this computer by TOVU_AGENT_FORBID_BASH." };
    const modal = await openPermissions(userEvent.setup());
    expect(await within(modal).findByText("Turned off on this computer by TOVU_AGENT_FORBID_BASH.")).toBeInTheDocument();
    const names = ["Full CLI access", "Bash/shell", "File edit/write", "Your skills and settings",
      "Web fetch/search", "Workflows", "Your shell environment"];
    expect(within(modal).getAllByRole("switch")).toHaveLength(names.length);
    for (const name of names) expect(within(modal).getByRole("switch", { name })).toBeDisabled();
    // Always on is not a permission: it has its own host lock, so this env lock leaves it usable.
    await userEvent.setup().click(await within(modal).findByRole("tab", { name: "Agent behavior" }));
    expect(await within(modal).findByRole("switch", { name: /Always on/i })).toBeEnabled();
    expect(within(modal).getByRole("switch", { name: "Use multiple agents" })).toBeDisabled();
  });
});
