/**
 * @file Host binding of `@jini-ai/chat/react/bridged-chat`'s `useBridgedChatTransport` for the
 * fleet chat pane: the desktop preload bridge lookup plus this app's IPC run transport
 * (`workspace-chat-transport.ts`). Runner has no HTTP server (`AGENTS.md`), so the pane's
 * attachments go through the bridge's staging uploader rather than the daemon-backed one.
 */
import { createElement, useCallback } from 'react';
import { registerExtEventRenderer } from '@jini-ai/chat/react';
import {
  useBridgedChatTransport,
  type BridgedChatTransport,
  type ChatBridgePort,
} from '@jini-ai/chat/react/bridged-chat';
import { runnerInventoryBridge, type RunnerInventoryBridge } from './runner-api.js';
import { createWorkspaceChatTransport, type WorkspaceChatTransport } from './workspace-chat-transport.js';

// Keep the recovery explanation visible after the turn without adding it to the agent's reply text.
registerExtEventRenderer({
  name: 'desktop-resume-notice',
  renderer: ({ events }) => typeof events[0] === 'string'
    ? createElement('div', { className: 'jini-chat-pane__notice', role: 'status' }, events[0])
    : null,
});

type WorkspaceChatBridge = RunnerInventoryBridge & Pick<ChatBridgePort, 'recentWorkingDirectories'>;

// Why: `@jini-ai/chat` 0.7.5's `ChatBridgePort` requires `recentWorkingDirectories`, but the desktop
// keeps no recent-folder list — its always-empty `runner:working-directory:recent` IPC channel was
// cut in eb36002ba4 (w2-189 A13). The renderer answers that same empty list locally rather than
// reinstating an IPC round trip that can only ever return a constant.
const noRecentWorkingDirectories = async (): Promise<readonly string[]> => [];

function withRecentWorkingDirectories(bridge: RunnerInventoryBridge | undefined): WorkspaceChatBridge | undefined {
  return bridge === undefined ? undefined : { ...bridge, recentWorkingDirectories: noRecentWorkingDirectories };
}

/** Connects `WorkspaceChatPane` to the fleet chat transport and its bridge-backed surfaces. */
export function useWorkspaceChatTransport(
  _required: Record<string, never> = {},
  { getBridge = runnerInventoryBridge }: { getBridge?: () => RunnerInventoryBridge | undefined } = {},
): BridgedChatTransport<WorkspaceChatTransport> {
  // Stable per `getBridge` identity, which is what `useBridgedChatTransport` memoizes the bridge on.
  const getChatBridge = useCallback(() => withRecentWorkingDirectories(getBridge()), [getBridge]);
  return useBridgedChatTransport({ getBridge: getChatBridge, createTransport: createWorkspaceChatTransport });
}
