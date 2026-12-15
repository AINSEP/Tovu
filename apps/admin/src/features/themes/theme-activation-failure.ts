import type { Translate } from "@jini-ai/core/text";

import { apiErrorIdOf } from "../../lib/admin-http/request";

/**
 * @file The line the Themes screen shows when activating a theme is refused or fails.
 *
 * Pure, like `held-back-themes-failure.ts`: the hook owns the round trip, this only decides what to
 * say. The server is the only party that knows WHY an activation was refused (an unstyled
 * structure copy, an unknown id, a vanished theme), and its answer already carries that sentence.
 * The one thing this adds is the incident reference a failure boundary attaches to an unexpected
 * refusal, so an operator can report it.
 */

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
  const message = error instanceof Error && error.message.length > 0 ? error.message : t(fallbackKey);
  const reference = apiErrorIdOf({ error })?.trim();
  if (!reference || message.includes(reference)) return message;
  // Same plain-English shape the Sites import notice uses; not a dictionary key on purpose, so a
  // locale cannot translate the reference itself.
  return `${message} Reference ${reference}.`;
}
