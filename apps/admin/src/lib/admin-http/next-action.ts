import { decodeApiError } from "@jini-ai/protocol";

type FailureDetails = { errorId?: unknown; failure?: { action?: unknown } };

/** `error.details` of the shared envelope, or the old flat body's own `details`. */
function detailsOfBody({ body }: { body: Record<string, unknown> | undefined }): FailureDetails | undefined {
  return decodeApiError({ body }, { fallbackMessage: "" }).details as FailureDetails | undefined;
}

/** The server incident reference from either body shape, when it is a string. */
export function errorIdOfBody({ body }: { body: Record<string, unknown> | undefined }): string | undefined {
  const errorId = body?.errorId ?? detailsOfBody({ body })?.errorId;
  return typeof errorId === "string" ? errorId : undefined;
}

/**
 * A failed admin request's next step travels in `details.failure.action`, while screens show only the
 * message. A route that words its own message would otherwise say what failed and nothing else.
 * Only the server's `... (error <ID>)` shape is changed. @complexity O(message length).
 */
export function withNextAction({ message, body }: { message: string; body: Record<string, unknown> | undefined }): string {
  const errorId = errorIdOfBody({ body });
  const action = detailsOfBody({ body })?.failure?.action;
  if (errorId === undefined || typeof action !== "string" || action === "") return message;
  const reference = ` (error ${errorId})`;
  if (!message.endsWith(reference) || message.includes(action)) return message;
  return `${message.slice(0, -reference.length)} ${action}${reference}`;
}
