import type { Interrupt } from "@ag-ui/core";
import { readPageSlug } from "#src/assistant/site/current-page";
import { readVisitorAttemptId } from "#src/assistant/site/visitor-turn-dedupe";

/**
 * @file Negotiated wire construction for the PUBLIC site chat (P6-T1.T): which wire a visitor
 * request asked for and how its body normalizes to one turn.
 *
 * Both wires share one POST and one gate order in `site-assistant.ts`; this file only decides
 * shape. A widget bundle already running in an open tab keeps posting the legacy body and reading
 * `event: text|error|end|client_directive` frames — a zero cache age cannot replace a script that
 * is already executing — so the legacy writer stays for the one-release window and AG-UI is chosen
 * only when a client names it explicitly.
 */

/** The one media range that selects AG-UI. A bare `text/event-stream`, a wildcard, an absent header
 *  or this range at `q=0` all keep the legacy wire, so no old client is ever switched by accident. */
export const VISITOR_AG_UI_ACCEPT = "text/event-stream; agui=1";

/** The only interim `CUSTOM` event on the visitor wire: the bounded, resolved directive and the
 *  temporary live approval card. Not a second text or terminal protocol. */
export const VISITOR_DIRECTIVE_EVENT = "client_directive";

/** Thread/run ids are client-minted correlators, never authority; bounded so they cannot bloat logs. */
const MAX_WIRE_ID_CHARS = 128;

export type VisitorChatWire = "legacy" | "ag-ui";

function selectsAgUi({ range }: { range: string }, _optional = {}): boolean {
  const [type, ...params] = range.split(";").map((part) => part.trim().toLowerCase());
  if (type !== "text/event-stream") return false;
  const values = new Map(params.map((param) => {
    const [name = "", value = ""] = param.split("=").map((piece) => piece.trim());
    return [name, value] as const;
  }));
  if (values.get("agui") !== "1") return false;
  const quality = values.get("q");
  return quality === undefined || Number(quality) > 0;
}

/** Picks the wire a visitor request negotiated. Only the explicit AG-UI media range selects it. */
export function selectVisitorChatWire({ accept }: { accept: string | undefined }, _optional = {}): VisitorChatWire {
  if (!accept) return "legacy";
  return accept.split(",").some((range) => selectsAgUi({ range })) ? "ag-ui" : "legacy";
}

export type VisitorChatInput =
  | { ok: true; message: string; rawHistory: unknown; turnId: string | null; attemptId: string | null; wireIds?: { threadId: string; runId: string }; pageSlug?: string }
  | { ok: false; status: 400 | 413; code: "VALIDATION" | "TOO_LARGE"; diagnostic: string };

function boundedId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_WIRE_ID_CHARS ? value : null;
}

function readMessage({ raw, maxMessageChars }: { raw: unknown; maxMessageChars: number }, _optional = {}): Extract<VisitorChatInput, { ok: false }> | { ok: true; message: string } {
  const message = typeof raw === "string" ? raw.trim() : "";
  if (message.length === 0) return { ok: false, status: 400, code: "VALIDATION", diagnostic: "message must be a non-empty string" };
  if (message.length > maxMessageChars) return { ok: false, status: 413, code: "TOO_LARGE", diagnostic: `message exceeds ${maxMessageChars} characters` };
  return { ok: true, message };
}

function readAgUiInput({ body, readTurnId, maxMessageChars }: { body: Record<string, unknown>; readTurnId: (required: { body: unknown }) => string | null; maxMessageChars: number }): VisitorChatInput {
  const threadId = boundedId(body.threadId);
  const runId = boundedId(body.runId);
  if (!threadId || !runId) return { ok: false, status: 400, code: "VALIDATION", diagnostic: "threadId and runId must be bounded non-empty strings" };
  const messages = Array.isArray(body.messages) ? body.messages as unknown[] : [];
  const last = messages.at(-1) as { role?: unknown; content?: unknown } | undefined;
  if (last?.role !== "user") return { ok: false, status: 400, code: "VALIDATION", diagnostic: "the last message must be the visitor's" };
  const live = readMessage({ raw: last.content, maxMessageChars });
  if (!live.ok) return live;
  // Prior entries are passive context: `resolveBoundedHistory` drops malformed ones one at a time
  // and applies the count/character limits, exactly as it does for the legacy `history` field.
  // Only bounded message/attempt correlators and the page hint are read; client tools/context/state are not authority.
  const forwarded = body.forwardedProps && typeof body.forwardedProps === "object" ? body.forwardedProps : {};
  const pageSlug = readPageSlug({ value: (forwarded as { pageSlug?: unknown }).pageSlug });
  return { ok: true, message: live.message, rawHistory: messages.slice(0, -1), turnId: readTurnId({ body: forwarded }), attemptId: readVisitorAttemptId({ body: forwarded }), wireIds: { threadId, runId },
    ...(pageSlug === null ? {} : { pageSlug }) };
}

/**
 * Normalizes either wire's body to one visitor turn, or a validation refusal the route answers
 * before any spend. The 2,000-character live-message guard applies to both.
 */
export function readVisitorChatInput(
  { body, wire, readTurnId, maxMessageChars }: { body: unknown; wire: VisitorChatWire; readTurnId: (required: { body: unknown }) => string | null; maxMessageChars: number },
  _optional = {},
): VisitorChatInput {
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (wire === "ag-ui") return readAgUiInput({ body: record, readTurnId, maxMessageChars });
  const live = readMessage({ raw: record.message, maxMessageChars });
  if (!live.ok) return live;
  return { ok: true, message: live.message, rawHistory: record.history, turnId: readTurnId({ body: record }), attemptId: readVisitorAttemptId({ body: record }) };
}

type VisitorTurnOutcome = { kind: "ok"; reason: string } | { kind: "error"; message: string; code?: string; errorId?: string };

/** One visitor turn's wire, whichever format was negotiated. */
export interface VisitorTurnWriter {
  start(required?: Record<string, never>, optional?: Record<string, never>): void;
  text(required: { delta: string }, optional?: Record<string, never>): void;
  directive(required: { value: unknown }, optional?: Record<string, never>): void;
  finish(required: { outcome: VisitorTurnOutcome }, optional?: Record<string, never>): void;
  /** The provider returned: a wire that requires a terminal gets one if none was written. */
  settle(required?: Record<string, never>, optional?: Record<string, never>): void;
}

/** The AG-UI writer adds the one standard pause terminal; the legacy wire has no equivalent. */
export interface VisitorAgUiWriter extends VisitorTurnWriter {
  /** Ends this segment with `RUN_FINISHED` `outcome.type: "interrupt"`. A pause is not a success. */
  interrupt(required: { interrupt: Interrupt }, optional?: Record<string, never>): void;
  /** One registry-delivered page action as TOOL_CALL_START/ARGS/END, under the open text message when there is one. */
  toolCall(required: { toolCallId: string; toolCallName: string; args: string }, optional?: Record<string, never>): void;
}
