import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import type { ChatMessage } from "@jini-ai/chat/core";
import { assistantJourneyApi, journeyJson } from "./assistant-journey-state.js";

export interface PreviewRunContext {
  conversationId: string;
  assistantMessageId: string;
  attachmentIds: string[];
  userMessage: ChatMessage;
}
export interface PreviewMessageWrite { conversationId: string; message: ChatMessage }
interface PreviewRequest { url: string; method: string; data?: unknown }
interface PreviewReply { status: number; contentType: string; body: string }
const RUN_ID = "t30-preview-run";
const RUN_PATH = `/api/runs/${RUN_ID}`;
const ANSWER = "T30 preview fixture: no model was contacted.";

function jsonReply({ status = 200, body }: { status?: number; body: unknown }, _optional = {}): PreviewReply {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

function requireText({ value, label }: { value: unknown; label: string }, _optional = {}): string {
  assert.ok(typeof value === "string" && value.length > 0, `Visual preview run needs ${label}`);
  return value;
}

function readContext({ data }: { data: unknown }, _optional = {}): PreviewRunContext {
  const body = data as { contextRef?: unknown } | null;
  const raw = requireText({ value: body?.contextRef, label: "a JSON contextRef" });
  let context: PreviewRunContext;
  try { context = JSON.parse(raw) as PreviewRunContext; }
  catch { throw new Error("Visual preview run needs a valid JSON contextRef"); }
  assert.ok(context && typeof context === "object", "Visual preview run needs an object contextRef");
  requireText({ value: context.conversationId, label: "a conversation identity" });
  requireText({ value: context.assistantMessageId, label: "an assistant message identity" });
  assert.equal(context.userMessage?.role, "user", "Visual preview run needs the submitted user message");
  requireText({ value: context.userMessage.id, label: "a user message identity" });
  assert.equal(typeof context.userMessage.content, "string", "Visual preview run needs user message text");
  assert.ok(Array.isArray(context.userMessage.attachments) && context.userMessage.attachments.length > 0,
    "Visual preview run needs uploaded attachments");
  assert.deepEqual(context.attachmentIds, context.userMessage.attachments.map(file => file.path),
    "Visual preview run attachment references must match the submitted message");
  return context;
}

function checkpointReply(
  { saved, messageId }: { saved: PreviewMessageWrite | undefined; messageId: unknown }, _optional = {},
): PreviewReply {
  if (!saved || messageId !== saved.message.id) {
    return jsonReply({ status: 404, body: { error: "Visual preview checkpoint has no matching message" } });
  }
  return jsonReply({ body: saved });
}

/** A browser-only completion fixture, not daemon admission/claim/recovery evidence. Writes go
 * through the real chat API so a reload cannot pass from an in-memory transcript substitute.
 * Explicitly save the accepted user turn: current clients leave inputPending to server admission. */
export function createVisualPreviewRun(
  { write }: { write: (required: PreviewMessageWrite) => Promise<void> }, _optional = {},
) {
  const starts: PreviewRunContext[] = [];
  let saved: PreviewMessageWrite | undefined;
  async function accept({ data }: { data: unknown }, _options = {}): Promise<PreviewReply> {
    if (starts.length) return jsonReply({ status: 409, body: { error: "Visual preview fixture accepts one turn per test" } });
    const context = readContext({ data });
    const { conversationId } = context;
    await write({ conversationId, message: { ...context.userMessage, inputPending: undefined } });
    const message: ChatMessage = { id: context.assistantMessageId, role: "assistant", content: ANSWER,
      events: [{ kind: "text", text: ANSWER }], runId: RUN_ID, runStatus: "succeeded" };
    await write({ conversationId, message });
    saved = { conversationId, message };
    starts.push(context);
    return jsonReply({ status: 201, body: { run: { id: RUN_ID, state: "succeeded" },
      messageId: message.id, conversationId } });
  }
  async function respond({ url, method, data }: PreviewRequest, _options = {}): Promise<PreviewReply | null> {
    const parsed = new URL(url, "http://visual-fixture.invalid");
    if (parsed.pathname === "/api/runs" && method === "POST") return accept({ data });
    if (parsed.pathname !== RUN_PATH && !parsed.pathname.startsWith(`${RUN_PATH}/`)) return null;
    const operation = parsed.pathname.slice(RUN_PATH.length);
    const handlers: Record<string, () => PreviewReply> = {
      "GET /events": () => terminalStream(),
      "GET /checkpoint": () => checkpointReply({ saved, messageId: parsed.searchParams.get("messageId") }),
      "POST /recover": () => checkpointReply({ saved, messageId: (data as { messageId?: string } | undefined)?.messageId }),
      "GET ": () => jsonReply({ body: { run: { id: RUN_ID, state: "succeeded" } } }),
    };
    return handlers[`${method} ${operation}`]?.()
      ?? jsonReply({ status: 405, body: { error: "Visual preview fixture does not support this run operation" } });
  }
  return { starts, respond };
}

function terminalStream(_required = {}, _optional = {}): PreviewReply {
  const frame = { runId: RUN_ID, eventId: "1", opaqueCursor: "1", protocolVersion: 1,
    ts: new Date(0).toISOString(), kind: "end", payload: { status: "succeeded", code: 0 }, durability: "durable" };
  return { status: 200, contentType: "text/event-stream", body: `id: 1\nevent: end\ndata: ${JSON.stringify(frame)}\n\n` };
}

export async function installVisualPreviewRun({ page }: { page: Page }, _optional = {}) {
  const api = assistantJourneyApi({ page });
  const run = createVisualPreviewRun({ write: async ({ conversationId, message }) => {
    await journeyJson({ api, method: "PUT", data: message,
      url: `/api/assistant/chats/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(message.id)}` });
  } });
  await page.route(url => url.pathname === "/api/runs" || url.pathname === RUN_PATH || url.pathname.startsWith(`${RUN_PATH}/`), async route => {
    const request = route.request();
    const reply = await run.respond({ url: request.url(), method: request.method(),
      data: request.postData() ? request.postDataJSON() : undefined });
    if (reply) await route.fulfill(reply);
    else await route.fallback();
  });
  // A changed execution mode must fail locally instead of contacting a real model during capture.
  await page.route(url => ["/api/admin/v1/assistant/byok-turn", "/api/admin/v1/assistant/ag-ui-run"].includes(url.pathname),
    route => route.fulfill({ status: 503, json: { error: "T30 preview evidence requires its Local CLI transport fixture" } }));
  return run;
}
