import { themeRequestError } from "./theme-request-error";
import { decodeApiError } from "@jini-ai/protocol";
import type { Translate } from "@jini-ai/core/text";

import { ApiError, apiErrorIdOf } from "../../lib/admin-http/request";

/**
 * @file The line the Themes screen shows when activating a theme is refused or fails.
 *
 * Pure, like `held-back-themes-failure.ts`: the hook owns the round trip, this only decides what to
 * say. The server is the only party that knows WHY an activation was refused (an unstyled
 * structure copy, an unknown id, a vanished theme), and its answer already carries that sentence.
 * The one thing this adds is the incident reference a failure boundary attaches to an unexpected
 * refusal, so an operator can report it.
 */

/** The message in the server's own response body, when it sent one.
 *  The transport normally copies it onto the error, but a wrapper (or an older mapper) can replace
 *  that with generic copy; the body is still the server's answer, so it is read first.
 *  @complexity O(body size). */
function serverExplanation({ error }: { error: unknown }): string | undefined {
  if (!(error instanceof ApiError) || error.body === undefined) return undefined;
  const message = decodeApiError({ body: error.body }, { fallbackMessage: "" }).message.trim();
  return message.length > 0 ? message : undefined;
}

/**
 * The rejection's own message, with its incident reference appended once when the reply carries one
 * and the message does not already name it.
 *
 * @param required.error - What the port rejected with.
 * @param required.fallbackKey - Dictionary key shown when the error has no message of its own.
 * @param required.t - The screen's bound translator.
 * @complexity O(message length).
 */
export function themeActivationFailure(
  { error, fallbackKey, t }: { error: unknown; fallbackKey: string; t: Translate },
  _optional: Record<string, never> = {},
): string {
  const message = serverExplanation({ error })
    ?? themeRequestError({ error, key: fallbackKey, t });
  const reference = apiErrorIdOf({ error });
  if (!reference || message.includes(reference)) return message;
  // Same plain-English shape the Sites import notice uses; not a dictionary key on purpose, so a
  // locale cannot translate the reference itself.
  return `${message} Reference ${reference}.`;
}
