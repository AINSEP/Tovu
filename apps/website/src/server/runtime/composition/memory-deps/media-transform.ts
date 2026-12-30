import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import { ensureCoreMediaTransform } from "@jini-ai/cms/media/site/bootstrap";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";

import type { RouteDeps } from "../../../routes/types.js";

const consoleLogger = createJsonConsoleLogger({ event: "media.transform.boot" });

type MediaTransformDeps = Pick<RouteDeps, "clock" | "idGen" | "transformDefinitionRepo" | "workspaceId" | "imageTransformer">;

/**
 * Registers the core public image transform for a `TOVU_DB=memory` server. Without a row no image
 * gets a public URL and `/m/` answers 404. The server entry point calls this, not `createRouteDeps`,
 * so tests that build the composition directly still start with an empty registry.
 */
export async function seedMemoryMediaTransform(required: { deps: MediaTransformDeps }, _optional = {}): Promise<void> {
  const { clock, idGen, transformDefinitionRepo, workspaceId } = required.deps;
  // A live in-memory site still serves visitor images. The hermetic transformer embeds the
  // input bytes in its test output, so it belongs only in fixtures.
  required.deps.imageTransformer = new SharpImageTransformer();
  try {
    await ensureCoreMediaTransform({ deps: { clock, idGen, transformRepo: transformDefinitionRepo }, input: { workspaceId } });
  } catch (error) {
    consoleLogger.error({ message: `ensureCoreMediaTransform failed at boot: ${(error as Error).message}` });
  }
}
