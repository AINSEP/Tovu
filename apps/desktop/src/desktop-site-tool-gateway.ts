/** Electron/site adapter for D1's run tool views and D2's owner-session grants. */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { randomUUID } from "node:crypto";
import type { Principal, SurfaceEmission, SurfaceEmitter, ToolDescriptor } from "@jini-ai/core";
import { maskLocalPaths } from "@jini-ai/observability/support-bundle";
import { readFetchResponseText } from "@jini-ai/platform/fetch-with-timeout";
import { maskDiagnosticPaths } from "@tovu/contracts/diagnostics-redaction";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { parseToolExecutionLine, rehydrateToolExecutionError, ToolRpcError, type ToolExecutor, type ToolExecutionResult } from "@jini-ai/daemon";
import { describeRedactedError } from "./describe-redacted-error.ts";
import { DesktopIpcRefusal, RecordedDesktopIpcError } from "./desktop-ipc-failure.ts";
import { assertLoopbackAdminUrl } from "./desktop-auth.ts";
import type { TurnAddressee } from "./desktop-agent-tools.ts";

type Pad = Record<string, never>;
export interface DesktopSiteToolTarget {
  origin: string;
  workspaceId: string;
  /** The actual server lease, not its reusable port or directory. */
  generation: object;
}
interface GatewayPorts {
  resolveSite(required: { siteDir: string }, optional?: Pad): DesktopSiteToolTarget | undefined;
  request(required: { target: DesktopSiteToolTarget; path: string; init: RequestInit }, optional?: Pad): Promise<Response>;
}
type ScheduleDeadline = (required: { expire: () => void; timeoutMs: number }) => () => void;
type RequestPorts = GatewayPorts & { scheduleDeadline: ScheduleDeadline };
type ReadSiteReply<T> = (response: Response, signal: AbortSignal) => Promise<T>;

function scheduleNativeDeadline({ expire, timeoutMs }: { expire: () => void; timeoutMs: number }, _optional = {}): () => void {
  const timer = setTimeout(expire, timeoutMs);
  return () => clearTimeout(timer);
}

export interface PreparedDesktopSiteTools {
  descriptors: readonly ToolDescriptor[];
  executor: ToolExecutor;
  release(required: Pad, optional?: Pad): Promise<void>;
}
export interface DesktopSiteToolGateway {
  prepareRun(required: { runId: string; scope: TurnAddressee | null; principal: Principal }, optional?: { signal?: AbortSignal }): Promise<PreparedDesktopSiteTools | undefined>;
  answerSurface(required: { toolName: string; params: Record<string, unknown> }, optional?: Pad): Promise<unknown>;
}
interface Grant { id: string; runId: string; workspaceId: string; expiresAt: number }
const GRANTS = "/api/admin/v1/assistant/desktop-site-tools";
const ANSWERS = "/api/admin/v1/mcp-ui/tool-calls";
type Exchange = { toolName: string; answer: (body: unknown) => Promise<unknown> };

function unavailable({ scope }: { scope: TurnAddressee }, _optional = {}): PreparedDesktopSiteTools {
  const descriptor = { id: "site.tools_unavailable", description: `${scope.name}'s tools are unavailable this turn. Open the website and sign in, then start a new turn.`, readOnly: true };
  return { descriptors: [descriptor], executor: {
    execute: async () => ({ executionId: randomUUID(), status: "completed", output: { text: descriptor.description, isError: true } }),
    cancel: () => {}, getAuditRecord: () => null, resumeConfirmation: () => { throw new Error("No site approval is pending"); },
  }, release: async () => {} };
}

