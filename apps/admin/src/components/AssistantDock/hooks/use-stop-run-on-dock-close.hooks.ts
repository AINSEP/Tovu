import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { getAssistantDockOpen, subscribeToAssistantDock } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import type { ChatPaneComposerHandle } from "@jini-ai/chat/react";
import { ASSISTANT_LIVE_CHATS_NAMESPACE, ASSISTANT_STOP_ON_EXIT_KEY } from "@tovu/contracts/assistant-live-chat-policy";
import { settingsApi } from "../../../lib/admin-http/settings-api";

/**
 * Stops the running reply when the assistant dock closes, if the owner turned that on. The setting is
 * read at close, so a change made in the settings dialog applies at once; reopening before the read
 * returns leaves the reply running. A failed read leaves it running too (the default is off).
 * @complexity O(1): one read per close.
 */
export function useStopRunOnDockClose({ composerHandle }: { composerHandle: RefObject<Pick<ChatPaneComposerHandle, "stopRun"> | null> }, _optional = {}): void {
  const dockOpen = useSyncExternalStore(subscribeToAssistantDock, getAssistantDockOpen);
  const wasOpen = useRef(dockOpen);
  useEffect(() => {
    const closed = wasOpen.current && !dockOpen;
    wasOpen.current = dockOpen;
    if (!closed) return;
    let active = true;
    settingsApi.getSettingsEffective({ namespace: ASSISTANT_LIVE_CHATS_NAMESPACE }).then(
      ({ data }) => { if (active && data.find((row) => row.key === ASSISTANT_STOP_ON_EXIT_KEY)?.value === true) composerHandle.current?.stopRun(); },
      () => {},
    );
    return () => { active = false; };
  }, [dockOpen, composerHandle]);
}
