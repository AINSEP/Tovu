import type { ChatMessage } from "@jini-ai/chat/core";
import type { ChatPaneAgentToolAction } from "@jini-ai/chat/react";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";

/** The optional page channel of this document (`createVisitorPageControl`), injected by the host. */
export interface VisitorFrontend {
  /** All-or-nothing page binding headers for one turn's run; rejects when attach or rebind failed. */
  headers(required?: { signal?: AbortSignal }): Promise<Record<string, string>>;
  finish(args: { navigation: boolean; messages?: ChatMessage[] }): void;
  /** Live-only: a delivered page action goes here and nowhere else (never events or storage). */
  acceptBrowserInvocation(required: { runId: string; action: ChatPaneAgentToolAction }, optional?: Record<string, never>): void;
}

/**
 * Losing the optional page channel does not make a visitor's question unanswerable: a failed attach
 * or rebind (the page control already closed and forgot that binding) sends this turn without any
 * page header, and a Stop during the attach resolves at once so the caller can recheck its signal.
 */
export async function resolvePageHeadersForTurn(
  { frontend, signal }: { frontend: VisitorFrontend | undefined; signal: AbortSignal },
  _optional = {},
): Promise<Record<string, string>> {
  if (!frontend || signal.aborted) return {};
  let onAbort = () => {};
  const stopped = new Promise<Record<string, string>>((resolve) => { onAbort = () => resolve({}); });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const attached = frontend.headers({ signal }).catch((error: unknown) => {
      console.error("[site-chat] Page actions are unavailable for this message", describeErrorForLog({ err: error }));
      return {};
    });
    return await Promise.race([attached, stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