/** Bound the whole fetch/body operation, including ports that ignore AbortSignal. */
async function siteRequest<T>({ ports, target, path, method, body, read, timeoutMs, signal }: {
  ports: RequestPorts; target: DesktopSiteToolTarget; path: string; method: string; body?: unknown;
  read: ReadSiteReply<T>; timeoutMs: number; signal?: AbortSignal;
}, _optional = {}): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const cancelDeadline = ports.scheduleDeadline({ expire: () => controller.abort(new Error("Site tool request timed out")), timeoutMs });
  let rejectAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = () => reject(controller.signal.reason ?? new Error("Site tool request cancelled"));
    controller.signal.addEventListener("abort", rejectAbort, { once: true });
    if (controller.signal.aborted) rejectAbort();
  });
  try {
    assertLoopbackAdminUrl({ adminUrl: target.origin });
    const send = async (): Promise<Response> => {
      controller.signal.throwIfAborted();
      return ports.request({ target, path, init: {
        method, signal: controller.signal, redirect: "error", credentials: "include",
        headers: { origin: target.origin, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      } });
    };
    return await Promise.race([aborted, send().then(async response => {
      if (!response.ok && path !== ANSWERS) return rejectSiteToolRequest({ response, signal: controller.signal });
      return read(response, controller.signal);
    })]);
  } finally {
    cancelDeadline();
    signal?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", rejectAbort);
    controller.abort();
  }
}

async function consumeExecutionLine({ text, emitSurface, onTerminal }: {
  text: string; emitSurface?: SurfaceEmitter; onTerminal?: () => void;
}, _optional = {}): Promise<ToolExecutionResult | undefined> {
  // This stream comes from the captured site generation through its authenticated owner session.
  const line = parseToolExecutionLine({ text }, { authenticatedPeer: true });
  if (!line) throw new Error("Malformed site tool response");
  if (line.type === "surface") { await emitSurface?.(line.emission); return undefined; }
  if (line.type === "throw") { onTerminal?.(); throw rehydrateToolExecutionError({ error: line.error }, { authenticatedPeer: true }); }
  return line.result;
}

function decodeApprovalFailure(input: { value: unknown }, _optional = {}): { errorId: unknown; code: unknown; reason: string } | undefined {
  if (!isNonArrayRecord(input)) return undefined;
  const { code, error, errorId, message } = input.value;
  const wrapper = { value: error };
  const nested = isNonArrayRecord(wrapper) ? wrapper.value : {};
  return { code, errorId: errorId ?? nested.errorId, reason: refusalReason({ parts: [code ?? nested.code, message ?? nested.message ?? error] }) };
}

/** The site's own code and message, for the log; secrets are masked first.
 * @complexity O(n) in the reply text. */
function refusalReason({ parts }: { parts: unknown[] }, _optional = {}): string {
  const text = parts.filter((part): part is string => typeof part === "string" && part !== "").join(": ");
  const redacted = redactSecretShapes({ text }).text;
  const urlPathsMasked = maskDiagnosticPaths({ text: redacted });
  return maskLocalPaths({ text: urlPathsMasked });
}

/** Refusals may include arbitrary bytes. Read only the diagnostic prefix and never echo parser input. */
async function readSiteFailure({ response, signal }: { response: Response; signal: AbortSignal }, _optional = {}): Promise<ReturnType<typeof decodeApprovalFailure>> {
  try {
    const { text, truncated } = await readFetchResponseText({ response, signal, maxResponseBytes: 4 * 1024, result: "details", onLimit: "truncate" });
    if (truncated || !text.trim()) return undefined;
    return decodeApprovalFailure({ value: JSON.parse(text) });
  } catch (error) {
    if (signal.aborted) throw error;
    const cause = unreadableBodyCause({ error });
    console.warn("[desktop-site-tool-gateway] the site's refusal body could not be decoded:", cause);
    return { errorId: undefined, code: undefined, reason: `${cause} Try again from the site's admin screen.` };
  }
}

/** Why a refusal body gave nothing: a parse error quotes the body, so it is named only as invalid JSON;
 * a read failure keeps its class and masked message, so a dropped connection can be told from a bad body.
 * @complexity O(n) in the message length. */
function unreadableBodyCause({ error }: { error: unknown }, _optional = {}): string {
  if (error instanceof SyntaxError) return "The site returned invalid JSON.";
  return `The site response could not be read (${describeRedactedError({ err: error }, { redact: ({ text }) => refusalReason({ parts: [text] }) })}).`;
}

