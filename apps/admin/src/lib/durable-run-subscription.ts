import { httpRefusalReason, readHttpRefusal } from "@tovu/contracts/http-refusal";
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

/** The server's own sentence for a refused Stop, or the status when it sent none. Reads at most 4 KiB.
 * Read only the server's bounded refusal message, without copying malformed reply content to logs.
 * @complexity O(1). */
export async function stopResponseError({ response }: { response: Response }, { includeStatus = true }: { includeStatus?: boolean } = {}): Promise<Error> {
  const headline = `Stopping the assistant failed (HTTP ${response.status}).`;
  const failure = await readHttpRefusal({ response });
  const reason = httpRefusalReason({ ...failure, code: undefined });
  const bodyProblem = failure.problem === "invalid" ? "The site returned invalid JSON."
    : failure.problem === "unreadable" ? "The site response could not be read." : "";
  // With no readable server reason, the HTTP status sentence still stands.
  const message = includeStatus ? [headline, reason || bodyProblem].filter(Boolean).join(" ") : reason || headline;
  return Object.assign(new Error(message), { status: failure.status, errorId: failure.errorId });
}
