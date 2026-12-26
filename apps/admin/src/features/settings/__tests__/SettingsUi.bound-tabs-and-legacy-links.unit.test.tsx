import { render, screen } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { bindSettingsUi } from "@jini-ai/admin/screens/settings/SettingsUi";
import { SettingsUi as AppSettingsUi, hooks as hostHooks, kit, deps } from "../SettingsUi";
import { BrowserAgentSettingsPanel } from "@jini-ai/admin/screens/webmcp/BrowserAgentSettingsPanel";
import { createAdminByokKeyPanelTranslator } from "@jini-ai/admin/shell/components/AdminByokKeyPanel.hooks";
import type { SettingsUiController } from "../hooks/use-settings-ui.hooks";
import type { SettingsSlice } from "@jini-ai/ui/panel-kit";
import { DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import { DEFAULT_INSTRUCTIONS, DEFAULT_PRIVACY } from "@jini-ai/admin/core/settings-tabs";
import { DEFAULT_INTERFACE, DEFAULT_LOCALE } from "../../../lib/admin-settings-defaults";
import { DEFAULT_NOTIFICATIONS_PREFERENCES as DEFAULT_NOTIFICATIONS } from "@jini-ai/ui";
import { loadNamespaceValues, saveChangedEntries } from "@/lib/ledger-slice";
import { useTovuExecutionPolicy } from "@/hooks/use-tovu-execution-policy.hooks";

vi.mock("@/lib/ledger-slice", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/ledger-slice")>();
  return { ...actual, loadNamespaceValues: vi.fn(actual.loadNamespaceValues), saveChangedEntries: vi.fn(actual.saveChangedEntries) };
});

function slice<T>(value: T): SettingsSlice<T> {
  return { value, onChange: vi.fn(), loadError: null, saveState: { status: "idle" }, refresh: vi.fn(async () => {}) };
}

const controller: SettingsUiController = {
  memoryTopTab: "memories", setMemoryTopTab: vi.fn(),
  port: { detectLocalAgents: async () => [], testConnection: async () => ({ ok: true }) },
  execution: slice(DEFAULT_EXECUTION_CONFIG), instructions: slice(DEFAULT_INSTRUCTIONS),
  notifications: slice(DEFAULT_NOTIFICATIONS), privacy: slice(DEFAULT_PRIVACY),
  language: slice(DEFAULT_LOCALE), interface: slice(DEFAULT_INTERFACE),
  loading: false, loadError: null, save: { status: "idle" },
};
const hooks = {
  useSettingsUiHook: () => controller,
  useExecutionPolicy: (input: Parameters<typeof useTovuExecutionPolicy>[0]) => useTovuExecutionPolicy(input, { desktop: true }),
  useAdminExecutionCredentialHook: () => ({
    stored: null, apiKeyStoredExternally: false, apiKeyPlaceholder: undefined,
    storedKeyIsForOtherEndpoint: false, canDiscoverModels: true,
    saveState: { status: "idle" as const }, settingsSaveState: { status: "idle" as const },
    canSaveKey: false, saveKey: vi.fn(async () => {}), saveSettings: vi.fn(async () => {}),
    legacyKey: null, migrateLegacyKey: vi.fn(async () => {}), dismissLegacyPrompt: vi.fn(),
  }),
};

const SettingsUi = bindSettingsUi({ hooks: { ...hostHooks, ...hooks }, kit, deps });

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

it("supplies the original browser panel and BYOK translator factory", () => {
  expect(kit.BrowserAgentSettingsPanel).toBe(BrowserAgentSettingsPanel);
  expect(deps.createAdminByokKeyPanelTranslator).toBe(createAdminByokKeyPanelTranslator);
});

it("renders the bound tabs inline and keeps tab navigation in the current history entry", async () => {
  window.history.replaceState(null, "", "/admin/settings?tab=instructions");
  const length = window.history.length;
  const user = userEvent.setup();
  const { container } = render(<SettingsUi tabId="instructions" />);
  expect(container.querySelector(".settings-page")).toBeInTheDocument();
  expect(container.querySelector(".jini-tabbed-dialog--inline")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /open as dialog/i })).not.toBeInTheDocument();
  expect(screen.getByTestId("settings-dialog-nav-instructions")).toBeInTheDocument();

  await user.click(screen.getByTestId("settings-dialog-nav-language"));

  expect(window.location.search).toBe("?tab=language");
  expect(window.history.length).toBe(length);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it.each([
  ["skills", "/admin/addons/skills", ""],
  ["appearance", "/admin/admin-ui", "?tab=appearance"],
])("replaces the legacy %s deep link", (tabId, pathname, search) => {
  window.history.replaceState(null, "", `/admin/settings?tab=${tabId}`);
  const length = window.history.length;

  render(<SettingsUi tabId={tabId} />);

  expect(window.location.pathname).toBe(pathname);
  expect(window.location.search).toBe(search);
  expect(window.history.length).toBe(length);
});

it("opens the Storage tab from its URL and saves an off value to the workspace ledger", async () => {
  vi.spyOn(hostHooks, "useSettingsUiHook").mockImplementation(hooks.useSettingsUiHook);
  vi.spyOn(hostHooks, "useExecutionPolicy").mockImplementation(hooks.useExecutionPolicy);
  vi.spyOn(hostHooks, "useAdminExecutionCredentialHook").mockImplementation(hooks.useAdminExecutionCredentialHook);
  vi.mocked(loadNamespaceValues).mockResolvedValue(new Map([["disposableRetentionDays", 60]]));
  vi.mocked(saveChangedEntries).mockResolvedValue(["disposableRetentionDays"]);
  window.history.replaceState(null, "", "/admin/settings?tab=storage");
  const user = userEvent.setup();
  render(<AppSettingsUi tabId="storage" />);
  expect(screen.getByTestId("settings-dialog-nav-storage")).toBeInTheDocument();
  expect(screen.getByTestId("settings-dialog-nav-agent-behavior")).toBeInTheDocument();
  expect(screen.getByTestId("settings-dialog-nav-privacy")).toBeInTheDocument();
  const days = await screen.findByRole("spinbutton", { name: "Keep for (days)" });
  expect(days).toHaveValue(60);
  await user.clear(days);
  await user.type(days, "0");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(saveChangedEntries).toHaveBeenCalledWith({
    namespace: "core.storage", scope: "workspace",
    candidates: [{ key: "disposableRetentionDays", valueJson: 0, changed: true }],
  });
  await user.click(screen.getByTestId("settings-dialog-nav-language"));
  expect(window.location.search).toBe("?tab=language");
});