async function rejectSiteToolRequest({ response, signal }: { response: Response; signal: AbortSignal }, _optional = {}): Promise<never> {
  const failure = await readSiteFailure({ response, signal });
  const detail = failure?.reason || "Open the website and try again.";
  throw new ToolRpcError({ code: "TOOL_NOT_DISPATCHED", message: `Site tools unavailable (HTTP ${response.status}). ${detail}` });
}

async function readApprovalReply({ response, signal }: { response: Response; signal: AbortSignal }, _optional = {}): Promise<unknown> {
  if (response.ok) return response.json();
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch((error: unknown) => {
      console.debug("Could not cancel the denied approval response", describeErrorForLog({ err: error }));
    });
    throw new DesktopIpcRefusal("The site did not allow this approval. Open its admin and sign in again.");
  }
  const body = await readSiteFailure({ response, signal });
  return rejectApprovalReply({ status: response.status, body });
}

function rejectApprovalReply({ status, body }: { status: number; body: ReturnType<typeof decodeApprovalFailure> }, _optional = {}): never {
  const { code, errorId, reason } = body ?? {};
  if (status === 409 && code === "SURFACE_NOT_PENDING") throw new DesktopIpcRefusal("Unknown or expired site approval");
  // This response came through the captured generation's authenticated loopback session.
  if (status >= 500 && typeof errorId === "string" && /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(errorId)) {
    throw new RecordedDesktopIpcError({ errorId });
  }
  const suffix = reason ? `: ${reason}` : "";
  throw new Error(`Could not deliver site approval (HTTP ${status})${suffix}`);
}

/** Jini owns the wire format; this adapter only reads Electron's Web Response stream. */
async function executionStream({ response, emitSurface, onTerminal, signal }: { response: Response; emitSurface?: SurfaceEmitter; onTerminal?: () => void; signal: AbortSignal }, _optional = {}): Promise<ToolExecutionResult> {
  if (!response.body) throw new Error("Missing site tool stream");
  const reader = response.body.getReader();
  let released = false;
  const releaseReader = (): void => {
    if (released) return;
    released = true;
    void reader.cancel().catch((error: unknown) => {
      console.debug("Could not cancel the site tool event stream", describeErrorForLog({ err: error }));
    });
    reader.releaseLock();
  };
  signal.addEventListener("abort", releaseReader, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      const { lines, rest } = splitStreamLines({ buffer: buffer + decoder.decode(chunk.value, { stream: !chunk.done }), done: chunk.done });
      buffer = rest;
      for (const text of lines) {
        const result = await consumeExecutionLine({ text, emitSurface, onTerminal });
        if (result) return result;
      }
      if (chunk.done) throw new Error("Site tool outcome missing");
    }
  } finally {
    signal.removeEventListener("abort", releaseReader);
    releaseReader();
  }
}

/** Splits the buffered stream text into its complete non-blank lines plus the unterminated remainder,
 *  which is flushed as a final line once the stream is done. Split from `executionStream` to keep it
 *  under the desktop complexity ceiling. */
function splitStreamLines({ buffer, done }: { buffer: string; done: boolean }, _optional = {}): { lines: string[]; rest: string } {
  if (buffer.length > 4 * 1024 * 1024) throw new Error("Site tool response too large");
  const lines = buffer.split("\n");
  let rest = lines.pop()!;
  if (done && rest.trim()) { lines.push(rest); rest = ""; }
  return { lines: lines.filter(line => line.trim()), rest };
}

