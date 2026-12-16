import { dirname, join } from "node:path";
import { createLocalFsObjectStore } from "@jini-ai/platform/object-store";
import type { ObjectStore } from "@jini-ai/core/object-store";

/** Large tool-result screenshots live here instead of in every run's event log (and the chat row
 * that persists it). A sibling of the attachments folder, so the attachment store never lists them. */
export function createToolResultMediaStore({ chatAttachmentsDir }: { chatAttachmentsDir: string }, _optional = {}): ObjectStore {
  return createLocalFsObjectStore({ rootDir: join(dirname(chatAttachmentsDir), "tool-result-media") });
}
