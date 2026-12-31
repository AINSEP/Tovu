import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { extractPostBodyPlainText } from "@jini-ai/cms/posts/search";

function blockList(value: unknown): unknown[] {
  if (value && typeof value === "object" && "content" in value && Array.isArray(value.content)) return value.content;
  throw new ToolInputError({ message: "Expected a rich-text document with blocks." });
}

function documentOf(result: unknown) {
  const post = (result as { post: { id: string; version: number; kind: string; bodyJson: Record<string, unknown> } }).post;
  if (post.kind !== "post") throw new ToolInputError({ message: "Use page region tools for pages." });
  return { post, blocks: blockList(post.bodyJson) };
}

// A replacement occupies exactly one slot. Identical paragraphs remain independently addressable.
function indexOfRegion(handle: unknown, blocks: unknown[]) {
  const index = blocks.findIndex((_, i) => handle === `block-${i + 1}`);
  if (index < 0) throw new ToolInputError({ message: "Unknown region. List regions again." });
  return index;
}

export function readRegions(result: unknown, handle: unknown) {
  const { post: { id, version }, blocks } = documentOf(result);
  if (handle !== "list") {
    const block = blocks[indexOfRegion(handle, blocks)];
    return { id, version, region: handle, bodyJson: { type: "doc", content: [block] } };
  }
  return { id, version, regions: blocks.map((block, i) => ({
    handle: `block-${i + 1}`,
    type: (block as { type?: string } | null)?.type,
    preview: extractPostBodyPlainText({ post: { bodyJson: { type: "doc", content: [block] } } }).slice(0, 80),
  })) };
}

function replaceRegion(result: unknown, input: Record<string, unknown>) {
  const { post, blocks } = documentOf(result);
  if (input.expectedVersion !== post.version) {
    throw new ToolInputError({ message: `Version conflict, current version ${post.version}. Read the region again.` });
  }
  const replacement = blockList(input.bodyJson);
  if (replacement.length !== 1) throw new ToolInputError({ message: "Supply exactly one replacement block in bodyJson." });
  const content = blocks.slice();
  content[indexOfRegion(input.region, blocks)] = replacement[0];
  return { ...post.bodyJson, content };
}

export function enableRegionWrites(tools: ToolRegistration[]) {
  const read = tools.find(tool => tool.descriptor.id === "content_post_get");
  if (!read) return tools;
  return tools.map((tool): ToolRegistration => {
    const { descriptor, handler } = tool;
    if (descriptor.id !== "content_post_update") return tool;
    const schema = descriptor.inputSchema as { properties: Record<string, unknown> };
    return {
      ...tool,
      descriptor: {
        ...descriptor,
        usageNotes: "Send expectedVersion. With region, bodyJson contains just one replacement block in a doc. Without region it replaces the whole document.",
        inputSchema: { ...schema, properties: { ...schema.properties, region: {
          type: "string", pattern: "^block-[1-9][0-9]*$", description: "Post block handle from content_read.content_post with region=list. Send a one-block bodyJson.",
        } } },
      },
      async handler(ctx, options) {
        const input = ctx.input as Record<string, unknown>;
        if (input?.region === undefined) return handler(ctx, options);
        const result = await read.handler({ ...ctx, input: { id: input.id, includeBody: true } }, options);
        const bodyJson = replaceRegion(result, input);
        const { region: _region, ...patch } = input;
        // The standard write still checks expectedVersion atomically after our authorized read.
        return handler({ ...ctx, input: { ...patch, bodyJson } }, options);
      },
    };
  });
}
