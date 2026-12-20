import { browserDurableSubscriptionPorts as createBrowserPorts, browserTimeoutSchedule, followDurableRun as follow } from "@jini-ai/chat/transports/http";
import type { DurableSubscriptionPorts } from "@jini-ai/chat/transports/http";
import { DAEMON_RUN_NOTICES } from "@tovu/assistant-run-events";
import { bindDurableRunSubscription } from "@jini-ai/admin/shell/lib/durable-run-subscription";

export const { durableRunBindings, followDurableRun } = bindDurableRunSubscription({
  notices: DAEMON_RUN_NOTICES,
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
