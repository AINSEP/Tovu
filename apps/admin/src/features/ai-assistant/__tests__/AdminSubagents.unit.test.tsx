import { buildAdminCapabilityExecutors } from "@/lib/admin-capability-executors";
import { ApiError } from "@/lib/admin-http/request";
import { patchNativePermissionLayer, validateNativePermissionSnapshot } from "@jini-ai/agent-runtime/native-permissions";
import { CLI_CAPABILITY_KEYS, ASSISTANT_SUBAGENTS_NAMESPACE as SUBAGENTS_NAMESPACE } from "@tovu/contracts/assistant-subagents-policy";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { act, render, renderHook, screen, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PersonalMcpChatControl } from "../PersonalMcpChatControl";
import { AdminSubagents } from "@jini-ai/admin/screens/assistant-settings/AdminSubagents";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { ADMIN_SUBAGENTS_COPY } from "../owner-grant-bindings";
import { SubagentsIndicator } from "@jini-ai/admin/shell/components/AssistantDock/SubagentsIndicator";
import { useAdminSubagents, useAssistantSubagentsSettings } from "../hooks/use-admin-subagents.hooks";
import { type AssistantSubagentsPort, type AssistantSubagentsSettings } from "@jini-ai/admin/shell/lib/assistant-subagents";
import { publishSettingsRefresh } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import { t as translate } from "../ai-assistant-i18n";

const subagentsScreen = { t: (key: string) => key, InfoTip, copy: ADMIN_SUBAGENTS_COPY };

function fakePort(initial: AssistantSubagentsSettings = { enabled: false, canEdit: true }) {
  let settings = initial;
  let failure: Error | null = null;
  let readFailure: Error | null = null;
  const writes: Parameters<AssistantSubagentsPort["write"]>[0][] = [];
  const port: AssistantSubagentsPort = {
    read: async () => { if (readFailure) throw readFailure; return settings; },
    write: async (input) => { writes.push(input); if (failure) throw failure; settings = input.agentId ? { ...settings, byAgent: { ...settings.byAgent,
      [input.agentId]: { ...settings.byAgent?.[input.agentId], capabilities: { ...settings.byAgent?.[input.agentId]?.capabilities, ...input.capabilities } } } }
      : { ...settings, ...assistantCliPermissions(input) }; return settings; },
  };
  return { port, writes, failRead: (message: string) => { readFailure = new Error(message); }, fail: (message: string) => { failure = new ApiError({ status: 403, message }); },
    changeElsewhere: (enabled: boolean) => { settings = { ...settings, ...assistantCliPermissions({ enabled }) }; } };
}

function mount(port: AssistantSubagentsPort) {
  return render(<>
    <AdminSubagents {...subagentsScreen} useAdminSubagentsHook={(input) => useAdminSubagents({ ...input, port })} />
    <SubagentsIndicator mode="local-cli" agentId="claude" useSettings={(input) => useAssistantSubagentsSettings({ ...input, port })} />
  </>);
}
const toggle = () => screen.getByRole("checkbox", { name: "Full CLI access" });
const ready = () => waitFor(() => expect(toggle()).toBeEnabled());
// The icon is an InfoTip trigger since 2026-10-10 (white bubble below it), named by its tip text.
const icon = () => screen.queryByRole("button", { name: "This chat can use subagents" });

