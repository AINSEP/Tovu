/**
 * @file The bounded prior turns the public site chat sends alongside a visitor message
 * (`site-assistant-transport.ts`'s `buildVisitorRunInput`). A courtesy cap only: the server
 * re-bounds and validates whatever arrives.
 */
import type { Message } from "@ag-ui/core";
import type { ChatMessage } from "@jini-ai/chat/core";

/** Oldest-dropped-first turn cap and per-turn character cap for the `history` sent alongside a
 *  message — matches `assistant/site/history.ts`'s server-side defaults in VALUE only (the server is
 *  the actual enforcement point; see `site-assistant-transport.ts`'s header). */
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_MESSAGE_CHARS = 2000;

/**
 * `input.history`'s trailing entry is the message currently being sent — `useConversation.ts`'s
 * `sendMessage` builds `history` as `[...priorMessages, userMessage]` before calling `run.start`, and
 * `latestUserPromptFromHistory` extracts that same trailing user turn as `message`. This returns the
 * index of that turn, scanning from the end (the same direction `latestUserPromptFromHistory` scans
 * in) rather than assuming a fixed "drop the last element" so this stays correct even if a future
 * caller's `history` does not end in the user turn.
 */
export function latestUserTurnIndex({ history }: { history: ChatMessage[] }, _options = {}): number {
  // startRun rejects an empty redacted prompt before this scan, so a user turn must exist.
  // Both lookups inspect the same unmutated history; fail fast if that precondition is broken.
  let i = history.length - 1;
  while (history[i]!.role !== "user") i -= 1;
  return i;
}

/** Bounds the prior turns sent alongside a message. Not the security boundary (see `site-assistant-transport.ts`'s header) —
 *  just keeps a long local conversation from ballooning every request's payload. */
export function boundHistoryForRequest({ prior }: { prior: ChatMessage[] }, _options = {}): Message[] {
  const recent = prior.length > MAX_HISTORY_MESSAGES ? prior.slice(prior.length - MAX_HISTORY_MESSAGES) : prior;
  return recent
    .flatMap((m): Message[] => {
      let end = MAX_HISTORY_MESSAGE_CHARS;
      if (m.content.length > end) {
        const last = m.content.charCodeAt(end - 1);
        const next = m.content.charCodeAt(end);
        if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end -= 1;
      }
      const content = m.content.slice(0, end);
      if (!content.trim()) return [];
      return [m.role === "user" ? { id: m.id, role: "user", content } : { id: m.id, role: "assistant", content }];
    });
}
