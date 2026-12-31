import { redactSecrets } from "@jini-ai/core/redaction";
import { readFetchResponseText } from "@jini-ai/platform/fetch-with-timeout";
import { decodeApiError } from "@jini-ai/protocol";
import { redactPageMessage, redactSecretShapes } from "./secret-redaction.js";

const MAX_REFUSAL_BYTES = 4 * 1024;
const MAX_REASON_CHARS = 2_048;

type Redact = (required: { text: string }) => string;
type RefusalOptions = {
  exactSecrets?: readonly (string | undefined)[];
  redact?: Redact;
  plainText?: boolean;
};
type RefusalDetails = { code?: string; message?: string; errorId?: string };
type RefusalBody = RefusalDetails & { problem?: "large" | "invalid" | "unreadable"; cause?: unknown };
type RefusalResponse = RefusalBody & { status: number };

function redactForPage({ text }: { text: string }): string {
  return redactPageMessage({ text: redactSecretShapes({ text }).text, limit: MAX_REASON_CHARS });
}

/** The reply's ID only when it has the log-safe shape that an inbound request ID must have.
 * @complexity O(n) in the ID length, at most 128. */
function safeReference({ value, secrets }: { value: string | undefined; secrets: readonly (string | undefined)[] }): string | undefined {
  if (!value || !/^[A-Za-z0-9._:-]{1,128}$/.test(value) || secrets.some(secret => !!secret && value.includes(secret))) return;
  return redactSecretShapes({ text: value }).text === value ? value : undefined;
}

/** The assistant's refused start names its incident `details.reportId`. */
function reportedId({ details }: { details: unknown }, _optional = {}): string | undefined {
  const carried = typeof details === "object" && details !== null && "reportId" in details ? details.reportId : undefined;
  return typeof carried === "string" ? carried : undefined;
}

function fromBody({ body }: { body: unknown }, { exactSecrets = [], redact = redactForPage }: RefusalOptions = {}): RefusalDetails {
  const { code, message, errorId, requestId, details } = decodeApiError({ body }, { fallbackMessage: "" });
  // Mask request-specific values before pattern redaction can split a credential into fragments.
  const clean = (text: string) => redact({ text: redactSecrets({ input: text }, { exactSecrets: exactSecrets.filter((value): value is string => !!value) }) }).slice(0, MAX_REASON_CHARS) || undefined;
  return {
    code: code && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? clean(code) : undefined,
    message: clean(message),
    errorId: safeReference({ value: errorId, secrets: exactSecrets })
      ?? safeReference({ value: reportedId({ details }), secrets: exactSecrets })
      ?? safeReference({ value: requestId, secrets: exactSecrets }),
  };
}

/** Keep just the known refusal fields. Diagnostic payloads can contain private request data.
 * Redact each field before formatting, so a clipped reason cannot erase the incident reference. */
export function decodeHttpRefusal({ text }: { text: string }, options: RefusalOptions = {}): RefusalBody {
  if (text.length > MAX_REFUSAL_BYTES) return { problem: "large" };
  if (!text.trim()) return {};
  try {
    return fromBody({ body: JSON.parse(text) }, options);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (options.plainText && !/^\s*(?:<|\{|\[)/.test(text)) return fromBody({ body: { message: text } }, options);
    // JSON errors can quote the response.
    return { problem: "invalid" };
  }
}

/** Read only a bounded diagnostic body. A broken body cannot replace the HTTP status.
 * An explicit cancellation signal remains owned by the caller. */
export async function readHttpRefusal({ response }: { response: Response }, { signal, ...options }: RefusalOptions & { signal?: AbortSignal | undefined } = {}): Promise<RefusalResponse> {
  const { status } = response;
  const deadline = AbortSignal.timeout(2_000);
  try {
    const { text, truncated } = await readFetchResponseText({
      response, maxResponseBytes: MAX_REFUSAL_BYTES, signal: signal ? AbortSignal.any([signal, deadline]) : deadline, result: "details", onLimit: "truncate",
    });
    return truncated ? { status, problem: "large" } : { status, ...decodeHttpRefusal({ text }, options) };
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return { status, problem: "unreadable", cause };
  }
}

/** One redacted line shared by the diagnostic sinks. An ID alone still helps resolve a failure. */
export function httpRefusalReason({ code, message, errorId }: RefusalDetails, _optional = {}): string {
  const reason = [code, message].filter(Boolean).join(": ");
  if (!errorId) return reason;
  return reason ? `${reason} (ID ${errorId})` : `ID ${errorId}`;
}
