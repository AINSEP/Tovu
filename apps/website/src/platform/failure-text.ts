/** @file Why something failed, as text that is safe to log. */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";

/** The message with secrets and local paths masked, then the class and code of the error and of its
 * direct cause.
 * @complexity O(n) in the message length. */
export function redactedFailureText({ error }: { error: unknown }, optional: { exactSecrets?: readonly string[] | undefined } = {}): string {
  const { message } = redactedTovuError({ error }, optional);
  return `${maskLocalPaths({ text: message })} [${describeErrorForLog({ err: error })}]`;
}
