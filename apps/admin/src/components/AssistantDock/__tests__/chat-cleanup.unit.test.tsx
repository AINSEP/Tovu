import { cleanup, render, screen } from "@/__tests__/render-with-jini-kits";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatSettingsDialog, ConversationTitle, defaultConversationListHooks } from "@jini-ai/chat/react";

import { useDockChatCleanup, useWiredChatCleanup } from "@/hooks/assistant-chats-dependencies.hooks";
import { DOCK_CHAT_CLEANUP_KIT } from "../chat-cleanup-kit";
import type { ChatCleanupClient, WiredChatCleanup } from "@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks";
import { HttpError } from "@/lib/assistant-chats";
import { createChatI18nAdapter } from "@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n";
import { CHAT_I18N_HOST_FIELDS } from "@/app-i18n";
import { CHAT_TOOL_CALL_OPTIONS, DEFAULT_CHAT_DISPLAY } from "@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences";
import { REPLY_LENGTH_OPTIONS } from "@jini-ai/admin/shell/components/AssistantDock/assistant-runtime-preferences";
import { ChatCleanupPanel, ChatCleanupSelectionActions } from "@jini-ai/chat/react/chat-cleanup/ChatCleanupPanel";
import { chatCleanupCopy } from "../chat-cleanup-copy";
import { DockCleanupHeader } from "@jini-ai/admin/shell/components/AssistantDock/DockCleanupHeader";
import { DockHeader } from "@jini-ai/admin/shell/components/AssistantDock/DockHeader";

/**
 * @file The dock's chat cleanup: the age chooser's server-counted preview, the token-bound apply,
 * the visible confirmation in front of delete-selected (owner rule d), and the dock taking its list
 * and cleanup hooks only from its props. The dock path is the one `DockChatPane` mounts: one cleanup
 * instance whose broom toggle and age cleanup sit in the More settings dialog (`displayExtra`) and whose
 * ticking, pins and "Delete selected"/"Done" feed `@jini-ai/admin`'s `DockHeader` through
 * `DockCleanupHeader`'s `conversationTools` slot. The real `/api/assistant/chats` client is never reached:
 * every test hands `useWiredChatCleanup` a fake client.
 */

afterEach(() => cleanup());

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const COPY = chatCleanupCopy({ t: ({ key }) => key, locale: "en", untitled: "Untitled" });

function fakeClient(overrides: Partial<ChatCleanupClient> = {}): ChatCleanupClient {
  return {
    setPinned: vi.fn(async ({ id, pinned }: { id: string; pinned: boolean }) => ({ id, pinned })),
    preview: vi.fn(async () => ({ count: 7, bytes: 2048, kept: [{ id: "p1", title: "Launch notes", reason: "pinned" }], previewToken: "tok-1" })),
    apply: vi.fn(async () => ({ deleted: ["a"], kept: [] })),
    deleteSelected: vi.fn(async ({ ids }: { ids: readonly string[] }) => ({ deleted: [...ids], kept: [] })),
    ...overrides,
  };
}

function Harness({ client, confirm }: { client: ChatCleanupClient; confirm: (required: { dialog: { title: string; body: string; confirmLabel: string; tone: "danger" } }) => Promise<boolean> }) {
  const chatCleanup = useWiredChatCleanup({ client, kit: { Button: "button" }, copy: COPY, clock: () => NOW });
  return <>
    <button type="button" onClick={() => chatCleanup.select({ ids: ["a", "b"] })}>pick</button>
    <ChatCleanupPanel cleanup={chatCleanup} confirm={confirm} />
    <ChatCleanupSelectionActions cleanup={chatCleanup} confirm={confirm} />
  </>;
}

async function previewOlderThan({ days }: { days: string }) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Clean up chats" }));
  const input = screen.getByLabelText("Delete chats older than this many days");
  await user.clear(input);
  await user.type(input, days);
  await user.click(screen.getByRole("button", { name: "Show what would be deleted" }));
  return user;
}

