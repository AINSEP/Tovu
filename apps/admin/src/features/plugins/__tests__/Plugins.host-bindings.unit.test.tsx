import { cleanup, render, screen } from "@/__tests__/render-with-jini-kits";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { bindPlugins } from "@jini-ai/admin/screens/plugins/Plugins";
import type { ProviderSettingsCard, ProviderSettingsController } from "@jini-ai/plugins/react/PluginProviderSettingsDialog";
import { Plugins } from "../Plugins";

vi.mock("@jini-ai/admin/screens/plugins/Plugins", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/admin/screens/plugins/Plugins")>();
  return { ...actual, bindPlugins: vi.fn(actual.bindPlugins) };
});

afterEach(() => cleanup());

/**
 * @file The host's provider-settings dialog binding in `Plugins.tsx`: Tovu's kit, its legacy-key
 * wording, and the focus hook bound to the page's `document`. The screen only mounts it once a
 * plugin's settings are open, so the bound pieces are taken from the `bindPlugins` call itself.
 */
const CARD: ProviderSettingsCard = {
  pluginId: "posthog", store: "site", appliesAt: "now", usedByThisSite: true, usedBy: [], legacyCredential: true,
  fields: [{ name: "apiKey", label: "API key", secret: true, required: true, saved: false }],
};

it("opens Tovu's settings dialog with the legacy-key notice and focuses the first field once the card loads", () => {
  expect(Plugins).toBeTypeOf("function");
  const { kit, hooks } = vi.mocked(bindPlugins).mock.calls[0]![0];
  const Dialog = kit.PluginProviderSettingsDialog;
  const settings: ProviderSettingsController = {
    card: null, values: {}, setValue: vi.fn(), save: vi.fn(async () => true), useSavedKey: vi.fn(async () => true),
    saving: false, error: null, t: (key) => key,
  };
  let loaded: ProviderSettingsCard | null = null;
  const useSettings = vi.fn(() => ({ ...settings, card: loaded }));
  const props: ComponentProps<typeof Dialog> = {
    plugin: { id: "posthog", name: "PostHog" } as ComponentProps<typeof Dialog>["plugin"],
    agentHandleBase: "plugins-posthog", onClose: vi.fn(), onSaved: vi.fn(),
    useSettings, useProviderSettingsFocusHook: hooks.useProviderSettingsFocus,
  };

  // As in the app: the dialog opens (and the kit's dialog takes focus) before the card has loaded.
  const { rerender } = render(<Dialog {...props} />);
  loaded = CARD;
  rerender(<Dialog {...props} />);

  expect(useSettings).toHaveBeenCalledWith({ pluginId: "posthog" });
  expect(screen.getByRole("note")).toHaveTextContent("A key for this plugin was saved in an older format that Tovu no longer reads. Enter it again here and save.");
  expect(document.activeElement).toBe(screen.getByLabelText(/API key/, { selector: "input" }));
});
