import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
// The core catalog contract avoids a dependency on another feature’s declarations.
import { buildDomainRegistrations, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";

import { renderSolidColorPng, type RgbColor } from "@jini-ai/platform/image/png-encode";

/**
 * @file A development-only agent tool that returns a real image as a typed content block, so the
 * typed-media path (daemon `tool_result.media` -> chat-core `AgentEvent` -> `ToolCard`'s inline
 * `<img>`) can be exercised through the real chat pane rather than only in unit tests — the same
 * shape of justification `demo-choices-tool.ts` and `demo-a2ui-tool.ts` already give for their own
 * transports: tool results must carry typed media rather than flattened text.
 *
 * ## Why a hand-rolled PNG rather than a real image-generation call
 *
 * The owner's real motivating case is an external MCP server (Higgsfield) generating an image from
 * a prompt. Wiring that here would pull in network I/O, an API key, and a whole credential story —
 * none of which this slice is about proving. What has to be proven is the TRANSPORT: that a block
 * shaped `{type:'image', mimeType, data}` in a tool's return value actually reaches the chat pane as
 * a real `<img>`. `@jini-ai/platform/image/png-encode`'s hand-rolled encoder produces a genuinely decodable PNG with
 * zero new dependencies and zero network calls, which is what makes this the cheapest HONEST proof
 * available — not a stub that merely LOOKS like an image block.
 *
 * ## Always enabled
 *
 * Registration policy: see demo-choices-tool.ts.
 *
 * ## It writes nothing, and needs no `emitSurface`
 *
 * Unlike `demo-choices-tool.ts` (which parks on a human answer via MCP-UI), this tool is a single
 * synchronous computation with no side effect and nothing to wait on — the entire point of THIS
 * demo is that the media reaches the model's tool result and the chat pane in the SAME call that
 * returns it, no held-open exchange required.
 */

/** The tool id, shared by the catalog and the handler. */
export const DEMO_IMAGE_TOOL_ID = "assistant_demo_image";

/** The fixed swatch color every call renders — deliberately not model-controlled (see the
 *  `inputSchema` below: this tool takes no parameters), so its output is deterministic and its own
 *  test can assert exact pixel bytes without threading a color through the tool-call layer too. */
const SWATCH_COLOR: RgbColor = { r: 79, g: 70, b: 229 };

export const demoImageAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: DEMO_IMAGE_TOOL_ID,
    description:
      "Return a deterministic 64x64 solid-color PNG swatch as a typed image block to test inline image rendering in chat.\n" +
      "Use when: verifying or demonstrating that tool results with typed image blocks render as inline images in the chat pane.\n" +
      "Don't use when: generating a real image from a prompt (use media_generate_asset instead), uploading or importing media (use media_upload_asset or media_import_from_url instead), or capturing a screenshot (use admin.capture_screenshot or web_screenshot_page instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { content } containing a text confirmation block and a typed image block ({ type: 'image', mimeType: 'image/png', data }) with base64-encoded PNG bytes.\n" +
      "Side effects: None; pure in-memory PNG generation. Writes no files or media records.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use or input fails additionalProperties: false schema validation.\n" +
      'Keywords: demo image, test PNG, sample image block. Example requests: "Show the test image swatch in chat"; "Verify inline image rendering with the demo image tool".',
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
];

/** This wiring layer's own risk classification — see the kit for why it is independent of the catalog. */
export const demoImageDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> renderSolidColorPng, a pure in-memory computation. No repo, no command gateway, no outbox, no bus.
  [DEMO_IMAGE_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = new Map(demoImageAgentToolCatalog.map((entry) => [entry.name, entry]));

/**
 * Builds this tool's registration unconditionally; see the module header.
 *
 * @param optional._routeDeps - Unused; this tool touches no domain dependency. Present because every domain
 * builder shares one signature (`tool-registrations.ts`'s `DomainSlice.build`).
 * @returns A single registration.
 */
export function buildDemoImageRegistrations(_required: Record<string, never>, { _routeDeps }: { _routeDeps?: unknown } = {}): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    [DEMO_IMAGE_TOOL_ID]: async () => {
      const png = renderSolidColorPng({ color: SWATCH_COLOR });
      return {
        content: [
          { type: "text", text: "Generated a 64x64 PNG color swatch as a typed image block." },
          { type: "image", mimeType: "image/png", data: png.toString("base64") },
        ],
      };
    },
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "demo-image",
    catalogModule: "assistant/demo-image-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: demoImageDerivedRisk,
  });
}