/** A wired cleanup with inert actions, for the header tests. */
function fakeWired(): WiredChatCleanup {
  return {
    listHooks: defaultConversationListHooks,
    kit: { Button: "button" }, copy: COPY, open: false, setOpen: vi.fn(), olderThanDays: 90, setOlderThanDays: vi.fn(),
    selectedIds: [], select: vi.fn(), togglePin: vi.fn(), visibleConversations: ({ conversations }) => conversations,
    useDialog: () => ({ state: "preview", count: 0, bytes: 0, kept: [], preview: vi.fn(), choose: vi.fn(), apply: vi.fn() }),
    deleteSelected: vi.fn(), error: null,
  };
}

/** The header props `chatPaneChromeProps` hands `DockCleanupHeader`, around a given cleanup instance. */
function headerProps({ chatCleanup }: { chatCleanup: WiredChatCleanup }) {
  return {
    DockHeader, ChatCleanupSelectionActions, chatCleanup,
    chats: { conversations: [{ id: "c1", title: "Plan", pinned: false } as never], activeId: null, select: vi.fn(), create: vi.fn(), remove: vi.fn(), rename: vi.fn() },
    activeTitle: "Tovu assistant", mode: "local-cli" as const, agentId: "claude", locale: "en", t: ({ key }: { key: string }) => key,
    chatI18n: createChatI18nAdapter({ ...CHAT_I18N_HOST_FIELDS, locale: "en" }), conversationDelete: { confirm: vi.fn(async () => true) },
    chatDisplay: { preferences: DEFAULT_CHAT_DISPLAY, update: vi.fn(), saveFailed: false }, agentPlugins: { mode: "auto" as const, update: vi.fn(), saveFailed: false },
    onMoreSettings: undefined, empty: false, toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: REPLY_LENGTH_OPTIONS,
    translateAiAssistant: ({ key }: { key: string }) => key, useSubagentsSettingsHook: () => ({ tooltipKey: null }), ConversationTitle,
  };
}

/** The More settings dialog as `DockChatPane` mounts it: the dock's own cleanup hook, its panel as `displayExtra`. */
function DockSettingsHarness() {
  const chatCleanup = useDockChatCleanup({ t: ({ key }) => key, locale: "en", untitled: "Untitled" });
  return <ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={{ enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() }}
    displayExtra={<ChatCleanupPanel cleanup={chatCleanup} confirm={vi.fn(async () => true)} />} />;
}

