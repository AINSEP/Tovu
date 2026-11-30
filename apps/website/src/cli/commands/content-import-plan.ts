import type { PeerHttpClient } from "@jini-ai/cms/publish/content/peer-transport";
import { pushBundleToPeer } from "#src/features/publish-content/peer-transport-binding";
import { ValidationError } from "#src/platform/site-dir/index";
import { contentExportCredential, contentExportServer, contentTransferHttpClient } from "./content-export-input.js";
import { loadContentExportFolder } from "./content-import-folder.js";

/**
 * Tovu's offline-export adapter to the existing upload/stage/plan driver. The source can be stopped;
 * the destination owns authorization, baselines, conflicts and the later human confirmation.
 * @complexity O(entities + blob bytes); at most one bounded blob buffer is retained at a time.
 */
export async function runContentImportPlanCommand(
  required: { server: string; workspaceId: string; from: string },
  optional: { readRequest?: () => Promise<string>; httpClient?: PeerHttpClient } = {},
): Promise<Awaited<ReturnType<typeof pushBundleToPeer>>> {
  const server = contentExportServer({ server: required.server }, { operation: "import-plan" });
  if (!required.workspaceId.trim()) throw new ValidationError({ message: "content import-plan: --workspace is required." });
  if (!required.from.trim()) throw new ValidationError({ message: "content import-plan: --from is required." });
  const { bundle, sources } = await loadContentExportFolder({ from: required.from });
  const apiKey = await contentExportCredential({ readRequest: optional.readRequest }, { operation: "import-plan" });
  return pushBundleToPeer({ deps: {
    ...sources, httpClient: optional.httpClient ?? contentTransferHttpClient({ server }),
    credential: { id: "content-import", label: "Content import", baseUrl: server.origin,
      remoteWorkspaceId: required.workspaceId, apiKey },
  }, required: { bundle } });
}
