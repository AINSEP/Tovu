import type { ButtonHTMLAttributes } from "react";
import { Button } from "@jini-ai/ui-kit/react";

import type { ChatCleanupKit } from "@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks";

const KIT_VARIANTS = ["secondary", "danger", "ghost"] as const;

/**
 * The kit look a cleanup caller asked for with `data-variant`, or the kit default for anything else.
 * Why: the cleanup's actions sit in the settings dialog and the chat list, where every button as the
 * kit's filled default made "Preview" and "Done" shout as loud as the deletes (owner, 2026-11-29).
 */
function kitVariant({ requested }: { requested: unknown }, _optional = {}): (typeof KIT_VARIANTS)[number] | undefined {
  return KIT_VARIANTS.find((variant) => variant === requested);
}

/**
 * The cleanup controls' button: `@jini-ai/ui-kit`'s `Button` behind the native-button shape that
 * `ChatCleanupPanel` and `@jini-ai/chat/react`'s `ChatCleanupDialog` call it with.
 *
 * Why an adapter, not the kit `Button` itself: the kit's contract is `onPress` (plus `attrs` for
 * `aria-*`), and its native control wires its own `onClick` to `onPress`, so a caller's `onClick`
 * is silently dropped. Handing the bare kit `Button` in (merge-23) left "Clean up chats" rendered
 * but inert in the real dock, with no error, while every test passed a plain `"button"`. The
 * cleanup callers never read the click event, so pressing calls them without one.
 *
 * @complexity O(1).
 */
function ChatCleanupKitButton({ onClick, type, disabled, children, "aria-expanded": expanded, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const press = onClick as (() => void) | undefined;
  return (
    <Button type={type} disabled={disabled} attrs={expanded === undefined ? undefined : { "aria-expanded": expanded }}
      variant={kitVariant({ requested: (rest as Record<string, unknown>)["data-variant"] })}
      onPress={press ? () => press() : undefined}>
      {children}
    </Button>
  );
}

/** The dock's cleanup kit: the admin's themed button, speaking the cleanup's `onClick`. */
export const DOCK_CHAT_CLEANUP_KIT: ChatCleanupKit = { Button: ChatCleanupKitButton };
