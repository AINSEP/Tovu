import { act, render, renderHook, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { ChatSettingsDialog } from "@jini-ai/chat/react";
import { describe, expect, it, vi } from "vitest";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { useDockAgentPermissions } from "../hooks/use-admin-subagents.hooks";
import type { AssistantSubagentsPort, AssistantSubagentsSettings } from "@jini-ai/admin/shell/lib/assistant-subagents";

function fixture(initial: AssistantSubagentsSettings = { ...assistantCliPermissions({ enabled: true }), canEdit: true }) {
  let stored = initial;
  const write = vi.fn<AssistantSubagentsPort["write"]>(async input => {
    stored = { ...assistantCliPermissions(input), canEdit: true };
    return stored;
  });
  const port: AssistantSubagentsPort = { read: async () => stored, write };
  return { port, write };
}

describe("dock permission port", () => {
  it.each([
    ["shell", "Bash/shell"], ["fileWrite", "File edit/write"],
    ["subagents", "Use multiple agents"], ["userSettings", "Your skills and settings"],
    ["web", "Web fetch/search"], ["workflows", "Workflows"], ["loginEnvironment", "Your shell environment"],
  ] as const)("A5: modal %s OFF persists only that capability and reads back OFF after remount", async (key, label) => {
    // Engine 0.7.65 moved the subagents switch to the Agent behavior tab.
    const tabName = key === "subagents" ? "Agent behavior" : "Agent permissions";
    const f = fixture();
    const allOn = { shell: true, fileWrite: true, subagents: true,
      userSettings: true, web: true, workflows: true, loginEnvironment: true };
    function Permissions() {
      const permissions = useDockAgentPermissions({ t: value => value, port: f.port });
      return <ChatSettingsDialog open onClose={() => {}} displaySections={[]} permissions={permissions} />;
    }
    const user = userEvent.setup();
    const view = render(<Permissions />);
    const dialog = screen.getByRole("dialog", { name: "Chat settings" });
    await user.click(within(dialog).getByRole("tab", { name: tabName }));
    await waitFor(() => expect(within(dialog).getByRole("switch", { name: label })).toBeEnabled());
    expect(within(dialog).getByRole("switch", { name: label })).toBeChecked();
    await user.click(within(dialog).getByRole("switch", { name: label }));
    await waitFor(() => expect(within(dialog).getByRole("switch", { name: label })).not.toBeChecked());
    expect(f.write).toHaveBeenCalledOnce();
    expect(f.write.mock.calls[0][0].capabilities).toEqual({ ...allOn, [key]: false });
    expect(await f.port.read({})).toMatchObject({ capabilities: { ...allOn, [key]: false, userMcp: false } });
    view.unmount();
    render(<Permissions />);
    await user.click(screen.getByRole("tab", { name: tabName }));
    await waitFor(() => expect(screen.getByRole("switch", { name: label })).toBeEnabled());
    expect(screen.getByRole("switch", { name: label })).not.toBeChecked();
    await user.click(screen.getByRole("tab", { name: "Agent permissions" }));
    expect(screen.getByRole("switch", { name: "Full CLI access" })).not.toBeChecked();
  });

  it("persists one override, then lets the master restore capability defaults", async () => {
    const f = fixture();
    const { result } = renderHook(() => useDockAgentPermissions({ t: key => key, port: f.port }));
    await waitFor(() => expect(result.current.canEdit).toBe(true));
    act(() => result.current.onChange({ key: "shell", enabled: false }));
    await waitFor(() => expect(result.current.capabilities.find(item => item.key === "shell")?.enabled).toBe(false));
    expect(result.current.capabilities.find(item => item.key === "fileWrite")?.enabled).toBe(true);
    expect(f.write.mock.calls[0][0].capabilities).toMatchObject({ shell: false, fileWrite: true });
    await waitFor(() => expect(result.current.busy).toBe(false));
    act(() => result.current.onChange({ enabled: false }));
    await waitFor(() => expect(result.current.capabilities.every(item => !item.enabled)).toBe(true));
    await waitFor(() => expect(result.current.busy).toBe(false));
    act(() => result.current.onChange({ key: "shell", enabled: true }));
    await waitFor(() => expect(result.current.capabilities.find(item => item.key === "shell")?.enabled).toBe(true));
    expect(result.current.capabilities.filter(item => item.key !== "shell").every(item => !item.enabled)).toBe(true);
    await waitFor(() => expect(result.current.busy).toBe(false));
    act(() => result.current.onChange({ enabled: true }));
    await waitFor(() => expect(result.current.capabilities.every(item => item.enabled)).toBe(true));
  });
  it("has no personal MCP switch, and a request to turn it on writes nothing", async () => {
    const f = fixture();
    const { result } = renderHook(() => useDockAgentPermissions({ t: key => key, port: f.port }));
    await waitFor(() => expect(result.current.canEdit).toBe(true));
    expect(result.current.capabilities.map(item => item.key as string)).not.toContain("userMcp");
    act(() => result.current.onChange({ key: "userMcp", enabled: true }));
    await act(async () => { await Promise.resolve(); });
    expect(f.write).not.toHaveBeenCalled();
    expect(await f.port.read({})).toMatchObject({ capabilities: { userMcp: false } });
  });
  it("retains server truth on write failure and denies non-owner changes", async () => {
    const f = fixture({ ...assistantCliPermissions({ enabled: false }), canEdit: false, unavailableReason: "Not available on hosted sites" });
    const { result } = renderHook(() => useDockAgentPermissions({ t: key => key, port: f.port }));
    await waitFor(() => expect(result.current.unavailableReason).toBe("Not available on hosted sites"));
    act(() => result.current.onChange({ key: "shell", enabled: true }));
    expect(f.write).not.toHaveBeenCalled();
    expect(result.current.capabilities.every(item => !item.enabled)).toBe(true);
  });
  it("reports failed persistence without turning the permission off optimistically", async () => {
    const f = fixture();
    f.write.mockRejectedValue(new Error("Permission save failed"));
    const { result } = renderHook(() => useDockAgentPermissions({ t: key => key, port: f.port }));
    await waitFor(() => expect(result.current.canEdit).toBe(true));
    act(() => result.current.onChange({ key: "shell", enabled: false }));
    await waitFor(() => expect(result.current.error).toBe("failed to save subagent access"));
    expect(result.current.capabilities.find(item => item.key === "shell")?.enabled).toBe(true);
  });
});
