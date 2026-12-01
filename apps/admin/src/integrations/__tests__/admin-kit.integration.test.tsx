import { describe, expect, it } from "vitest";
import { Icon as UiIcon, useT as useUiT, SETTINGS_DIALOG_DICTIONARIES, DEFAULT_NOTIFICATIONS_PREFERENCES } from "@jini-ai/ui";
import { UNREACHABLE_RETRY_DELAYS_MS, LOCAL_BACKUP_PRINCIPAL_ID } from "@jini-ai/ui/panel-kit";
import { defaultConversationListHooks, useT as useChatT } from "@jini-ai/chat/react";
import { Icon, SettingsDialogShell, useAdminKitValues, type SettingsDialogTab as KitSettingsDialogTab } from "@jini-ai/admin/react/kit";
import { SettingsDialogShell as UiSettingsDialogShell, type SettingsDialogTab as UiSettingsDialogTab, type TabbedDialogTab } from "@jini-ai/ui";
import { render, renderHook, screen } from "@/__tests__/render-with-jini-kits";
import { adminKit } from "../jini-kits";
import { useHostAdminLocale } from "@/hooks/admin-locale-dependencies.hooks";

/** The host half of A-K2-0a: Tovu supplies the kit's `Icon`, UI translator and plain values. These pin
 *  WHICH implementations it supplies, since `satisfies AdminKit` only checks their shapes. */
describe("Tovu's admin kit: Icon, UI translator and values", () => {
  it("renders Markdown through the host kit's string adapter", () => {
    const container = document.createElement("div");
    container.innerHTML = adminKit.values.renderMarkdownToSafeHtml("## Saved\n\n**Ready** and [guide](https://example.test/guide)");
    expect(container.querySelector("h2")?.textContent).toBe("Saved");
    expect(container.querySelector("strong")?.textContent).toBe("Ready");
    expect(container.querySelector("a")?.textContent).toBe("guide");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.test/guide");
  });

  it("supplies ui's own Icon, and the kit facade renders it", () => {
    expect(adminKit.components.Icon).toBe(UiIcon);
    const { container } = render(<Icon name="settings" aria-label="Settings glyph" />);
    expect(container.querySelector('svg[aria-label="Settings glyph"]')).not.toBeNull();
  });

  it("supplies the UI translator, never chat's", () => {
    expect(adminKit.hooks.useT).toBe(useUiT);
    expect(adminKit.hooks.useT).not.toBe(useChatT);
  });

  it("passes ui's values through by identity, never copies", () => {
    expect(adminKit.values.SETTINGS_DIALOG_DICTIONARIES).toBe(SETTINGS_DIALOG_DICTIONARIES);
    expect(adminKit.values.DEFAULT_NOTIFICATIONS_PREFERENCES).toBe(DEFAULT_NOTIFICATIONS_PREFERENCES);
    expect(adminKit.values.UNREACHABLE_RETRY_DELAYS_MS).toBe(UNREACHABLE_RETRY_DELAYS_MS);
    expect(adminKit.values.LOCAL_BACKUP_PRINCIPAL_ID).toBe(LOCAL_BACKUP_PRINCIPAL_ID);
    const { result } = renderHook(() => useAdminKitValues());
    expect(result.current).toBe(adminKit.values);
  });
});

describe("Tovu's admin kit: the one host locale hook (P12 #6.T, F6.3)", () => {
  it("the kit slot holds the same function App's required useAdminLocaleHook prop receives", () => {
    // main.tsx passes useHostAdminLocale to <App>; a second binding here could disagree on scope or key.
    expect(adminKit.hooks.useAdminLocale).toBe(useHostAdminLocale);
  });
});

/** P12 #8 (F8.4): the kit's `SettingsDialogTab` is a structural mirror of `@jini-ai/ui`'s
 *  `SettingsDialogTab` (= `TabbedDialogTab`). Two declarations on purpose; these assignments keep them
 *  in sync at typecheck time. Mutation `kit-tab-panel-field-rename` (kit `panel` -> `content`) fails here. */
type Assignable<A, B> = [A] extends [B] ? true : false;
type KitOverviewTab = KitSettingsDialogTab<"overview">;
type UiOverviewTab = UiSettingsDialogTab<"overview">;
const kitToUi: Assignable<KitOverviewTab, UiOverviewTab> = true;
const uiToKit: Assignable<UiOverviewTab, KitOverviewTab> = true;
const kitToTabbed: Assignable<KitOverviewTab, TabbedDialogTab<"overview">> = true;
const tabbedToKit: Assignable<TabbedDialogTab<"overview">, KitOverviewTab> = true;
const overviewTab: KitOverviewTab = { id: "overview", label: "Overview", panel: <p>Overview panel body</p> };
const overviewAsUi: UiOverviewTab = overviewTab;
const overviewBackToKit: KitOverviewTab = overviewAsUi;

describe("Tovu's admin kit: SettingsDialogTab mirrors the UI owner (P12 #8, F8.4)", () => {
  it("binds ui's own SettingsDialogShell, and the kit facade renders a kit-typed tab's panel", () => {
    expect([kitToUi, uiToKit, kitToTabbed, tabbedToKit]).toEqual([true, true, true, true]);
    expect(overviewBackToKit).toBe(overviewTab);
    expect(adminKit.components.SettingsDialogShell).toBe(UiSettingsDialogShell);
    const { getByText } = render(<SettingsDialogShell tabs={[overviewTab]} presentation="inline" />);
    expect(getByText("Overview panel body")).not.toBeNull();
  });
});

describe("conversation switcher kit binding", () => {
  const fixture = {
    conversations: [{ id: "draft-review-7", title: "Draft review" }],
    activeConversationId: "draft-review-7",
    onSelect: () => {},
    onCreate: () => {},
  };
  const List = adminKit.chat.ConversationList;

  it("uses the custom translator with a complete hook bundle", () => {
    const hooks = {
      ...defaultConversationListHooks,
      useT: () => (key: string) => key === "Conversations" ? "Gespräche" : key,
    };
    render(<List {...fixture} hooks={hooks} />);
    expect(screen.getByRole("button", { name: "Gespräche — Draft review" })).toHaveAttribute("aria-expanded", "false");
  });

  it("uses the default conversation switcher when the dock omits its hook bundle", () => {
    render(<List {...fixture} />);
    expect(screen.getByRole("button", { name: "Conversations — Draft review" })).toHaveAttribute("aria-expanded", "false");
  });

  it.each([
    ["null", null],
    ["only a view hook", { useConversationListView: defaultConversationListHooks.useConversationListView }],
    ["only a translator", { useT: () => () => "Not the default translator" }],
  ] as const)("keeps the default switcher when given %s", (_label, hooks) => {
    // Includes malformed runtime input crossing the admin kit's opaque host seam.
    render(<List {...fixture} hooks={hooks as object} />);
    expect(screen.getByRole("button", { name: "Conversations — Draft review" })).toHaveAttribute("aria-expanded", "false");
  });
});
