/** @file Why a loopback service refused a request, as text that is safe to log or show the model. */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { readFetchResponseText } from "@jini-ai/platform/fetch-with-timeout";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { z } from "zod/v3";

const refusalFields = z.object({ code: z.string().optional(), message: z.string().optional() });
const refusalResponse = refusalFields.extend({ error: z.union([z.string(), refusalFields]).optional() });
const MAX_REFUSAL_BYTES = 4 * 1024;

/** Masks key shapes and local paths, which Jini's failure formatters do not all know about.
 * @complexity O(n) in the text length. */
export function maskSecretsAndPaths({ text }: { text: string }, _options = {}): string {
  return maskLocalPaths({ text: redactSecretShapes({ text }).text });
}

/** The service's own code and message for a refused request, secrets and local paths masked; empty
 * when it sent neither.
 * @complexity O(b) in the body size. */
export function refusalReason({ text }: { text: string }, _options = {}): string {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return ""; }
  const { data } = refusalResponse.safeParse(body);
  if (!data) return "";
  const nested: z.infer<typeof refusalFields> = typeof data.error === "object" ? data.error : { message: data.error };
  const said = [data.code ?? nested.code, data.message ?? nested.message].filter(Boolean).join(": ");
  return said ? `: ${maskSecretsAndPaths({ text: said })}` : "";
}

/** `refusalReason` for a reply whose body has not been read yet. Reads a bounded prefix; an
 * unreadable body yields an empty reason so that the caller still reports the status.
 * @complexity O(1), at most 4 KiB. */
export async function responseRefusalReason({ response }: { response: Response }, _options = {}): Promise<string> {
  return orFallback({
    work: async () => {
      const { text } = await readFetchResponseText({ response, maxResponseBytes: MAX_REFUSAL_BYTES, result: "details", onLimit: "truncate" });
      return refusalReason({ text });
    },
    fallback: "",
    step: "loopback refusal body",
  });
}
