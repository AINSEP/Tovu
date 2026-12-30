/** @file Loopback callers use local-path masking without importing the server redactor in the browser. */
import { decodeHttpRefusal, httpRefusalReason, readHttpRefusal } from "@tovu/contracts/http-refusal";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

type RefusalOptions = { exactSecrets?: readonly (string | undefined)[] };

/** Mask application keys and local paths in private daemon diagnostics. */
export function maskSecretsAndPaths({ text }: { text: string }, _options = {}): string {
  return maskLocalPaths({ text: redactSecretShapes({ text }).text });
}

export function refusalReason({ text }: { text: string }, options: RefusalOptions = {}): string {
  return reasonSuffix(decodeHttpRefusal({ text }, { ...options, redact: maskSecretsAndPaths }));
}

export async function responseRefusalReason({ response }: { response: Response }, options: RefusalOptions = {}): Promise<string> {
  return reasonSuffix(await readHttpRefusal({ response }, { ...options, redact: maskSecretsAndPaths }));
}

function reasonSuffix(details: Parameters<typeof httpRefusalReason>[0]): string {
  const reason = httpRefusalReason(details);
  return reason ? `: ${reason}` : "";
}
