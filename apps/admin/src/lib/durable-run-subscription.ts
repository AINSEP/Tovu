import { readFetchResponseText } from "@jini-ai/platform/fetch-with-timeout";
import { decodeApiError } from "@jini-ai/protocol";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { browserDurableSubscriptionPorts as createBrowserPorts, browserTimeoutSchedule, followDurableRun as follow } from "@jini-ai/chat/transports/http";
import type { DurableSubscriptionPorts } from "@jini-ai/chat/transports/http";
import { RUN_NOTICES } from "@tovu/assistant-run-events";
import { bindDurableRunSubscription } from "@jini-ai/admin/shell/lib/durable-run-subscription";

export const { durableRunBindings, followDurableRun } = bindDurableRunSubscription({
  notices: RUN_NOTICES,
  deps: { follow },
});

export function browserDurableSubscriptionPorts(_required = {}, {
  request = fetch, open = (url: string) => new EventSource(url),
  schedule = browserTimeoutSchedule,
}: {
  request?: typeof fetch;
  open?: (url: string) => Pick<EventSource, "addEventListener" | "close" | "readyState">;
  schedule?: (required: { work: () => void; delayMs: number }) => () => void;
} = {}): DurableSubscriptionPorts {
  return createBrowserPorts({ request, open, schedule, runPath: ({ runId }) => `/api/runs/${encodeURIComponent(runId)}` }, {});
}

/** Both launch paths cancel the same pending identity; callers own HTTP status policy. */
export function sendPendingRunCancellation({ messageId, conversationId }: { messageId: string; conversationId?: string }, { request = fetch }: { request?: typeof fetch } = {}): Promise<Response> {
  return request("/api/runs/pending/cancel", { method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId, conversationId }) });
}

/** Read only the server's bounded refusal message, without copying malformed reply content to logs. */
export async function pendingStopError({ response }: { response: Response }, _optional = {}): Promise<Error> {
  const headline = `Stopping the assistant failed (HTTP ${response.status}).`;
  try {
    const { text, truncated } = await readFetchResponseText({ response, signal: AbortSignal.timeout(2_000), maxResponseBytes: 4 * 1024, result: "details", onLimit: "truncate" });
    const body: unknown = truncated || !text.trim() ? undefined : JSON.parse(text);
    const { message } = decodeApiError({ body }, { fallbackMessage: "" });
    return new Error([headline, redactSecretShapes({ text: message }).text].filter(Boolean).join(" "));
  } catch (error) {
    const cause = error instanceof SyntaxError ? "The site returned invalid JSON." : "The site response could not be read.";
    return new Error(`${headline} ${cause}`);
  }
}
