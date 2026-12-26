/**
 * @file One line for a desktop main-process log that says what failed, not only which class threw.
 * `describeErrorForLog` prints the class and an approved code and nothing else, so a failed disk write
 * or a refused IPC call could not be told apart. The message is added only after local paths and
 * credentials are masked, and it is cut to a short length; the raw message never reaches a log.
 */
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactTovuLocalText } from "@tovu/contracts/diagnostics-redaction";

/** A masker for one text; the site service passes one that also knows the registered sites' tokens. */
export type TextRedactor = (required: { text: string }) => string;

const MAX_MESSAGE_CHARS = 500;

/** Paths first: a path can hold a credential-shaped name, and the credential pass then sees the rest. */
const redactLocal: TextRedactor = ({ text }) => redactTovuLocalText({ text: maskLocalPaths({ text }) });

/**
 * The error's label plus its redacted message, such as `Error(ENOENT): ENOENT: no such file, open <path>`.
 * @param required.err The caught value; anything that is not an `Error` has no message to add.
 * @param optional.redact Replaces the default masker when the caller knows more secrets to hide.
 * @returns A single bounded line; the label alone when the message is missing or unreadable.
 * @complexity O(n) for a message of n characters.
 */
export function describeRedactedError({ err }: { err: unknown }, { redact = redactLocal }: { redact?: TextRedactor } = {}): string {
  const label = describeErrorForLog({ err });
  const message = redactedMessage({ err, redact });
  return message ? `${label}: ${message}` : label;
}

/** Reads only a plain `message` value, so a hostile getter never runs while a failure is being logged. */
function redactedMessage({ err, redact }: { err: unknown; redact: TextRedactor }): string {
  // Logging a failure must never throw a second one; an unreadable message just leaves the label.
  return orFallbackSync({
    work: () => {
      if (!(err instanceof Error)) return "";
      const message: unknown = Object.getOwnPropertyDescriptor(err, "message")?.value;
      // Mask before cutting so a secret that crosses the length limit is still recognised whole.
      return typeof message === "string" ? redact({ text: message }).slice(0, MAX_MESSAGE_CHARS) : "";
    },
    fallback: "",
    step: "Read an error message for a log line",
  });
}
