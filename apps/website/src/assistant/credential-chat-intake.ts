import { CREDENTIAL_MESSAGE_POLICY } from "@tovu/contracts/credential-message-policy";
import type { getEffective, SettingsRepoPort } from "@jini-ai/core/settings";
import { readPickedFolders } from "./run-page-context.js";
import { redactUserText, type RedactUserText } from "@jini-ai/chat/core";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";

/**
 * The one redactor for text a person typed into admin chat: the shared chat rules plus Tovu's own
 * key shape. Every path that sends chat text to a model or stores it uses this, so they all agree.
 * @complexity O(text length); pure and idempotent.
 */
export const redactChatText: RedactUserText = ({ text }, options = {}) => {
  let siteKeys = 0;
  const masked = text.replace(TOVU_ERROR_REDACTION_OPTIONS.extraPatterns[0].regex, () => { siteKeys += 1; return "[token removed]"; });
  const result = redactUserText({ text: masked }, options);
  return { text: result.text, secretRedacted: siteKeys > 0 || result.secretRedacted, count: siteKeys + result.count };
};

/** The chat client sends the whole message object beside the prompt, with its text as typed. */
function redactEnvelopeUserMessage({ envelope }: { envelope: Record<string, unknown> }, _options = {}): unknown {
  const message = envelope.userMessage;
  if (!message || typeof message !== "object") return;
  const { content, folders } = message as { content?: unknown; folders?: unknown };
  readPickedFolders({ value: folders }, {});
  if (typeof content !== "string") return folders;
  const redaction = redactChatText({ text: content }, {});
  envelope.userMessage = { ...message, content: redaction.text };
  // This message is the current turn, so its redaction is a paste signal like the prompt's.
  if (redaction.secretRedacted) envelope.secretRedacted = true;
  return folders;
}

/** Parse Tovu's durable envelope without echoing malformed input. @complexity O(contextRef length). */
function parseAdminRunEnvelope({ contextRef }: { contextRef: string }, _options = {}): Record<string, unknown> {
  let envelope: unknown;
  try { envelope = JSON.parse(contextRef); } catch { throw new Error("The run context must be a JSON object."); }
  const candidate = { value: envelope };
  if (!isNonArrayRecord(candidate)) throw new Error("The run context must be a JSON object.");
  return { ...candidate.value };
}

/** Tovu's prompt envelope is durable before daemon parsing; sanitize it before lifecycle acceptance.
 * Only the current user text contributes a new paste signal; prior ingress signals survive retries.
 * Nested text is redacted during serialization so client metadata cannot bypass intake.
 * @returns A sanitized JSON envelope without mutating the input.
 * @throws When contextRef is not a JSON object.
 * @complexity Redaction cost across the text fields; no I/O.
 */
export function redactAdminRunContextRef({ contextRef }: { contextRef: string }, _optional = {}): string {
  const safe = parseAdminRunEnvelope({ contextRef }, {});
  // Validate before durable acceptance; preserve the supplied spelling for chips and model data.
  readPickedFolders({ value: safe.folders }, {});
  const messageFolders = redactEnvelopeUserMessage({ envelope: safe }, {});
  // Stateless CLI prompts include history; userPrompt identifies what the human sent THIS turn.
  const currentField = typeof safe.userPrompt === "string" ? "userPrompt" : "prompt";
  for (const field of ['prompt', 'coldStartContext', 'userPrompt'] as const) {
    const text = safe[field];
    if (typeof text !== "string") continue;
    const redaction = redactChatText({ text }, {});
    safe[field] = redaction.text;
    if (field === currentField && redaction.secretRedacted) safe.secretRedacted = true;
  }
  // Lifecycle acceptance may sanitize this envelope again before model dispatch. Preserve the
  // signal without inferring a paste from placeholder prose. Only the CURRENT user's redaction
  // is a paste signal: history (e.g. a DKIM record from an earlier turn) is still sanitized above,
  // but flagging it put "The user tried to share a credential" on an unrelated message like
  // "https://example.com/ I really like it".
  return JSON.stringify(safe, function redactNestedText(this: unknown, key: string, value: unknown) {
    if (typeof value !== "string" || this === safe) return value;
    // The folder references passed directory validation and must keep their exact spelling.
    if (this === safe.folders || this === messageFolders) return value;
    if (this === safe.userMessage && key === "content") return value;
    return redactChatText({ text: value }, {}).text;
  });
}

/** Read policy only when the current message matched the existing detector. Older history can
 * still be redacted independently without preventing a new message. */
export async function shouldBlockCredentialMessage(
  { detected, deps }: {
    detected: unknown;
    deps: { getEffective: typeof getEffective; settingsRepo: SettingsRepoPort; workspaceId: string; assistantSettingsReady?: Promise<unknown> };
  },
  _optional = {},
): Promise<boolean> {
  if (detected !== true) return false;
  await deps.assistantSettingsReady;
  const setting = await deps.getEffective({
    deps: { repo: deps.settingsRepo }, ...CREDENTIAL_MESSAGE_POLICY, scopeContext: { workspaceId: deps.workspaceId },
  });
  return setting?.value === true;
}
