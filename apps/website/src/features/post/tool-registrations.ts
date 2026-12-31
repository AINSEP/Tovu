import { enableRegionWrites, readRegions } from "./post-regions.js";
import { isRecord, ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { extractPostBodyPlainText } from "@jini-ai/cms/posts/search";
import { bindPostTools } from "@jini-ai/cms/posts/tool-registrations";
import type { PostToolRuntimeDeps } from "@jini-ai/cms/posts/post-tool-deps";
import type { PostTemplateDeps } from "./template-options.js";
import { withPageNotFoundNoun } from "./page-not-found-noun.js";
import { POST_TOOL_HOST } from "./post-tool-policy.js";

export type PostToolDeps = PostToolRuntimeDeps & PostTemplateDeps;

const postTools = bindPostTools<PostToolDeps>({ host: POST_TOOL_HOST });

export const buildPostRegistrations: typeof postTools.buildPostRegistrations = (routeDeps, surfaces) =>
  enableRegionWrites(postTools.buildPostRegistrations(routeDeps, surfaces).map(withPageNotFoundNoun).map(withBoundedPostRead).map(withUpdateVersion));

export const contributePostTools: typeof postTools.contributePostTools = () => ({
  ...postTools.contributePostTools(),
  build: buildPostRegistrations,
});


/** Direct tool callers must supply the same version as schema-validated assistant calls. */
function withUpdateVersion(registration: ToolRegistration, _optional = {}): ToolRegistration {
  if (registration.descriptor.id !== "content_post_update") return registration;
  return {
    ...registration,
    async handler(ctx, options) {
      const input = { value: ctx.input };
      if (isRecord(input) && input.value.expectedVersion === undefined) {
        throw new ToolInputError({ message: "expectedVersion is required. Read the saved version with content_read.content_post before editing." });
      }
      return registration.handler(ctx, options);
    },
  };
}

const POST_READ_BODY_BYTES = 20_000;
const POST_READ_EXCERPT_CHARS = 2_000;

/** Keep oversized documents out of routine reads and preserve an explicit full read for editing.
 * @complexity O(n) in the serialized body size, with no extra repository reads.
 */
function withBoundedPostRead(registration: ToolRegistration, _optional = {}): ToolRegistration {
  if (registration.descriptor.id !== "content_post_get") return registration;
  const { descriptor, handler } = registration;
  const schema = { value: descriptor.inputSchema };
  if (!isRecord(schema)) return registration;
  const properties = { value: schema.value.properties };
  if (!isRecord(properties)) return registration;
  return {
    ...registration,
    descriptor: {
      ...descriptor,
      inputSchema: {
        ...schema.value,
        properties: {
          ...properties.value,
          region: { type: "string", description: "With a post id, use list to list block handles or pass one handle to read its block." },
          includeBody: {
            type: "boolean",
            description: "With an id, set true to return the full document even when large. Without an id, set true to include document bodies in the list.",
          },
        },
      },
    },
    async handler(ctx, options) {
      const result = hintAtSavedPageHtml({ result: await handler(ctx, options) });
      const input = { value: ctx.input };
      if (isRecord(input) && input.value.region !== undefined) return readRegions(result, input.value.region);
      if (isRecord(input) && input.value.includeBody === true) return result;
      return boundPostRead({ result });
    },
  };
}

/** The shared post view exposes the rich-text document, which is empty for saved HTML pages. */
function hintAtSavedPageHtml({ result }: { result: unknown }, _optional = {}): unknown {
  const output = { value: result };
  if (!isRecord(output)) return result;
  const post = { value: output.value.post };
  // Articles use the rich-text reader. Pages may keep their editable body in a different format.
  if (!isRecord(post) || post.value.kind !== "page" || typeof post.value.id !== "string") return result;
  const doc = { value: post.value.bodyJson };
  // A non-empty rich-text document already supplies the saved content.
  if (!isRecord(doc) || !Array.isArray(doc.value.content) || doc.value.content.length !== 0) return result;
  return {
    ...output.value,
    bodyReadHint: `For saved HTML, call pages_read_html with id ${JSON.stringify(post.value.id)}. An empty rich-text body does not tell you whether the page has saved HTML.`,
  };
}

function boundPostRead({ result }: { result: unknown }, _optional = {}): unknown {
  const output = { value: result };
  if (!isRecord(output)) return result;
  const post = { value: output.value.post };
  if (!isRecord(post) || post.value.bodyJson === undefined) return result;
  const { bodyJson, ...metadata } = post.value;
  const bodyBytes = Buffer.byteLength(JSON.stringify(bodyJson));
  if (bodyBytes <= POST_READ_BODY_BYTES) return result;
  const excerpt = extractPostBodyPlainText({ post: { bodyJson } }).slice(0, POST_READ_EXCERPT_CHARS);
  return {
    ...output.value,
    post: { ...metadata, excerpt, bodyBytes, bodyOmitted: true },
    bodyReadHint: "Use region=list to edit one block, or request includeBody: true with this id before making a full-document edit.",
  };
}
