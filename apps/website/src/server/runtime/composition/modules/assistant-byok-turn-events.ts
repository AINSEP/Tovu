import type { ProviderTurnEvent } from "@jini-ai/agent-runtime/providers/tool-turn";
import type { createAiTraceRecorder } from "@jini-ai/core/contracts/ai-trace";
import type { createByokRunUsage } from "./assistant-byok-run-usage.js";

/** Provider diagnostics belong to the reporter; the admin reply offers a safe recovery step. */
export const BYOK_FAILURE_MESSAGE = "The assistant could not finish that request. Check your API provider settings and send it again.";

type ByokTurnEventPorts = {
  abort: Pick<AbortController, "signal">;
  liveToolRun: { readonly lowered: boolean };
  credential: { readonly protocol: string; readonly baseUrl?: string };
  aiTrace: Pick<ReturnType<typeof createAiTraceRecorder>, "observe"> | undefined;
  runUsage: Pick<ReturnType<typeof createByokRunUsage>, "observe">;
  reportRunFailure: (required: { error: Error }, optional?: Record<string, never>) => void;
  send: (required: { event: string; data: unknown }, optional?: Record<string, never>) => void;
};

/** The BYOK route's provider-to-SSE adapter; tracing sees original events, browsers see safe errors.
 * @complexity O(1) per event apart from the injected observers and stream write. */
export function createByokTurnEvents(
  { abort, liveToolRun, credential, aiTrace, runUsage, reportRunFailure, send }: ByokTurnEventPorts,
  { now = Date.now }: { now?: () => number } = {},
) {
  // Derive this known configuration explanation from our credential, never upstream text.
  const failureMessage = credential.protocol === "azure" && !credential.baseUrl
    ? "the azure protocol requires a base URL (each Azure OpenAI resource has its own endpoint)"
    : BYOK_FAILURE_MESSAGE;
  const stampUsage = createByokUsageTimer({ startedAt: now() }, { now });
  let reportedError = false;
  return {
    hasReportedError: (_required: Record<string, never>, _optional = {}) => reportedError,
    onEvent: (event: ProviderTurnEvent): void => {
      if (liveToolRun.lowered) return;
      aiTrace?.observe(event as unknown as Record<string, unknown>);
      runUsage.observe(event);
      // Reporting a disconnect's AbortError would mark this active span failed despite its canceled outcome.
      if (event.type === "error" && !abort.signal.aborted && !reportedError) {
        reportedError = true;
        reportRunFailure({ error: new Error(event.message) });
      }
      // `error`-typed events get their OWN SSE event name, not folded into `agent` — mirrors the
      // daemon path's distinct `source.addEventListener("error", ...)` on the client
      // (`assistant-transport.ts`), which is what actually calls `handlers.onError` rather than
      // rendering an unrecognized `ext` event. Everything else rides `agent` unchanged, reusing
      // `translateRunAgentPayload`'s existing switch on the client with zero new cases.
      send({ event: event.type === "error" ? "error" : "agent", data: event.type === "error" ? { type: "error", message: failureMessage } : stampUsage(event) });
    },
  };
}

/**
 * Stamps each provider `usage` event with the wall time since the previous one (the first since
 * `startedAt`). Provider adapters report tokens only, and the chat's "Done · 16s" line needs a
 * `durationMs` (it shows nothing without time or cost); the client sums a turn's usage events, so
 * per-event deltas add up to the turn's elapsed time however many usage frames a provider streams.
 * No `costUsd`: there is no pricing table and the chat never estimates money from tokens.
 * @complexity O(1) per event; holds one timestamp.
 */
export function createByokUsageTimer(
  { startedAt }: { startedAt: number },
  { now = Date.now }: { now?: () => number } = {},
): (event: ProviderTurnEvent) => ProviderTurnEvent & { durationMs?: number } {
  let mark = startedAt;
  return (event) => {
    if (event.type !== "usage") return event;
    const at = now();
    const durationMs = Math.max(0, at - mark);
    mark = at;
    return { ...event, durationMs };
  };
}
