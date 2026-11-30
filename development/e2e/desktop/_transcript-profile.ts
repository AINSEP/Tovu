import { isDeepStrictEqual } from "node:util";
import type { TovuProfileTranscript } from "./fixtures/long-transcript.js";

export interface TovuTranscriptRequest {
  method: "POST" | "PUT" | "GET";
  path: string;
  body?: unknown;
}
export type TovuTranscriptApi = (required: TovuTranscriptRequest, optional?: {}) => Promise<{ status: number; body: unknown }>;

function requireSeedStatus({ status, expected, step }: { status: number; expected: number; step: string }, _optional = {}): void {
  // Server/transport errors may include payloads. Evidence only needs the failed step and status.
  if (status !== expected) throw new Error(`Tovu transcript seed ${step} returned HTTP ${status}.`);
}

/** Sequential inserts preserve the position order used by the real site's chat store. */
export async function seedTovuProfileTranscript({ fixture, request }: { fixture: TovuProfileTranscript; request: TovuTranscriptApi }, _optional = {}): Promise<string> {
  const base = "/api/assistant/chats";
  const created = await request({ method: "POST", path: base, body: {} });
  requireSeedStatus({ status: created.status, expected: 201, step: "creation" });
  const id = (created.body as { conversation?: { id?: unknown } } | null)?.conversation?.id;
  if (typeof id !== "string" || !id) throw new Error("Tovu transcript seed creation did not return a conversation id.");
  const chatPath = `${base}/${encodeURIComponent(id)}/messages`;
  for (const [index, message] of fixture.messages.entries()) {
    const saved = await request({ method: "PUT", path: `${chatPath}/${encodeURIComponent(message.id)}`, body: message });
    requireSeedStatus({ status: saved.status, expected: 200, step: `message ${index + 1}` });
  }
  const restored = await request({ method: "GET", path: chatPath });
  requireSeedStatus({ status: restored.status, expected: 200, step: "verification" });
  const messages = (restored.body as { messages?: unknown } | null)?.messages;
  if (!isDeepStrictEqual(messages, fixture.messages)) throw new Error("Tovu transcript seed verification does not match the seeded transcript.");
  return id;
}

export type TranscriptPhase = "baseline" | "restore" | "older-message" | "tool-expanded" | "tool-collapsed";
export interface TovuRendererReading {
  pid: number;
  heap: { usedSize: number; totalSize: number };
  dom: { documents: number; nodes: number; jsEventListeners: number };
  transcript: { messages: number; [key: string]: number };
}
interface JourneyPorts {
  now: () => number;
  sample: (required: { phase: TranscriptPhase }, optional?: {}) => Promise<TovuRendererReading>;
  restore: () => Promise<void>;
  older: () => Promise<void>;
  expand: () => Promise<void>;
  collapse: () => Promise<void>;
}
interface JourneyObservation {
  phase: TranscriptPhase; startedAtMs: number; finishedAtMs: number; actionMs: number; reading: TovuRendererReading;
}
interface JourneyFailure {
  phase: TranscriptPhase; kind: "action" | "sample" | "renderer-changed" | "invalid-reading" | "baseline-not-empty";
}

function validReading({ reading }: { reading: TovuRendererReading }, _optional = {}): boolean {
  const counters = [reading.heap.usedSize, reading.heap.totalSize, reading.dom.documents, reading.dom.nodes,
    reading.dom.jsEventListeners, reading.transcript.messages, ...Object.values(reading.transcript)];
  return Number.isInteger(reading.pid) && reading.pid > 0 && counters.every(value => Number.isFinite(value) && value >= 0)
    && reading.heap.totalSize >= reading.heap.usedSize;
}

/** One bounded Tovu guest journey; failures retain earlier observations, never private errors. */
export async function measureTovuTranscriptJourney(ports: JourneyPorts, _optional = {}) {
  const observations: JourneyObservation[] = [];
  const origin = ports.now();
  const phases = [
    ["baseline", async () => {}], ["restore", ports.restore], ["older-message", ports.older],
    ["tool-expanded", ports.expand], ["tool-collapsed", ports.collapse],
  ] as const;
  let failure: JourneyFailure | null = null;
  for (const [phase, act] of phases) {
    const startedAtMs = ports.now() - origin;
    try { await act(); }
    catch { failure = { phase, kind: "action" }; break; }
    const actionMs = ports.now() - origin - startedAtMs;
    let reading: TovuRendererReading;
    try { reading = await ports.sample({ phase }); }
    catch { failure = { phase, kind: "sample" }; break; }
    if (!validReading({ reading })) { failure = { phase, kind: "invalid-reading" }; break; }
    observations.push({ phase, startedAtMs, actionMs, finishedAtMs: ports.now() - origin, reading });
    if (phase === "baseline" && reading.transcript.messages !== 0) { failure = { phase, kind: "baseline-not-empty" }; break; }
    if (reading.pid !== observations[0]!.reading.pid) { failure = { phase, kind: "renderer-changed" }; break; }
  }
  return { complete: failure === null, failure, observations };
}

/** Standalone browser source: packaged guests cannot import files from the checkout.
 * Counts both old mounted-hidden panels and newer lazy panels without asserting a Jini policy.
 * UTF-8 encoding allocates temporary buffers; run only at phase boundaries, never per frame. */
export const TOVU_TRANSCRIPT_DOM_SOURCE = `(() => {
  const root = document.querySelector('[data-testid="admin-chat-driver-root"] .jini-message-list');
  const all = selector => Array.from(root?.querySelectorAll(selector) ?? []);
  const bytes = node => new TextEncoder().encode(node.textContent ?? '').byteLength;
  const heads = all('.op-card-head[aria-expanded]');
  const pre = all('pre');
  const collapsed = pre.filter(node => {
    const panel = node.closest('.accordion-collapsible');
    return panel && !panel.classList.contains('open');
  });
  return {
    viewportWidth: innerWidth, viewportHeight: innerHeight, devicePixelRatio,
    messages: all('[data-message-id]').length,
    elements: all('*').length,
    toolCards: heads.length,
    collapsedToolCards: heads.filter(node => node.getAttribute('aria-expanded') === 'false').length,
    expandedToolCards: heads.filter(node => node.getAttribute('aria-expanded') === 'true').length,
    preElements: pre.length,
    preTextBytes: pre.reduce((sum, node) => sum + bytes(node), 0),
    collapsedPreElements: collapsed.length,
    collapsedPreTextBytes: collapsed.reduce((sum, node) => sum + bytes(node), 0),
  };
})()`;
