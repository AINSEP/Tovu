import type { ElectronApplication } from "@playwright/test";
import type { TovuRendererReading, TovuTranscriptApi, TovuTranscriptRequest } from "./_transcript-profile.js";
import { TOVU_TRANSCRIPT_DOM_SOURCE } from "./_transcript-profile.js";

interface ProfileGuest {
  getType(): string;
  getOSProcessId(): number;
  executeJavaScript(source: string): Promise<TovuRendererReading["transcript"]>;
  debugger: { sendCommand(method: string): Promise<Record<string, unknown>> };
}

/** Self-contained main-process callback: no checkout imports survive app.evaluate serialization. */
export async function sampleTovuTranscriptGuest(
  { webContents }: { webContents: { fromId(id: number): ProfileGuest | undefined } },
  { guestId = 0, source = "" }: { guestId?: number; source?: string } = {},
): Promise<TovuRendererReading> {
  const guest = webContents.fromId(guestId);
  if (!guest || guest.getType() !== "webview") throw new Error("The selected Tovu site guest no longer exists.");
  const pid = guest.getOSProcessId();
  // Read heap before the text-byte probe allocates TextEncoder buffers. No GC or heap snapshot.
  const heap = await guest.debugger.sendCommand("Runtime.getHeapUsage") as TovuRendererReading["heap"];
  const dom = await guest.debugger.sendCommand("Memory.getDOMCounters") as TovuRendererReading["dom"];
  const transcript = await guest.executeJavaScript(source);
  if (guest.getOSProcessId() !== pid) throw new Error("The Tovu site renderer changed during sampling; repeat the profile with a stable guest.");
  return { pid, heap: { usedSize: heap.usedSize, totalSize: heap.totalSize },
    dom: { documents: dom.documents, nodes: dom.nodes, jsEventListeners: dom.jsEventListeners }, transcript };
}

/** Keep multi-MB seed uploads/verification in main, outside the measured site's JS heap. */
export function tovuTranscriptApi({ app, guestId }: { app: ElectronApplication; guestId: number }, _optional = {}): TovuTranscriptApi {
  return async (request: TovuTranscriptRequest) => app.evaluate(async ({ webContents }, input) => {
    type NetworkGuest = { getType(): string; getURL(): string; session: { fetch(url: string, init: RequestInit): Promise<Response> } };
    const guest = webContents.fromId(input.guestId) as NetworkGuest | undefined;
    if (!guest || guest.getType() !== "webview") throw new Error("Tovu transcript seed has no authenticated site guest.");
    const origin = new URL(guest.getURL()).origin;
    try {
      const response = await guest.session.fetch(`${origin}${input.request.path}`, {
        method: input.request.method, credentials: "include", signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/json", origin },
        ...(input.request.body === undefined ? {} : { body: JSON.stringify(input.request.body) }),
      });
      if (!response.ok) { await response.body?.cancel(); return { status: response.status, body: null }; }
      return { status: response.status, body: await response.json() as unknown };
    } catch { throw new Error("Tovu transcript seed transport failed. Inspect site readiness and the cloud trace."); }
  }, { guestId, request });
}

/** Exact guest identity prevents measuring a different site after a view switch. */
export async function connectTovuTranscriptProbe({ app, guestId }: { app: ElectronApplication; guestId: number }, _optional = {}) {
  await app.evaluate(({ webContents }, id) => {
    type DebugGuest = { getType(): string; debugger: { isAttached(): boolean; attach(version: string): void } };
    const guest = webContents.fromId(id) as DebugGuest | undefined;
    if (!guest || guest.getType() !== "webview") throw new Error("Tovu transcript profiling requires the selected site guest.");
    if (guest.debugger.isAttached()) throw new Error("Tovu transcript profiling requires an unattached guest debugger. Close guest DevTools before retrying.");
    guest.debugger.attach("1.3");
  }, guestId);
  return {
    sample: async () => app.evaluate(sampleTovuTranscriptGuest, { guestId, source: TOVU_TRANSCRIPT_DOM_SOURCE }),
    dispose: async () => app.evaluate(({ webContents }, id) => {
      const guest = webContents.fromId(id) as { debugger: { isAttached(): boolean; detach(): void } } | undefined;
      if (guest?.debugger.isAttached()) guest.debugger.detach();
    }, guestId),
  };
}

/** Executes only the runner's own source in the selected scratch guest, never the host renderer. */
export async function evaluateTovuTranscriptGuest<T>({ app, guestId, source }: { app: ElectronApplication; guestId: number; source: string }, _optional = {}): Promise<T> {
  return app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.fromId(input.guestId) as { executeJavaScript(source: string): Promise<T> } | undefined;
    if (!guest) throw new Error("The selected Tovu site guest no longer exists.");
    return guest.executeJavaScript(input.source);
  }, { guestId, source });
}
