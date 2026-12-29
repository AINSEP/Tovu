/** @file Why a loopback service refused a request, as text that is safe to log or show the model. */
import { redactSecrets } from "@jini-ai/core/redaction";
import { resolveRequestId } from "@jini-ai/http-kit/request-id";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { readFetchResponseText } from "@jini-ai/platform/fetch-with-timeout";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { z } from "zod/v3";

const refusalFields = z.object({ code: z.string().optional(), message: z.string().optional(), requestId: z.unknown() });
const refusalResponse = refusalFields.extend({ error: z.union([z.string(), refusalFields]).optional(), errorId: z.unknown() });
const MAX_REFUSAL_BYTES = 4 * 1024;
type RefusalOptions = { exactSecrets?: readonly (string | undefined)[] };

/** Masks key shapes and local paths, which Jini's failure formatters do not all know about.
 * @complexity O(n) in the text length. */
export function maskSecretsAndPaths({ text }: { text: string }, _options = {}): string {
  return maskLocalPaths({ text: redactSecretShapes({ text }).text });
}

/** The reply's ID only when it has the log-safe shape that an inbound request ID must have.
 * @complexity O(n) in the ID length, at most 128. */
function idSuffix({ id }: { id: unknown }, _options = {}): string {
  return typeof id === "string" && resolveRequestId({ header: id }, { mint: () => "" }) === id ? ` (ID ${id})` : "";
}

/** The service's own code and message for a refused request, then its error or request ID, secrets
 * and local paths masked; empty when it sent neither code nor message.
 * @complexity O(b) in the body size. */
export function refusalReason({ text }: { text: string }, { exactSecrets = [] }: RefusalOptions = {}): string {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return ""; }
  const { data } = refusalResponse.safeParse(body);
  if (!data) return "";
  const nested: z.infer<typeof refusalFields> = typeof data.error === "object" ? data.error : { message: data.error };
  const said = [data.code ?? nested.code, data.message ?? nested.message].filter(Boolean).join(": ");
  if (!said) return "";
  const identified = `${said}${idSuffix({ id: data.errorId ?? nested.requestId })}`;
  // Mask request-specific values before pattern redaction can split a credential into fragments.
  const textWithoutSecrets = exactSecrets.length ? redactSecrets({ input: identified }, { exactSecrets }) : identified;
  return `: ${maskSecretsAndPaths({ text: textWithoutSecrets })}`;
}

/** `refusalReason` for a reply whose body has not been read yet. Reads a bounded prefix; an
 * unreadable body yields an empty reason so that the caller still reports the status.
 * @complexity O(1), at most 4 KiB. */
export async function responseRefusalReason({ response }: { response: Response }, options: RefusalOptions = {}): Promise<string> {
  return orFallback({
    work: async () => {
      const { text } = await readFetchResponseText({ response, maxResponseBytes: MAX_REFUSAL_BYTES, result: "details", onLimit: "truncate" });
      return refusalReason({ text }, options);
    },
    fallback: "",
    step: "loopback refusal body",
  });
}
