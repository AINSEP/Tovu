import { resolveHostReadRefs, type ToolRegistration, batchDescriptorFor } from "@jini-ai/core";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { resolveBatchableTools } from "../../batch-tool-inputs.js";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "../../../features/media/large-upload-routing-copy.js";
import { withMediaDescriptionGuidance } from "../../media-description-guidance.js";
import { createRetiredReadToolIdRewriter, RETIRED_READ_TOOL_TO_CARD } from "../../content-read-tool.js";

// In the full assembly each read card is collapsed, so the production rewrite points every retired
// read id in Jini's prose (0.7.4x names them literally) at its card.
export const pointRetiredReadsAtCards = createRetiredReadToolIdRewriter({ retiredIds: new Set(RETIRED_READ_TOOL_TO_CARD.keys()) });

/** What the assembly publishes for a catalog entry: the entry itself, plus `items` when the tool is
 *  batchable by default. Before batching, media upload gets the host routing notice and then the
 *  image tools get the description guidance, the order the assembly applies them.
 * The descriptor is derived with the real `resolveBatchableTools`/`batchDescriptorFor`.
 *  The entry's `{{read:<entity>}}` references are resolved with the host's `contentReadVocabulary`, as every
 *  Tovu registration passes it (Jini catalogs name no host tool, guard R5), and retired read ids are
 *  pointed at their cards exactly as the collapse does. Pass `readsCollapsed: false` for a set built
 *  with `includeContentReadCollapse: false`: nothing is retired there, so the ids stay as written. */
export function publishedCatalogDescriptor(
  { registration, entry }: { registration: ToolRegistration; entry: { readonly description?: string; readonly inputSchema?: unknown } },
  { readsCollapsed = true }: { readonly readsCollapsed?: boolean } = {},
): ToolRegistration["descriptor"] {
  const resolved = resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
  const catalog = { ...registration.descriptor, description: resolved.description ?? "", inputSchema: resolved.inputSchema as ToolRegistration["descriptor"]["inputSchema"] };
  const source = { ...registration, descriptor: catalog };
  const rewritten = readsCollapsed ? pointRetiredReadsAtCards(source) : source;
  const routed = withLargeUploadRouting({ registration: rewritten, routingText: LARGE_UPLOAD_ROUTING });
  const documented = withMediaDescriptionGuidance({ registration: routed });
  const [tool] = resolveBatchableTools({ registrations: [documented] });
  return tool ? batchDescriptorFor({ descriptor: documented.descriptor, tool }) : documented.descriptor;
}
