import { buildPostUpdatePatch, type PostSaveWorkingCopy } from "@jini-ai/cms/react/posts/hooks/post-editor-save.rules";

/** An identical second click can share the create response. Otherwise compare with
 * the snapshot sent to create. Comparing with the blank editor loses explicit
 * clears, while comparing with server defaults could erase an assigned byline. */
export function queuedPostUpdate({ first, working, version }: {
  first: PostSaveWorkingCopy;
  working: PostSaveWorkingCopy;
  version: number;
}) {
  if (JSON.stringify(first) === JSON.stringify(working)) return null;
  return buildPostUpdatePatch({ working, original: first, expectedVersion: version });
}
