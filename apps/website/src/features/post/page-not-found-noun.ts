import { isRecord, ToolInputError, type ToolRegistration } from "@jini-ai/core";

/**
 * @file Calls a missing page a page. The post store holds both posts and pages and words every
 * miss as "post '<id>' was not found", which the assistant repeats to a person who asked about a
 * page. Only the noun changes; the code and the id stay as they were.
 */

const POST_MISS = /^CONTENT_POST_NOT_FOUND: post (?=')/;

function inPageWords({ error, input }: { error: unknown; input: unknown }): unknown {
  const asked = { value: input };
  const askedForPage = isRecord(asked) && asked.value.kind === "page";
  if (!askedForPage || !(error instanceof ToolInputError) || !POST_MISS.test(error.message)) return error;
  return new ToolInputError({ message: error.message.replace(POST_MISS, "CONTENT_POST_NOT_FOUND: page ") });
}

export function withPageNotFoundNoun(registration: ToolRegistration): ToolRegistration {
  const { handler } = registration;
  return { ...registration, handler: (ctx, options) => handler(ctx, options).catch((error: unknown) => { throw inPageWords({ error, input: ctx.input }); }) };
}
