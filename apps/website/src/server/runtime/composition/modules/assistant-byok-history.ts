import { isRecord } from "@jini-ai/core";
import { guardUserText } from "@jini-ai/chat/core";
import type { ProviderChatMessage } from "@jini-ai/agent-runtime/providers/tool-turn";
import { redactChatText } from "#src/assistant/credential-chat-intake";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "#src/assistant/credential-guidance";

/** Bounds one BYOK turn's history the same way `assistant-transport.ts`'s `MAX_TRANSCRIPT_TURNS`
 *  bounds the daemon path's flattened prompt — each turn is a fresh provider request billed for its
 *  whole input, so an unbounded history would make every later message in a long chat more
 *  expensive than the last. */
const MAX_HISTORY_MESSAGES = 40;

/** Validate the BYOK wire entry before either current-turn selection or redaction. @complexity O(1). */
function readByokHistoryMessage({ entry }: { entry: unknown }, _options = {}): (ProviderChatMessage & { secretRedacted: unknown }) | null {
  const candidate = { value: entry };
  if (!isRecord(candidate)) return null;
  const fields = candidate.value;
  const role = fields.role === "user" || fields.role === "assistant" ? fields.role : null;
  if (role === null) return null;
  if (typeof fields.content !== "string" || fields.content.length === 0) return null;
  return { role, content: fields.content, secretRedacted: fields.secretRedacted };
}

/** Validates and bounds the client-supplied history. Fail-soft on individual malformed entries
 *  (dropped, not rejected) — mirrors `site-assistant.ts`'s own `resolveBoundedHistory` posture for
 *  the sibling visitor-assistant route: history is passive background context the caller did not
 *  just author this instant, so a malformed entry degrades the turn's context rather than the whole
 *  request.
 *  @complexity O(n) validation worst case; at most 40 redactions and output entries, no I/O. */
export function resolveMessages({ raw }: { raw: unknown }, _optional = {}): ProviderChatMessage[] {
  if (!Array.isArray(raw)) return [];
  // The first valid user seen from the end is the current turn, even for repeated object references.
  // Every retained user message is redacted; discarded history never enters the model request.
  let currentUserTurn = true;
  const messages: ProviderChatMessage[] = [];
  for (let index = raw.length - 1; index >= 0 && messages.length < MAX_HISTORY_MESSAGES; index -= 1) {
    const message = readByokHistoryMessage({ entry: raw[index] }, {});
    if (!message) continue;
    messages.push({ role: message.role, content: modelContent({ message, currentUserTurn }) });
    if (message.role === "user") currentUserTurn = false;
  }
  return messages.reverse();
}

/** Whether the newest user message holds a credential, or the browser already removed one from it.
 * Earlier messages never count, the same rule a Local CLI run start follows.
 * @complexity O(n) entries scanned worst case, plus one redaction; no I/O. */
export function currentTurnHasCredential({ raw }: { raw: unknown }, _optional = {}): boolean {
  if (!Array.isArray(raw)) return false;
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const message = readByokHistoryMessage({ entry: raw[index] }, {});
    if (message?.role !== "user") continue;
    return message.secretRedacted === true || redactChatText({ text: message.content }).secretRedacted;
  }
  return false;
}

/** A user message is always redacted; only the current turn carries the credential-paste note. */
function modelContent(
  { message: { role, content, secretRedacted }, currentUserTurn }: { message: NonNullable<ReturnType<typeof readByokHistoryMessage>>; currentUserTurn: boolean },
): string {
  if (role !== "user") return content;
  return guardUserText({ text: content }, {
    modelNote: currentUserTurn ? CREDENTIAL_PASTE_MODEL_NOTE : "", secretRedacted: secretRedacted === true, redactUserText: redactChatText,
  });
}
