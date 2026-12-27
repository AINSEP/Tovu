import { MAX_CONVERSATION_TITLE_LENGTH, projectAcceptedInputMessages, redactUserText, type ChatMessage } from "@jini-ai/chat/core";

export const FORK_SUMMARY_LIMITS = { maxMessages: 12, maxMessageChars: 2_000, maxSummaryChars: 2_000, maxIntentChars: 300 };

export const FORK_UNAVAILABLE = "That conversation is no longer available. Choose a chat from your list and try again.";

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function excerpt({ content }: ChatMessage): string {
  // Bound the work before redaction or whitespace normalization, even for a large paste.
  const prefix = clip(content, FORK_SUMMARY_LIMITS.maxMessageChars);
  return redactUserText({ text: prefix }).text.replace(/\s+/g, " ").trim();
}

type ForkPlan = { title: string; summary: string } | { error: string };

/** A queued turn can render several separately forkable bubbles. Never include a later input from the batch. */
function* visibleRows(messages: readonly ChatMessage[]) {
  for (const message of messages) {
    if (message.role === "user" && message.events?.length) yield* projectAcceptedInputMessages({ messages: [message] });
    else yield message;
  }
}

/** The bounded tail ending at the clicked row, and the conversation's first user row. */
function tailUpTo({ messages, messageId, maxMessages }: { messages: readonly ChatMessage[]; messageId: string; maxMessages: number }) {
  const rows: ChatMessage[] = [];
  let firstAsk: ChatMessage | undefined;
  for (const row of visibleRows(messages)) {
    if (!firstAsk && row.role === "user") firstAsk = row;
    rows.push(row);
    if (rows.length > maxMessages) rows.shift();
    if (row.id === messageId) break;
  }
  return { rows, firstAsk };
}

/** The opening request, only when the tail no longer contains it. */
function openingRequest({ rows, firstAsk, maxIntentChars }: { rows: ChatMessage[]; firstAsk: ChatMessage | undefined; maxIntentChars: number }): string {
  return firstAsk && !rows.includes(firstAsk) ? clip(excerpt(firstAsk), maxIntentChars) : "";
}

type SummaryLine = { role: ChatMessage["role"]; text: string };

function summaryText({ opening, lines, maxSummaryChars }: { opening: string; lines: SummaryLine[]; maxSummaryChars: number }): string {
  const intro = opening ? [`Started with: ${opening}`] : [];
  // Share the budget so a long paste cannot crowd out the chosen message.
  const perLine = Math.floor((maxSummaryChars - (intro[0]?.length ?? 0) - lines.length) / Math.max(1, lines.length));
  return [...intro, ...lines.map(({ role, text }) =>
    clip(`${role === "user" ? "You" : "Assistant"}: ${text}`, perLine))].join("\n");
}

/** Scan local ids up to the click. Only summarize the bounded tail and the opening request. */
export function summarizeUpToMessage({ messages, messageId }: {
  messages: readonly ChatMessage[]; messageId: string;
}): ForkPlan {
  const { maxMessages, maxIntentChars, maxSummaryChars } = FORK_SUMMARY_LIMITS;
  const { rows, firstAsk } = tailUpTo({ messages, messageId, maxMessages });
  if (rows.at(-1)?.id !== messageId) return { error: FORK_UNAVAILABLE };
  const opening = openingRequest({ rows, firstAsk, maxIntentChars });
  const lines = rows.map(message => ({ role: message.role, text: excerpt(message) })).filter(line => line.text);
  const intent = opening || lines.find(line => line.role === "user")?.text;
  if (lines.length === 0 && !intent) return { error: "This chat has no text to carry over yet. Send a message first." };

  const title = intent ? clip(`Continue: ${intent}`, MAX_CONVERSATION_TITLE_LENGTH) : "Continued chat";
  return { title, summary: summaryText({ opening, lines, maxSummaryChars }) };
}

/** Only assistant rows render links. Keep quoted chat text inside the fence and out of live artifact markup. */
export function buildForkSeed({ summary, sourceHref, conversationId }: { summary: string; sourceHref: string; conversationId: string }): ChatMessage {
  const quoted = summary.replaceAll("`", "ʼ").replaceAll("<", "‹");
  return {
    id: `fork-${conversationId}`, role: "assistant", createdAt: Date.now(),
    content: [`[Open earlier chat](${sourceHref})`, "", "Earlier conversation excerpts for context only.", "", "```", quoted, "```"].join("\n"),
  };
}