function rememberExchanges({ emission, toolName, answer, exchanges, owned }: {
  emission: SurfaceEmission; toolName: string; answer: Exchange["answer"]; exchanges: Map<string, Exchange>; owned: Set<string>;
}, _optional = {}) {
  // Exchange IDs may be embedded in sandbox HTML. Only emitted IDs become answer capabilities.
  const wire = JSON.stringify(emission);
  for (const match of wire.matchAll(/__exchangeId\\*"\s*:\s*\\*"([^"\\]+)/g)) {
    const id = match[1]!;
    if (exchanges.has(id) && !owned.has(id)) throw new Error("Duplicate site approval exchange");
    exchanges.set(id, { toolName, answer }); owned.add(id);
  }
}

/** Refuses a call this grant did not issue, or one asking for a confirmation the grant cannot give.
 *  Split from `grantExecutor`'s `execute` to keep it under the desktop complexity ceiling. */
function assertGrantedCall({ call, requireConfirmation, runId, principal, descriptors }: {
  call: Parameters<ToolExecutor["execute"]>[0]; requireConfirmation: unknown; runId: string; principal: Principal; descriptors: readonly ToolDescriptor[];
}, _optional = {}): void {
  if (call.run.id !== runId || call.principal.id !== principal.id || !descriptors.some(tool => tool.id === call.toolId)) throw new Error("Foreign site tool call");
  if (requireConfirmation) throw new Error("Additional desktop confirmation is unsupported by this site grant");
}

function grantExecutor({ runId, principal, descriptors, request, assertLive, exchanges, active }: {
  runId: string; principal: Principal; descriptors: readonly ToolDescriptor[];
  request: <T>(path: string, method: string, body: unknown, read: ReadSiteReply<T>, signal?: AbortSignal) => Promise<T>;
  assertLive: () => void; exchanges: Map<string, Exchange>; active: Map<string, AbortController>;
}, _optional = {}): ToolExecutor {
  return {
    execute: async (call, options = {}) => {
      assertLive();
      assertGrantedCall({ call, requireConfirmation: options.requireConfirmation, runId, principal, descriptors });
      options.signal?.throwIfAborted();
      const executionId = randomUUID();
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const owned = new Set<string>();
      let terminalKnown = false;
      active.set(executionId, controller);
      const answer = (body: unknown) => { assertLive(); return request(ANSWERS, "POST", body, (response, replySignal) => readApprovalReply({ response, signal: replySignal }), signal); };
      try {
        return await request("executions", "POST", { executionId, toolId: call.toolId, input: call.input }, (response, requestSignal) => executionStream({ response, signal: requestSignal, onTerminal: () => { terminalKnown = true; },
          emitSurface: async emission => {
            signal.throwIfAborted();
            rememberExchanges({ emission, toolName: call.toolId, answer, exchanges, owned });
            await options.emitSurface?.(emission);
          },
        }), signal);
      } catch (cause) {
        if (terminalKnown || cause instanceof ToolRpcError) throw cause;
        // Fetch cannot prove whether a write committed. Never retry, even when headers were lost.
        throw new ToolRpcError({ code: "TOOL_OUTCOME_UNKNOWN", message: "Site tool outcome is unknown; do not automatically repeat this call." }, { cause });
      } finally { controller.abort(); active.delete(executionId); for (const id of owned) exchanges.delete(id); }
    },
    cancel: ({ executionId }) => active.get(executionId)?.abort(),
    resumeConfirmation: () => { throw new Error("Answer the originating site's approval surface"); },
    getAuditRecord: () => null,
  };
}

function validateGrant({ grant, target, runId }: { grant: Grant; target: DesktopSiteToolTarget; runId: string }, _optional = {}) {
  if (typeof grant.id !== "string" || !grant.id || grant.workspaceId !== target.workspaceId || grant.runId !== runId || !Number.isFinite(grant.expiresAt)) {
    throw new Error("Invalid site tool grant");
  }
}

function validateCatalog({ tools }: { tools: ToolDescriptor[] }, _optional = {}) {
  if (!Array.isArray(tools) || tools.some(tool => !tool || typeof tool.id !== "string" || tool.id.startsWith("desktop.") || tool.metadata?.mcpSource?.id === "tovu-desktop")) {
    throw new Error("Invalid site tool catalog");
  }
}

async function prepareSite({ ports, target, runId, principal, scope, timeoutMs, signal, exchanges }: {
  ports: RequestPorts; target: DesktopSiteToolTarget; runId: string; principal: Principal; scope: TurnAddressee;
  timeoutMs: number; signal?: AbortSignal; exchanges: Map<string, Exchange>;
}, _optional = {}): Promise<PreparedDesktopSiteTools> {
  const base = { ports, target, timeoutMs };
  const grant = await siteRequest({ ...base, path: GRANTS, method: "POST", body: { workspaceId: target.workspaceId, runId }, read: response => response.json() as Promise<Grant>, signal });
  let released = false;
  const active = new Map<string, AbortController>();
  const query = new URLSearchParams({ workspaceId: target.workspaceId, runId });
  const root = `${GRANTS}/${encodeURIComponent(grant.id)}`;
  const assertLive = () => {
    const current = ports.resolveSite({ siteDir: scope.siteDir });
    if (released || !current || current.generation !== target.generation || current.origin !== target.origin || current.workspaceId !== target.workspaceId) throw new Error("Site stopped or restarted; tools unavailable for this run");
    if (Date.now() >= grant.expiresAt) throw new Error("Site tool grant expired");
  };
  const release = async () => {
    if (released) return;
    released = true;
    for (const controller of active.values()) controller.abort();
    const current = ports.resolveSite({ siteDir: scope.siteDir });
    if (current?.generation !== target.generation || current.origin !== target.origin || current.workspaceId !== target.workspaceId) return;
    await siteRequest({ ...base, path: `${root}?${query}`, method: "DELETE", read: async () => undefined, timeoutMs: Math.min(timeoutMs, 2000) }).catch((error: unknown) => {
      console.debug("Could not release the site tool connection", describeErrorForLog({ err: error }));
    });
  };
  try {
    validateGrant({ grant, target, runId });
    assertLive();
    const listed = await siteRequest({ ...base, path: `${root}/tools?${query}`, method: "GET", read: response => response.json() as Promise<{ tools: ToolDescriptor[] }>, signal });
    validateCatalog(listed);
    const descriptors = Object.freeze(structuredClone(listed.tools));
    const request = <T>(path: string, method: string, body: unknown, read: ReadSiteReply<T>, callSignal?: AbortSignal) => {
      assertLive();
      return siteRequest({ ...base, path: path === ANSWERS ? path : `${root}/${path}`, method,
        body: path === ANSWERS ? body : { ...(body as object), workspaceId: target.workspaceId, runId }, read, signal: callSignal });
    };
    signal?.throwIfAborted();
    assertLive();
    return { descriptors, executor: grantExecutor({ runId, principal, descriptors, request, assertLive, exchanges, active }), release };
  } catch (error) { await release(); throw error; }
}

export function createDesktopSiteToolGateway(
  { resolveSite, request }: GatewayPorts,
  { timeoutMs = 60_000, scheduleDeadline = scheduleNativeDeadline }: { timeoutMs?: number; scheduleDeadline?: ScheduleDeadline } = {},
): DesktopSiteToolGateway {
  const ports = { resolveSite, request, scheduleDeadline };
  const exchanges = new Map<string, Exchange>();
  return {
    prepareRun: async ({ runId, scope, principal }, { signal } = {}) => {
      if (!scope) return undefined;
      try {
        const target = resolveSite({ siteDir: scope.siteDir });
        if (!target) return unavailable({ scope });
        return await prepareSite({ ports, target: Object.freeze({ ...target }), runId, scope, principal, timeoutMs, signal, exchanges });
      } catch (error) {
        if (signal?.aborted) throw error;
        return unavailable({ scope });
      }
    },
    answerSurface: async ({ toolName, params }) => {
      const id = params.__exchangeId;
      const exchange = typeof id === "string" ? exchanges.get(id) : undefined;
      if (!exchange || exchange.toolName !== toolName) throw new DesktopIpcRefusal("Unknown or expired site approval");
      return exchange.answer({ toolName, params });
    },
  };
}
