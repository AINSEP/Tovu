/**
 * @file Visitor-facing wording for a failed "Ask this site" turn. Both widget builds (React
 * `ChatPane` and the Pure JS vanilla widget) render whatever `Error.message` the transport hands to
 * `RunHandlers.onError` — React as the failed reply's `run_terminal` notice under the assistant
 * message, vanilla in its `role="alert"` error row — so phrasing it once here covers both.
 */

import { createSiteChatI18n } from "./site-chat-i18n";

/** Reported when the stream settles with neither text nor a page action — the visitor would
 *  otherwise see an empty reply and no hint that anything went wrong. */
export const NO_REPLY_REASON = "the assistant sent no reply";

/** An empty reason selects {@link visitorFacingError}'s fixed recovery wording: used for a broken,
 *  invalid or interrupted reply stream, whose own error text is never shown to visitors.
 * The transport now gives each stream failure a fixed reason and retains the raw cause privately. */
/** `fetch` rejects with a bare `TypeError` on a network failure; its message is browser-specific
 *  ("Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."). */
const NETWORK_FAILURE = /failed to fetch|load failed|networkerror/i;

export function isVisitorNetworkFailure({ error }: { error: unknown }): boolean {
  return error instanceof TypeError && NETWORK_FAILURE.test(error.message);
}

/** Failures are worded here, before either widget has a translator to pass in, so this reads the
 *  page language itself. Without a page (server-side tests) it stays English. */
export function visitorTranslator(): ReturnType<typeof createSiteChatI18n>["t"] {
  const page = typeof document === "undefined" ? ({ documentElement: { lang: "en" } } as Document) : document;
  return createSiteChatI18n({ document: page }).t;
}

/** A public failure whose machine code is independent of its translated wording. */
export class VisitorRunError extends Error {
  readonly code: string | undefined;

  constructor({ message, code, cause }: { message: string; code?: string | undefined; cause?: unknown }) {
    super(message, { cause });
    this.name = "VisitorRunError";
    this.code = code;
  }
}

/**
 * Wraps any failure as "Couldn't get an answer: <reason>. Try again.", keeping the server's own
 * reason (the JSON `error` body or SSE `error` frame) visible rather than a generic "failed".
 *
 * @param input.error - Whatever the transport caught or was told; non-Errors are stringified.
 * @returns A new `Error` carrying the visitor-facing message.
 * @complexity O(n) in the reason's length.
 */
export function visitorFacingError({ error }: { error: unknown }, _options = {}): Error {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  let end = raw.trimEnd().length;
  while (end > 0 && /[.!\s]/.test(raw[end - 1])) end -= 1;
  const t = visitorTranslator();
  const code = error instanceof VisitorRunError ? error.code : undefined;
  if (!raw.slice(0, end).trim()) {
    return new VisitorRunError({ message: t("Couldn't get an answer from this site. Reload the page and try again."), code, cause: error });
  }
  // Our own reasons are dictionary keys; a server's reason has no entry and passes through as sent.
  const reason = t(isVisitorNetworkFailure({ error }) ? "couldn't reach the site" : raw.slice(0, end).trimStart());
  return new VisitorRunError({ message: t("Couldn't get an answer: {reason}. Try again.", { reason }), code, cause: error });
}
