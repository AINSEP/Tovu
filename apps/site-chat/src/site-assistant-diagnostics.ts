import { EventType } from '@ag-ui/core';
import type { AGUIEvent } from '@ag-ui/core';

export type VisitorChatFailure = 'http-refusal' | 'network' | 'stream' | 'missing-terminal' | 'server-error';
export type VisitorChatOutcome = 'succeeded' | 'failed' | 'no-reply' | 'timeout' | 'stopped';
export type VisitorChatFinishReason = 'stop' | 'contaminated' | 'max_tool_turns' | 'error' | 'navigation' | 'other';

/** Tovu visitor-wire evidence only. Never include request/response bodies, headers or error text. */
export interface VisitorChatDiagnostic {
  readonly runId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly requestRunIds: readonly string[];
  readonly responseStatus: number | null;
  readonly eventCount: number;
  readonly recentEvents: readonly EventType[];
  readonly receivedChunks: number;
  readonly replyCharacters: number;
  readonly errorId: string | null;
  readonly failure: VisitorChatFailure | null;
  readonly outcome: VisitorChatOutcome;
  readonly finishReason: VisitorChatFinishReason | null;
}

/** Error IDs are opaque public lookup references, never arbitrary provider/proxy messages. */
function publicIncidentId({ value }: { value: unknown }, _optional = {}): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/** Unknown provider/result strings may contain private text; retain only Tovu's known reasons. */
function visitorFinishReason({ reason }: { reason: unknown }, _optional = {}): VisitorChatFinishReason {
  switch (reason) {
    case 'stop': case 'contaminated': case 'max_tool_turns': case 'error': case 'navigation': return reason;
    default: return 'other';
  }
}

/**
 * Projects the existing validated visitor wire into bounded evidence for an injected host sink.
 * Jini still owns SSE parsing and validation; no second parser or retry policy lives here.
 */
export function createVisitorChatDiagnostics({ runId, threadId, turnId, report }: {
  runId: string; threadId: string; turnId: string;
  report?: (required: VisitorChatDiagnostic, optional?: Record<string, never>) => void;
}, _optional = {}) {
  const requestRunIds: string[] = [];
  const recentEvents: EventType[] = [];
  let responseStatus: number | null = null;
  let errorId: string | null = null;
  let failure: VisitorChatFailure | null = null;
  let finishReason: VisitorChatFinishReason | null = null;
  let eventCount = 0, receivedChunks = 0, replyCharacters = 0;
  let finished = false;
  return {
    request({ runId: segmentRunId }: { runId: string }, _options = {}) {
      if (!report || finished) return;
      responseStatus = null;
      requestRunIds.push(segmentRunId);
      if (requestRunIds.length > 8) requestRunIds.shift();
    },
    response({ status }: { status: number }, _options = {}) { responseStatus = status; },
    incident({ value }: { value: unknown }, _options = {}) { errorId = publicIncidentId({ value }); },
    failure({ kind }: { kind: VisitorChatFailure }, _options = {}) { failure ??= kind; },
    terminal({ reason }: { reason: unknown }, _options = {}) { finishReason = visitorFinishReason({ reason }); },
    bytes(_required = {}, _options = {}) { receivedChunks += 1; },
    text({ characters }: { characters: number }, _options = {}) { replyCharacters += characters; },
    event({ event }: { event: AGUIEvent }, _options = {}) {
      if (!report || finished) return;
      eventCount += 1;
      recentEvents.push(event.type);
      if (recentEvents.length > 24) recentEvents.shift();
      if (event.type === EventType.RUN_ERROR) errorId = publicIncidentId({ value: /\(error ([A-Za-z0-9_-]{1,128})\)$/.exec(event.message)?.[1] });
    },
    finish({ outcome }: { outcome: VisitorChatOutcome }, _options = {}) {
      if (!report || finished) return;
      finished = true;
      // A diagnostics sink must never strand the composer or turn a successful reply into failure.
      try { report({ runId, threadId, turnId, requestRunIds: [...requestRunIds], responseStatus, eventCount,
        recentEvents: [...recentEvents], receivedChunks, replyCharacters, errorId, failure, outcome, finishReason }, {}); } catch { /* Evidence is best effort. */ }
    },
  };
}
