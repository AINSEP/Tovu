import { AsyncLocalStorage } from "node:async_hooks";
import { ToolInputError } from "@jini-ai/core";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { jsonResponse } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ToolExecutionResult, ToolExecutor } from "@jini-ai/daemon";
import { delegatedToolRoutes } from "@jini-ai/daemon/http";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

const CARD = "content_read.content_post";
const CODE = "CONTENT_POST_NOT_FOUND";
const PREFIX = `${CODE}:`;
type Reporter = Pick<ErrorReporter, "record">;
type MissResult = ToolExecutionResult & { errorCode?: typeof CODE; errorId?: string };
type MissCapture = { selector?: Record<string, unknown>; miss?: ContentPostMiss };
const capturedMiss = new AsyncLocalStorage<MissCapture>();

class ContentPostMiss extends ToolInputError {
  readonly code = CODE;
}

/** Translate the CMS's published validation code at its producer boundary. */
export function contentPostReadError({ toolId, error, input, resolved }: {
  toolId: string; error: unknown; input: Record<string, unknown>; resolved: boolean;
}, _options = {}): unknown {
  if (toolId !== CARD || !(error instanceof ToolInputError) || !error.message.startsWith(PREFIX)) return error;
  const capture = capturedMiss.getStore();
  const message = resolved ? missingSelector({ input, original: capture?.selector }) : error.message.slice(PREFIX.length).trimStart();
  if (message === undefined) return error;
  const miss = new ContentPostMiss({ message }, { cause: error });
  if (capture) capture.miss = miss;
  return miss;
}

function missingSelector({ input, original }: { input: Record<string, unknown>; original: Record<string, unknown> | undefined }, _options = {}) {
  const selectors = original ?? input;
  const key = selectors.id === undefined ? "slug" : "id";
  const selector = selectors[key];
  if (typeof selector !== "string") return undefined;
  const kind = input.kind === "page" || input.kind === "post" ? input.kind : "post or page";
  return `No ${kind} with ${key} ${selector} was found.`;
}

/** Carry the typed miss past Jini's validation catch on line-stream transports. */
export function withContentPostMissResult({ inner }: { inner: ToolExecutor }, _options = {}): ToolExecutor {
  return { ...inner, async execute(call, options) {
    if (call.toolId !== CARD) return inner.execute(call, options);
    const input = { value: call.input };
    const capture: MissCapture = isNonArrayRecord(input) ? { selector: input.value } : {};
    const result = await capturedMiss.run(capture, () => inner.execute(call, options));
    if (result.status !== "failed" || result.errorKind !== "validation" || result.error === undefined || !capture.miss) return result;
    const error = redactSecretShapes({ text: result.error }).text;
    const miss: MissResult = { ...result, error, errorCode: capture.miss.code };
    return miss;
  } };
}

export function recordContentPostMiss({ inner, reporter }: { inner: ToolExecutor; reporter: Reporter }, _options = {}): ToolExecutor {
  return { ...inner, async execute(call, options) {
    const result: MissResult = await inner.execute(call, options);
    if (result.error === undefined || !isContentPostMiss({ toolId: call.toolId, result })) return result;
    const { copy, reference } = describeMiss({ reporter, error: result.error });
    return { ...result, error: copy, errorId: reference };
  } };
}

function isContentPostMiss({ toolId, result }: { toolId: string; result: MissResult }, _options = {}) {
  return toolId === CARD && result.status === "failed" && result.errorKind === "validation"
    && result.errorCode === CODE && typeof result.error === "string";
}

function describeMiss({ reporter, error }: { reporter: Reporter; error: string }, _options = {}) {
  const { errorId } = reporter.record({ error: new Error(CODE), step: "Read post or page", operation: "tool.call" });
  return { copy: `${error} (error ${errorId})`, reference: errorId };
}

/** Jini maps failed validation to HTTP 400. The MCP gateway needs its error envelope in a JSON response. */
export function contentPostDelegatedRoutes({ deps, host, reporter }: Parameters<typeof delegatedToolRoutes>[0] & {
  reporter: Reporter;
}, _options = {}) {
  const requestMiss = new AsyncLocalStorage<{ error?: string }>();
  const inner = deps.toolExecutor;
  const toolExecutor: ToolExecutor = { ...inner, async execute(call, options) {
    const result: MissResult = await inner.execute(call, options);
    const request = requestMiss.getStore();
    if (request && result.error !== undefined && isContentPostMiss({ toolId: call.toolId, result })) request.error = result.error;
    return result;
  } };
  const routes = delegatedToolRoutes({ deps: { ...deps, toolExecutor }, host });
  if (routes.length === 0) return routes;
  return routes.map(route => ({ ...route, async handler(call) {
    const capture: { error?: string } = {};
    const response = await requestMiss.run(capture, () => route.handler(call));
    if (response.status !== 400 || capture.error === undefined) return response;
    await response.body?.cancel();
    const { copy, reference } = describeMiss({ reporter, error: capture.error });
    return jsonResponse({ status: 200, body: { result: {
      isError: true, content: [{ type: "text", text: copy }],
      structuredContent: { code: CODE, errorId: reference },
    } } });
  } }));
}
