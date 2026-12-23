/**
 * A failed admin request's next step travels in `details.failure.action`, while screens show only the
 * message. A route that words its own message would otherwise say what failed and nothing else.
 * Only the server's `... (error <ID>)` shape is changed. @complexity O(message length).
 */
export function withNextAction({ message, body }: { message: string; body: Record<string, unknown> | undefined }): string {
  const errorId = body?.errorId;
  const action = (body?.details as { failure?: { action?: unknown } } | undefined)?.failure?.action;
  if (typeof errorId !== "string" || typeof action !== "string" || action === "") return message;
  const reference = ` (error ${errorId})`;
  if (!message.endsWith(reference) || message.includes(action)) return message;
  return `${message.slice(0, -reference.length)} ${action}${reference}`;
}
