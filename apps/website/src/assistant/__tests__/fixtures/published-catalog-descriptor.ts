import { resolveHostReadRefs, type ToolRegistration, batchDescriptorFor } from "@jini-ai/core";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { resolveBatchableTools } from "../../batch-tool-inputs.js";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "../../../features/media/large-upload-routing-copy.js";
import { createRetiredReadToolIdRewriter, RETIRED_READ_TOOL_TO_CARD } from "../../content-read-tool.js";

// Every fixture user builds the full assembly, where each read card is collapsed, so the production
// rewrite points every retired read id in Jini's prose (0.7.4x names them literally) at its card.
const pointRetiredReadsAtCards = createRetiredReadToolIdRewriter({ retiredIds: new Set(RETIRED_READ_TOOL_TO_CARD.keys()) });

/** What the assembly publishes for a catalog entry: the entry itself, plus `items` when the tool is
 *  batchable by default. Media upload also gets the host routing notice before batching.
 * The descriptor is derived with the real `resolveBatchableTools`/`batchDescriptorFor`.
 *  The entry's `{{read:<entity>}}` references are resolved with the host's `contentReadVocabulary`, as every
 *  Tovu registration passes it (Jini catalogs name no host tool, guard R5), and retired read ids are
 *  pointed at their cards exactly as the collapse does. */
export function publishedCatalogDescriptor(
  { registration, entry }: { registration: ToolRegistration; entry: { readonly description?: string; readonly inputSchema?: unknown } },
  _optional: Record<string, never> = {},
): ToolRegistration["descriptor"] {
  const resolved = resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
  const catalog = { ...registration.descriptor, description: resolved.description ?? "", inputSchema: resolved.inputSchema as ToolRegistration["descriptor"]["inputSchema"] };
  const rewritten = pointRetiredReadsAtCards({ ...registration, descriptor: catalog });
  const routed = withLargeUploadRouting({ registration: rewritten, routingText: LARGE_UPLOAD_ROUTING });
  const [tool] = resolveBatchableTools({ registrations: [routed] });
  return tool ? batchDescriptorFor({ descriptor: routed.descriptor, tool }) : routed.descriptor;
}