describe("chat cleanup", () => {
  it("dialog shows the server count before deleting", async () => {
    const client = fakeClient();
    render(<Harness client={client} confirm={vi.fn(async () => true)} />);
    const user = await previewOlderThan({ days: "30" });
    expect(client.preview).toHaveBeenCalledWith({ before: NOW - 30 * DAY });
    expect(screen.getByText(/Chats to delete: 7/)).toBeTruthy();
    expect(client.apply).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete these chats" }));
    expect(client.apply).toHaveBeenCalledWith({ previewToken: "tok-1" });
  });

  it("kept items are named", async () => {
    render(<Harness client={fakeClient()} confirm={vi.fn(async () => true)} />);
    await previewOlderThan({ days: "90" });
    expect(screen.getByText("Launch notes: Pinned")).toBeTruthy();
  });

  it("an expired preview goes back to choosing", async () => {
    const expired = new HttpError({ status: 409, statusText: "Conflict" }, { code: "PREVIEW_EXPIRED" });
    const client = fakeClient({ apply: vi.fn(async () => { throw expired; }) });
    render(<Harness client={client} confirm={vi.fn(async () => true)} />);
    const user = await previewOlderThan({ days: "90" });
    await user.click(screen.getByRole("button", { name: "Delete these chats" }));
    expect(screen.getByText("This preview expired. Choose again to see what would be deleted.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Choose again" }));
    expect(screen.getByRole("button", { name: "Show what would be deleted" })).toBeTruthy();
  });

  it("delete-selected waits for the visible confirmation", async () => {
    const client = fakeClient();
    const confirm = vi.fn(async () => false);
    render(<Harness client={client} confirm={confirm} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Clean up chats" }));
    await user.click(screen.getByRole("button", { name: "pick" }));
    await user.click(screen.getByRole("button", { name: "Delete selected (2)" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(client.deleteSelected).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    await user.click(screen.getByRole("button", { name: "Delete selected (2)" }));
    expect(client.deleteSelected).toHaveBeenCalledTimes(1);
    expect(client.deleteSelected).toHaveBeenCalledWith({ ids: ["a", "b"], confirm: true });
  });

  // Chrome check, 2026-11-29: "Done" left the ticks in place, so the next "Clean up chats" reopened
  // with old rows already ticked and counted in "Delete selected".
  it("Done clears the ticks, so ticking starts empty next time", async () => {
    render(<Harness client={fakeClient()} confirm={vi.fn(async () => true)} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Clean up chats" }));
    await user.click(screen.getByRole("button", { name: "pick" }));
    expect(screen.getByRole("button", { name: "Delete selected (2)" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Clean up chats" }));
    expect(screen.getByRole("button", { name: "Delete selected (0)" })).toBeTruthy();
  });

  it("names a refused selected delete as unconfigured in the panel's alert", async () => {
    const refused = new HttpError({ status: 503, statusText: "Service Unavailable" }, { code: "NOT_CONFIGURED" });
    const client = fakeClient({ deleteSelected: vi.fn(async () => { throw refused; }) });
    render(<Harness client={client} confirm={vi.fn(async () => true)} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Clean up chats" }));
    await user.click(screen.getByRole("button", { name: "pick" }));
    await user.click(screen.getByRole("button", { name: "Delete selected (2)" }));
    // Both halves read the one cleanup's error: the list foot under the ticks and the settings panel.
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent)).toEqual([COPY.errors.notConfigured, COPY.errors.notConfigured]);
  });

  it("uses injected hooks", async () => {
    const useConversationListView = vi.fn(defaultConversationListHooks.useConversationListView);
    const togglePin = vi.fn();
    const fake: WiredChatCleanup = { ...fakeWired(), listHooks: { ...defaultConversationListHooks, useConversationListView }, togglePin };
    render(<DockCleanupHeader {...headerProps({ chatCleanup: fake })} />);
    expect(useConversationListView).toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Chats" }));
    // The pin is an icon with a short tooltip (owner, 2026-11-29: it was a filled "Pin" text button).
    const pin = screen.getByRole("button", { name: "Pin Plan" });
    expect(pin.textContent).toBe("");
    expect(pin.getAttribute("title")).toBe("Pin");
    expect(pin.querySelector("svg")).toBeTruthy();
    await user.click(pin);
    expect(togglePin).toHaveBeenCalledWith({ id: "c1", pinned: true });
  });

  // Owner, 2026-11-29: "Clean up chats" rendered as a large filled text button in the dock header
  // among its small icons. It moved into the More settings dialog as a broom with a tooltip.
  it("the dock header carries no cleanup button", async () => {
    const fake = { ...fakeWired(), open: false };
    render(<DockCleanupHeader {...headerProps({ chatCleanup: fake })} />);
    expect(screen.queryByRole("button", { name: "Clean up chats" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Chats" }));
    expect(screen.queryByRole("button", { name: "Clean up chats" })).toBeNull();
    expect(screen.queryByTestId("conversation-selection-actions")).toBeNull();
  });

  it("ticking mode puts Delete selected and Done at the foot of the chat list", async () => {
    const setOpen = vi.fn();
    render(<DockCleanupHeader {...headerProps({ chatCleanup: { ...fakeWired(), open: true, setOpen } })} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Chats" }));
    const foot = screen.getByTestId("conversation-selection-actions");
    expect(foot.querySelector("button")?.textContent).toBe("Delete selected (0)");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  // Real-app bug (merge-23 UI check): "Clean up chats" rendered but opened nothing. Every test above
  // hands the panel a native `"button"`; the app hands it `@jini-ai/ui-kit`'s `Button`, whose contract
  // is `onPress`, so the panel's `onClick` was dropped. These two mount the kit the app mounts.
  it("the More settings dialog holds the broom, which opens the age cleanup with the dock's own hook", async () => {
    render(<DockSettingsHarness />);
    const broom = screen.getByRole("button", { name: "Clean up chats" });
    expect(broom.getAttribute("title")).toBe("Clean up chats");
    expect(broom.querySelector("svg")).toBeTruthy();
    await userEvent.setup().click(broom);
    expect(broom.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Delete chats older than this many days")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show what would be deleted" })).toBeTruthy();
  });

  it("the dock's kit buttons drive the server preview", async () => {
    const client = fakeClient();
    function KitHarness() {
      const chatCleanup = useWiredChatCleanup({ client, kit: DOCK_CHAT_CLEANUP_KIT, copy: COPY, clock: () => NOW });
      return <ChatCleanupPanel cleanup={chatCleanup} confirm={vi.fn(async () => true)} />;
    }
    render(<KitHarness />);
    await previewOlderThan({ days: "30" });
    expect(client.preview).toHaveBeenCalledWith({ before: NOW - 30 * DAY });
  });
});

it("translates the fallback for an unfamiliar cleanup retention reason", () => {
  const copy = chatCleanupCopy({ t: ({ key }) => `[translated] ${key}`, locale: "en", untitled: "Untitled" });
  expect(copy.reason({ reason: "held-by-policy" })).toBe("[translated] Not checked");
});

it("keeps a non-actionable cleanup button accessible without an expanded state", async () => {
  const CleanupButton = DOCK_CHAT_CLEANUP_KIT.Button;
  render(<CleanupButton type="button" disabled>Cleanup unavailable</CleanupButton>);
  const button = screen.getByRole("button", { name: "Cleanup unavailable" });
  expect(button).toBeDisabled();
  expect(button).not.toHaveAttribute("aria-expanded");
  await userEvent.click(button);
  expect(button).toBeDisabled();
});

it("preserves false and true expanded states and removes the attribute when omitted", () => {
  const CleanupButton = DOCK_CHAT_CLEANUP_KIT.Button;
  const { rerender } = render(<CleanupButton type="button" aria-expanded={false}>Clean up chats</CleanupButton>);
  expect(screen.getByRole("button", { name: "Clean up chats" })).toHaveAttribute("aria-expanded", "false");

  rerender(<CleanupButton type="button" aria-expanded={true}>Clean up chats</CleanupButton>);
  expect(screen.getByRole("button", { name: "Clean up chats" })).toHaveAttribute("aria-expanded", "true");

  rerender(<CleanupButton type="button">Clean up chats</CleanupButton>);
  expect(screen.getByRole("button", { name: "Clean up chats" })).not.toHaveAttribute("aria-expanded");
});

// The cleanup asks for a look with `data-variant`; the dock's kit button must pass it on, or every
// action ("Preview", "Done") paints as the filled primary the owner rejected (2026-11-29).
it("maps the cleanup's data-variant onto the kit Button variant and falls back to the kit default", () => {
  const CleanupButton = DOCK_CHAT_CLEANUP_KIT.Button;
  render(<>
    <CleanupButton type="button" data-variant="danger">Delete selected</CleanupButton>
    <CleanupButton type="button" data-variant="ghost">Done</CleanupButton>
    <CleanupButton type="button" data-variant="loud">Unknown</CleanupButton>
  </>);
  expect(screen.getByRole("button", { name: "Delete selected" })).toHaveAttribute("data-jini-variant", "danger");
  expect(screen.getByRole("button", { name: "Done" })).toHaveAttribute("data-jini-variant", "ghost");
  expect(screen.getByRole("button", { name: "Unknown" })).toHaveAttribute("data-jini-variant", "primary");
});

it("uses the generic retention label even when an unfamiliar reason names an object property", () => {
  const copy = chatCleanupCopy({ t: ({ key }) => `[translated] ${key}`, locale: "en", untitled: "Untitled" });
  expect(copy.reason({ reason: "constructor" })).toBe("[translated] Not checked");
});
