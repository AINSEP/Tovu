/** @file Why a loopback service refused a request, as text that is safe to log or show the model.
 * Loopback callers use local-path masking without importing the server redactor in the browser. */
import { decodeHttpRefusal, httpRefusalReason, readHttpRefusal } from "@tovu/contracts/http-refusal";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

type RefusalOptions = { exactSecrets?: readonly (string | undefined)[] };

/** Masks key shapes and local paths, which Jini's failure formatters do not all know about.
 * @complexity O(n) in the text length. */
export function maskSecretsAndPaths({ text }: { text: string }, _options = {}): string {
  return maskLocalPaths({ text: redactSecretShapes({ text }).text });
}

/** The service's own code and message for a refused request, then its error or request ID, secrets
 * and local paths masked; empty when it sent neither code nor message nor ID.
 * @complexity O(b) in the body size. */
export function refusalReason({ text }: { text: string }, options: RefusalOptions = {}): string {
  return reasonSuffix(decodeHttpRefusal({ text }, { ...options, redact: maskSecretsAndPaths }));
}

/** `refusalReason` for a reply whose body has not been read yet. Reads a bounded prefix; an
 * unreadable body yields an empty reason so that the caller still reports the status.
 * @complexity O(1), at most 4 KiB. */
export async function responseRefusalReason({ response }: { response: Response }, options: RefusalOptions = {}): Promise<string> {
  return reasonSuffix(await readHttpRefusal({ response }, { ...options, redact: maskSecretsAndPaths }));
}

function reasonSuffix(details: Parameters<typeof httpRefusalReason>[0]): string {
  const reason = httpRefusalReason(details);
  return reason ? `: ${reason}` : "";
}
