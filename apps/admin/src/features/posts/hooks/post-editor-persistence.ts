import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import type { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import type { PostEditorPort } from "./post-editor-dependencies.hooks";

export type FirstSaveRequest = { patch: Parameters<PostEditorPort["updatePost"]>[0]["patch"]; response: Promise<{ post: AdminPost }> };

/** Share creation until a real id is available; only the latest queued intent may update it.
 * Identical double-clicks reuse the create result. Failed creates release the request for retry.
 * @complexity O(snapshot bytes) comparison, at most one create and one subsequent update. */
export async function persistWorkingPost({ patch, generation, entryId, title, port, firstSaveRequest, settlement }: {
  entryId: string;
  title: string;
  port: Pick<PostEditorPort, "createPost" | "updatePost">;
  firstSaveRequest: { current: FirstSaveRequest | null };
  settlement: ReturnType<typeof useSettlementGeneration>;
  patch: Parameters<PostEditorPort["updatePost"]>[0]["patch"]; generation: ReturnType<typeof settlement.next>;
}, _options = {}): Promise<{ post: AdminPost }> {
  if (entryId) return port.updatePost({ target: { id: entryId }, patch });
  const first = firstSaveRequest.current;
  if (first) {
    const created = await first.response;
    if (!settlement.isCurrent({ generation }) || JSON.stringify(first.patch) === JSON.stringify(patch)) return created;
    return port.updatePost({ target: { id: created.post.id }, patch: { ...patch, expectedVersion: created.post.version } });
  }
  // Create derives an automatic slug itself. Do not send a version basis for a row
  // that does not exist, and do not create a blank row followed by a fallible PUT.
  const { expectedVersion: _basis, slugFromTitle: _automatic, ...fields } = patch;
  const request = { patch, response: port.createPost({ ...fields, title }) };
  firstSaveRequest.current = request;
  try { return await request.response; }
  catch (error) {
    if (firstSaveRequest.current === request) firstSaveRequest.current = null;
    throw error;
  }
}
