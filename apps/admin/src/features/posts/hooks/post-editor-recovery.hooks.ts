import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import type { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import type { PostEditorPort } from "./post-editor-dependencies.hooks";
import { useTrashedRecord } from "@/lib/trashed-record.hooks";

export function usePostRecovery({ savedPost, isDirty, navigate, port }: {
  savedPost: AdminPost | null;
  isDirty: boolean;
  navigate: (path: string) => void;
  port: Pick<PostEditorPort, "getPost">;
}) {
  // A post trashed elsewhere (the assistant, another tab) shows up as a 404 on the same re-read.
  const trashed = useTrashedRecord({
    recordId: savedPost?.id ?? null,
    isDirty: () => isDirty,
    leave: () => navigate(savedPost?.kind === "page" ? "/pages" : "/posts"),
  });
  return {
    trashedWithEdits: trashed.trashedWithEdits,
    fetchLatest: ({ id }: { id: string }, _options = {}) => trashed.watch({ id, read: port.getPost({ id }).then((loaded) => loaded.post) }),
  };
}

/**
 * An explicit overwrite refreshes only the basis version. Applying the returned
 * content would discard the working copy, and the caller preserves the attempted status.
 */
export async function overwritePostVersion({ recovery, read, save, unavailable }: {
  recovery: ReturnType<typeof useSettlementGeneration>;
  read: () => Promise<{ post: AdminPost }>;
  save: (expectedVersion: number) => Promise<void>;
  unavailable: () => void;
}): Promise<void> {
  const generation = recovery.next();
  const fresh = await read().then(({ post }) => post, () => null);
  // Navigation or a newer Save owns the editor once this recovery is obsolete.
  if (!recovery.isCurrent({ generation })) return;
  if (!fresh) {
    unavailable();
    return;
  }
  await save(fresh.version);
}
