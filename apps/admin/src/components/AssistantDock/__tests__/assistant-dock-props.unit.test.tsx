import { useT } from "@jini-ai/chat/react";
import { isDesktopAdmin } from "../../../features/settings/ai-agent-presentation";
import { screen } from "@testing-library/react";
import { render } from "@/__tests__/chat-surfaces-render";
import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { NativeToolPolicyInput } from "@jini-ai/core/contracts/agents";

import { PushToTalkMicButton } from "../../../features/voice-input/PushToTalkMicButton";
import { composerFooterLeading, executionChatPaneProps, folderWindowOpenElsewhere, optionalChatPaneProps, voiceFooterAccessory } from "@jini-ai/admin/shell/components/AssistantDock/assistant-dock-props";
import { FolderPathButton } from "@jini-ai/admin/shell/components/AssistantDock/FolderPathButton";

/**
 * @file The pure prop builders `AssistantDock.tsx` hands to `ChatPane` and its header, on every
 * branch. The dock-level wiring is pinned in `components/__tests__/AssistantDock.unit.test.tsx`
 * ("AssistantDock optional ChatPane props").
 */

describe("optionalChatPaneProps", () => {
  it("passes on each of the four props that holds a value", () => {
    const agents = [{ id: "claude", name: "Claude Code" }];
    const refreshSignal = { loadMessages: vi.fn(async () => []), visibility: document, focus: window };
    expect(optionalChatPaneProps({ agents, conversationId: "conv-1", refreshSignal, composerHistoryScope: "admin-1" }))
      .toEqual({ agents, conversationId: "conv-1", refreshSignal, composerHistoryScope: "admin-1" });
  });

  it("omits every key whose value is empty, rather than passing it as undefined or null", () => {
    expect(optionalChatPaneProps({ agents: undefined, conversationId: null, refreshSignal: undefined, composerHistoryScope: undefined })).toEqual({});
  });

  it("keeps the signed-in admin's history scope in a new chat that has no conversation yet", () => {
    expect(optionalChatPaneProps({ agents: undefined, conversationId: null, refreshSignal: undefined, composerHistoryScope: "admin-1" }))
      .toEqual({ composerHistoryScope: "admin-1" });
  });

  it("treats an empty conversation id and an empty principal id as absent", () => {
    expect(Object.keys(optionalChatPaneProps({ agents: undefined, conversationId: "", refreshSignal: undefined, composerHistoryScope: "" }))).toEqual([]);
  });
});

describe("executionChatPaneProps", () => {
  it("names the API row for BYOK and passes the native-tool policy on when it holds a value", () => {
    const nativeToolPolicy: NativeToolPolicyInput = { nativeToolAccess: true, cliParity: true, permissionMode: "restricted", nativeCapabilities: { shell: true } };
    expect(executionChatPaneProps({ mode: "byok", nativeToolPolicy })).toEqual({ executionMode: "api", nativeToolPolicy });
  });

  it("names the local row for every other mode and omits an absent policy rather than passing undefined", () => {
    const props = executionChatPaneProps({ mode: "local", nativeToolPolicy: undefined });
    expect(props).toEqual({ executionMode: "local" });
    expect(Object.keys(props)).toEqual(["executionMode"]);
  });
});

describe("voiceFooterAccessory", () => {
  const Mic = ({ onTranscript }: { onTranscript: (text: string) => void }) =>
    <PushToTalkMicButton onTranscript={onTranscript} voicePort={null} />;

  it("mounts the push-to-talk button, wired to the transcript sink, when voice input is on", () => {
    const onTranscript = vi.fn();
    const slot = voiceFooterAccessory({ kit: { PushToTalkMicButton: Mic }, enabled: true, onTranscript });
    expect(isValidElement(slot) && slot.type).toBe(Mic);
    expect(isValidElement<{ onTranscript: unknown }>(slot) && slot.props.onTranscript).toBe(onTranscript);
  });

  it("shows no mic at all when voice input is off (owner 2026-10-30: hidden, not deleted)", () => {
    expect(voiceFooterAccessory({ kit: { PushToTalkMicButton: Mic }, enabled: false, onTranscript: vi.fn() })).toBeUndefined();
  });
});

describe("composerFooterLeading", () => {
  const picker = { available: true, picking: false, pickFolder: vi.fn() };
  const mic = <span>mic</span>;

  it("passes only the mic (or nothing) through while the folder dialog is unavailable here", () => {
    expect(composerFooterLeading({ kit: { FolderPathButton, chat: { useT } }, folderPicker: { ...picker, available: false }, voice: mic })).toBe(mic);
    expect(composerFooterLeading({ kit: { FolderPathButton, chat: { useT } }, folderPicker: { ...picker, available: false }, voice: undefined })).toBeUndefined();
  });

  it("puts the folder button first, right after +, wired to the picker, then the mic", () => {
    const slot = composerFooterLeading({ kit: { FolderPathButton, chat: { useT } }, folderPicker: { ...picker, picking: true }, voice: mic });
    const children = isValidElement<{ children: unknown[] }>(slot) ? slot.props.children : [];
    const [button, voice] = children as [unknown, unknown];
    expect(isValidElement(button) && button.type).toBe(FolderPathButton);
    expect(isValidElement<{ picking: boolean; onPick: unknown }>(button) && [button.props.picking, button.props.onPick]).toEqual([true, picker.pickFolder]);
    expect(voice).toBe(mic);
  });

  // Owner bug 11-01 (ui-look-4): the note floated over the composer's text area from the footer row.
  // The footer only carries the button now; the note is DockLeadingAccessory's in-flow row.
  it("puts no folder-window note in the footer row, even while a browser tab's dialog is open", () => {
    render(<>{composerFooterLeading({ kit: { FolderPathButton, chat: { useT } }, folderPicker: { ...picker, picking: true }, voice: mic })}</>);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says the folder window opened elsewhere only in a browser tab while the dialog is open", () => {
    expect(folderWindowOpenElsewhere({ deps: { isDesktopAdmin }, picking: true }, { desktop: false })).toBe(true);
    expect(folderWindowOpenElsewhere({ deps: { isDesktopAdmin }, picking: true }, { desktop: true })).toBe(false);
    expect(folderWindowOpenElsewhere({ deps: { isDesktopAdmin }, picking: false }, { desktop: false })).toBe(false);
  });
});
