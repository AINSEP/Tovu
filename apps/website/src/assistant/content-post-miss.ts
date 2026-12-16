import { ToolInputError } from "@jini-ai/core";
import { recordFailureOutcome, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ToolExecutor } from "@jini-ai/daemon";
import { readDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

const CARD = "content_read.content_post";
const CODE = "CONTENT_POST_NOT_FOUND";
const PREFIX = `${CODE}:`;

/** The CMS publishes the code as a prefix. Only the private site RPC needs it in
 * the message, since Jini serializes validation errors without the exception or cause. */
export function contentPostReadError({ toolId, error, input, resolved }: {
  toolId: string; error: unknown; input: Record<string, unknown>; resolved: boolean;
}, _options = {}): unknown {
  if (toolId !== CARD || !(error instanceof ToolInputError) || !error.message.startsWith(PREFIX)) return error;
  const id = input.id ?? input.slug;
  if (typeof id !== "string") return error;
  // A resolver refusal (e.g. the admin home handle) already explains which slug is missing.
  const message = resolved ? `No ${input.kind === "page" ? "page" : "post"} with id ${id} was found.`
    : error.message.slice(PREFIX.length).trimStart();
  return new ToolInputError({ message: readDaemonCallContext() ? `${PREFIX} ${message}` : message }, { cause: error });
}

/** After the site has settled and audited the failed read, deliver its refusal as
 * an MCP error result. Jini renders HTTP failures with transport text, but preserves
 * isError, content and structuredContent on a delivered MCP envelope. */
export function withDelegatedContentPostMiss({ inner, reporter }: {
  inner: ToolExecutor; reporter: Pick<ErrorReporter, "record">;
}, _options = {}): ToolExecutor {
  return {
    ...inner,
    async execute(call, options) {
      const result = await inner.execute(call, options);
      if (call.toolId !== CARD || result.status !== "failed" || result.errorKind !== "validation"
        || !result.error?.startsWith(PREFIX)) return result;
      const message = redactSecretShapes({ text: result.error.slice(PREFIX.length).trimStart() }).text;
      const { copy, reference } = recordFailureOutcome({
        error: new Error(CODE), step: "Read post or page", operation: "tool.call", message,
      }, { reporter });
      return { executionId: result.executionId, status: "completed", output: {
        isError: true, content: [{ type: "text", text: copy }],
        structuredContent: { code: CODE, errorId: reference },
      } };
    },
  };
}