describe("owner subagent setting", () => {
  it("shows the default-ON grant and copy; disabling and re-enabling save without confirmation", async () => {
    const f = fakePort({ enabled: true, canEdit: true });
    mount(f.port);
    await ready();
    expect(toggle()).toBeChecked();
    expect(toggle()).toHaveAccessibleDescription("On by default for the local owner. Allows shell commands, file edits, subagents and workflows. Personal MCP servers are on by default; turn them off here for any agent. Forced off in production and hosted environments; visitors and other admins never receive it. Lowering access stops affected answers immediately.");
    expect(icon()).toBeVisible();
    expect(icon()).toHaveAccessibleName("This chat can use subagents");
    expect(icon()?.querySelector(".ri-group-line")).not.toBeNull();
    expect(icon()).toHaveTextContent("");
    await userEvent.setup().click(toggle());
    await waitFor(() => expect(toggle()).not.toBeChecked());
    expect(icon()).toBeNull();
    await ready();
    await userEvent.setup().click(toggle());
    await waitFor(() => expect(toggle()).toBeChecked());
    expect(f.writes).toEqual([{ ...assistantCliPermissions({ enabled: false }), riskAcknowledged: false }, { ...assistantCliPermissions({ enabled: true }), riskAcknowledged: false }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(icon()).toBeVisible();
  });

  it("a failed save reports the real error and leaves both checkbox and dock at server truth", async () => {
    const f = fakePort();
    f.fail("The owner grant was revoked.");
    const user = userEvent.setup();
    mount(f.port);
    await ready();
    await user.click(toggle());
    expect(await screen.findByRole("alert")).toHaveTextContent("The owner grant was revoked.");
    expect(toggle()).not.toBeChecked();
    expect(icon()).toBeNull();
  });

  it("renders a disabled owner-only control for non-owners while exposing the active grant in the dock", async () => {
    const f = fakePort({ enabled: true, canEdit: false });
    mount(f.port);
    await screen.findByText("Only the owner can change Full CLI access.");
    expect(toggle()).toBeDisabled();
    expect(toggle()).toHaveAccessibleDescription("On by default for the local owner. Allows shell commands, file edits, subagents and workflows. Personal MCP servers are on by default; turn them off here for any agent. Forced off in production and hosted environments; visitors and other admins never receive it. Lowering access stops affected answers immediately. Only the owner can change Full CLI access.");
    expect(toggle()).toBeChecked();
    expect(icon()).toBeVisible();
    expect(f.writes).toEqual([]);
  });

  it("locks the owner's switch with the server's env-lock reason instead of letting it snap back", async () => {
    const f = fakePort({ enabled: false, canEdit: true, unavailableReason: "Turned off on this computer by TOVU_AGENT_FORBID_BASH." });
    mount(f.port);
    await screen.findByText("Turned off on this computer by TOVU_AGENT_FORBID_BASH.");
    expect(toggle()).toBeDisabled();
    expect(f.writes).toEqual([]);
  });

  it("the dock refreshes on namespace notifications from another tab", async () => {
    const f = fakePort();
    mount(f.port);
    await ready();
    f.changeElsewhere(true);
    act(() => publishSettingsRefresh([SUBAGENTS_NAMESPACE]));
    await waitFor(() => expect(icon()).toBeVisible());
    f.changeElsewhere(false);
    act(() => publishSettingsRefresh([SUBAGENTS_NAMESPACE]));
    await waitFor(() => expect(icon()).toBeNull());
  });

  it("a read failure disables the control and exposes the actual error", async () => {
    const f = fakePort();
    mount({ ...f.port, read: async () => { throw new Error("Settings are unavailable."); } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Settings are unavailable.");
    expect(toggle()).toBeDisabled();
    expect(icon()).toBeNull();
  });

  it("concurrent toggles share one write lock and never request confirmation", async () => {
    const f = fakePort();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const port: AssistantSubagentsPort = { ...f.port, write: async input => { await pending; return f.port.write(input); } };
    let asks = 0;
    const { result } = renderHook(() => useAdminSubagents({ port }, { useConfirmation: () => ({
      confirm: async () => { asks++; return false; },
      dialog: { open: false, title: "", body: "", confirmLabel: "", onConfirm: () => {}, onCancel: () => {} },
    }) }));
    await waitFor(() => expect(result.current.settings?.canEdit).toBe(true));
    let first!: Promise<void>;
    act(() => {
      first = result.current.setEnabled({ enabled: true });
      void result.current.setEnabled({ enabled: true });
    });
    expect(asks).toBe(0);
    await act(async () => { finish(); await first; });
    expect(f.writes).toEqual([{ ...assistantCliPermissions({ enabled: true }), riskAcknowledged: false }]);
  });
});


it("hides cached ON after a failed refresh", async () => {
  const f = fakePort({ enabled: true, canEdit: true });
  mount(f.port);
  await ready();
  expect(icon()).toBeVisible();
  f.failRead("Settings are unavailable.");
  act(() => publishSettingsRefresh([SUBAGENTS_NAMESPACE]));
  await waitFor(() => expect(toggle()).toBeDisabled());
  expect(icon()).toBeNull();
});

it("the hook hides the icon for OFF, BYOK and other CLIs and reacts to runtime changes", async () => {
  const f = fakePort({ enabled: true, canEdit: false });
  const { rerender } = render(<SubagentsIndicator mode="byok" agentId="claude"
    useSettings={input => useAssistantSubagentsSettings({ ...input, port: f.port })} />);
  await waitFor(() => expect(icon()).toBeNull());
  rerender(<SubagentsIndicator mode="local-cli" agentId="claude"
    useSettings={input => useAssistantSubagentsSettings({ ...input, port: f.port })} />);
  await waitFor(() => expect(icon()).toBeVisible());
  rerender(<SubagentsIndicator mode="byok" agentId="claude"
    useSettings={input => useAssistantSubagentsSettings({ ...input, port: f.port })} />);
  expect(icon()).toBeNull();
  rerender(<SubagentsIndicator mode="local-cli" agentId="codex"
    useSettings={input => useAssistantSubagentsSettings({ ...input, port: f.port })} />);
  await waitFor(() => expect(icon()).toBeVisible());
});

it("translates the icon tooltip through the existing assistant dictionary", async () => {
  const f = fakePort({ enabled: true, canEdit: false });
  render(<SubagentsIndicator mode="local-cli" agentId="claude" t={key => translate({ locale: "es", key })}
    useSettings={input => useAssistantSubagentsSettings({ ...input, port: f.port })} />);
  expect(await screen.findByRole("button", { name: "Este chat puede usar subagentes" })).toBeInTheDocument();
});

it("uses a translated fallback when a subagent save fails without an error message", async () => {
  const f = fakePort({ enabled: true, canEdit: true });
  const port = { ...f.port, write: async () => { throw null; } };
  const { result } = renderHook(() => useAdminSubagents({ port, t: key => translate({ locale: "es", key }) }));
  await waitFor(() => expect(result.current.settings?.canEdit).toBe(true));
  await act(async () => { await result.current.setEnabled({ enabled: false }); });
  expect(result.current.saveError).toBe("no se pudo guardar el acceso de subagentes");
  expect(result.current.settings?.enabled).toBe(true);
});

it("describes the locked owner switch with the server's env-lock reason", async () => {
  const f = fakePort({ enabled: false, canEdit: true, unavailableReason: "Turned off on this computer by TOVU_AGENT_FORBID_BASH." });
  render(<AdminSubagents {...subagentsScreen} useAdminSubagentsHook={input => useAdminSubagents({ ...input, port: f.port })} />);
  await screen.findByText("Turned off on this computer by TOVU_AGENT_FORBID_BASH.");
  expect(toggle()).toHaveAccessibleDescription(expect.stringMatching(/Lowering access stops affected answers immediately\. Turned off on this computer by TOVU_AGENT_FORBID_BASH\.$/));
  expect(screen.queryByText("Only the owner can change Full CLI access.")).toBeNull();
});

it("shows the loading status until the grant arrives", () => {
  const f = fakePort();
  const port: AssistantSubagentsPort = { ...f.port, read: () => new Promise<AssistantSubagentsSettings>(() => {}) };
  render(<AdminSubagents {...subagentsScreen} useAdminSubagentsHook={input => useAdminSubagents({ ...input, port })} />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading Full CLI access…");
  expect(toggle()).toBeDisabled();
  expect(toggle()).not.toBeChecked();
});

it("disables the switch and shows Saving… while a write is in flight", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = fakePort({ enabled: true, canEdit: true });
  const port: AssistantSubagentsPort = { ...f.port, write: async input => { await hold; return f.port.write(input); } };
  render(<AdminSubagents {...subagentsScreen} useAdminSubagentsHook={input => useAdminSubagents({ ...input, port })} />);
  await ready();
  await userEvent.setup().click(toggle());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saving…"));
  expect(toggle()).toBeDisabled();
  await act(async () => { release(); });
  await ready();
  expect(screen.queryByText("Saving…")).toBeNull();
});


it("turning off one inherited MCP checkbox preserves sibling agents and other capabilities", async () => {
  const defaults = assistantCliPermissions({ enabled: true, capabilities: { web: false } });
  const byAgent = { claude: { capabilities: { shell: false } }, codex: { capabilities: { web: true } } };
  const raw = { enabled: defaults.enabled, capabilities: defaults.capabilities, byAgent };
  const initial = { ...raw, canEdit: true, agents: [{ id: "claude", name: "Claude" }, { id: "codex", name: "Codex" }] };
  let saved: AssistantSubagentsSettings = initial;
  mount({
    read: async () => saved,
    write: async ({ agentId, capabilities }) => {
      // Use the same sparse merge as the server, including the selected agent's overrides.
      const value = patchNativePermissionLayer({ raw, defaults, agentId, capabilities });
      saved = { ...initial, ...validateNativePermissionSnapshot({ value, capabilityKeys: CLI_CAPABILITY_KEYS }) };
      return saved;
    },
  });
  await ready();
  const claude = screen.getByRole("checkbox", { name: "Also use Claude's personal MCP servers." });
  const codex = screen.getByRole("checkbox", { name: "Also use Codex's personal MCP servers." });
  expect(claude).toBeChecked();
  expect(codex).toBeChecked();
  await userEvent.setup().click(claude);
  await waitFor(() => expect(claude).not.toBeChecked());
  expect(codex).toBeChecked();
  expect(toggle()).toBeChecked();
  expect(saved.capabilities).toEqual(defaults.capabilities);
  expect(saved.byAgent).toEqual({ ...byAgent, claude: { capabilities: { shell: false, userMcp: false } } });
});

it("shows tools provided here and saves personal MCP for only the selected agent", async () => {
  const f = fakePort({ enabled: true, canEdit: true, agents: [{ id: "claude", name: "Claude" }, { id: "antigravity", name: "Antigravity", writesPersonalConfig: true, inheritedRunKey: true }], byAgent: { claude: { capabilities: { userMcp: true } } } });
  mount(f.port);
  await ready();
  expect(screen.getByText("Tools provided here")).toBeVisible();
  expect(screen.getByText("Tovu and Jini tools, enabled plugin tools, and connected servers.")).toBeVisible();
  const claude = screen.getByRole("checkbox", { name: "Also use Claude's personal MCP servers." });
  const agy = screen.getByRole("checkbox", { name: "Also use Antigravity's personal MCP servers." });
  expect(claude).toBeChecked();
  expect(agy).not.toBeChecked();
  await userEvent.setup().click(agy);
  expect(f.writes).toEqual([]);
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("changes settings outside Tovu");
  expect(dialog).toHaveTextContent("Those servers can see this chat's run key while it runs.");
  await userEvent.setup().click(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(f.writes).toHaveLength(1));
  expect(f.writes[0]).toEqual({ enabled: true, agentId: "antigravity", capabilities: { userMcp: true }, riskAcknowledged: true });
  await waitFor(() => expect(agy).toBeChecked());
  expect(claude).toBeChecked();
  await ready();
  await userEvent.setup().click(agy);
  await waitFor(() => expect(f.writes).toHaveLength(2));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.writes[1]).toEqual({ enabled: true, agentId: "antigravity", capabilities: { userMcp: false }, riskAcknowledged: false });
  await waitFor(() => expect(agy).not.toBeChecked());
  expect(claude).toBeChecked();
});

it("declining personal MCP access writes nothing", async () => {
  const f = fakePort({ enabled: true, canEdit: true, agents: [{ id: "claude", name: "Claude" }] });
  mount(f.port); await ready();
  const personal = screen.getByRole("checkbox", { name: "Also use Claude's personal MCP servers." });
  await userEvent.setup().click(personal);
  await screen.findByRole("dialog");
  await userEvent.setup().click(screen.getByRole("button", { name: "Cancel" }));
  expect(f.writes).toEqual([]);
  expect(personal).not.toBeChecked();
});


it("a personal MCP request from chat identifies the missing owner controls", async () => {
  const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
  expect(execute).toBeDefined();
  if (!execute) throw new Error("The admin capability channel is unavailable.");
  await expect(execute("admin.set_agent_personal_mcp", { agentId: "claude", enabled: true }))
    .rejects.toThrow(/Open an admin chat/);
});


it("the chat toggle uses the existing Allow dialog and only changes the selected agent", async () => {
  const f = fakePort({ enabled: true, canEdit: true, agents: [
    { id: "claude", name: "Claude" }, { id: "codex", name: "Codex", writesPersonalConfig: true, inheritedRunKey: true },
  ], byAgent: { claude: { capabilities: { userMcp: true } } } });
  const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
  expect(execute).toBeDefined();
  if (!execute) throw new Error("The admin capability channel is unavailable.");
  const set = (enabled: boolean) => execute("admin.set_agent_personal_mcp", { agentId: "codex", enabled });
  render(<PersonalMcpChatControl t={(key) => key} port={f.port} />);
  await waitFor(async () => expect(await set(false)).toEqual({ agentId: "codex", enabled: false, status: "unchanged" }));

  await act(async () => { expect(await set(true)).toEqual({ agentId: "codex", enabled: false, status: "confirmation-required" }); });
  const dialog = await screen.findByRole("dialog", { name: "Allow personal MCP servers for Codex?" });
  expect(dialog).toHaveTextContent("changes settings outside Tovu");
  expect(dialog).toHaveTextContent("Those servers can see this chat's run key while it runs.");
  expect(f.writes).toEqual([]);
  await userEvent.setup().click(screen.getByRole("button", { name: "Cancel" }));
  expect(f.writes).toEqual([]);

  await act(async () => { await set(true); });
  await userEvent.setup().click(await screen.findByRole("button", { name: "Allow" }));
  await waitFor(() => expect(f.writes[0]).toEqual({ enabled: true, agentId: "codex", capabilities: { userMcp: true }, riskAcknowledged: true }));
  await waitFor(async () => expect(await set(true)).toMatchObject({ status: "unchanged", enabled: true }));
  await act(async () => { expect(await set(false)).toEqual({ agentId: "codex", enabled: false, status: "saved" }); });
  expect(f.writes[1]).toEqual({ enabled: true, agentId: "codex", capabilities: { userMcp: false }, riskAcknowledged: false });
  expect((await f.port.read({})).byAgent?.claude?.capabilities?.userMcp).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});
