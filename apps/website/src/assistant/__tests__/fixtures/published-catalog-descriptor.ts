import { resolveHostReadRefs, type ToolRegistration, batchDescriptorFor } from "@jini-ai/core";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { resolveBatchableTools } from "../../batch-tool-inputs.js";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "../../../features/media/large-upload-routing-copy.js";

/** What the assembly publishes for a catalog entry: the entry itself, plus `items` when the tool is
 *  batchable by default. Media upload also gets the host routing notice before batching.
 * The descriptor is derived with the real `resolveBatchableTools`/`batchDescriptorFor`.
 *  The entry's `{{read:<entity>}}` references are resolved with the host's `contentReadVocabulary`, as every
 *  Tovu registration passes it (Jini catalogs name no host tool, guard R5). */
export function publishedCatalogDescriptor(
  { registration, entry }: { registration: ToolRegistration; entry: { readonly description?: string; readonly inputSchema?: unknown } },
  _optional: Record<string, never> = {},
): ToolRegistration["descriptor"] {
  const resolved = resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
  const catalog = { ...registration.descriptor, description: resolved.description ?? "", inputSchema: resolved.inputSchema as ToolRegistration["descriptor"]["inputSchema"] };
  const routed = withLargeUploadRouting({ registration: { ...registration, descriptor: catalog }, routingText: LARGE_UPLOAD_ROUTING });
  const [tool] = resolveBatchableTools({ registrations: [routed] });
  return tool ? batchDescriptorFor({ descriptor: routed.descriptor, tool }) : routed.descriptor;
}
