import type { OutboxPort } from "@jini-ai/core/contracts/events";
import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { emitPublicTransitionEvent } from "@jini-ai/cms/posts/post-write-effects";
import type { TrashAdapter } from "@jini-ai/cms/trash";

interface AnnouncePostRestoresRequired {
  /** The adapter that flips the post's Trash marker. */
  adapter: TrashAdapter;
  /** Read per call: the composition roots build the repository after the adapters. */
  postRepo: () => { findById(required: { workspaceId: string; id: string }): Promise<PostRecord | null> };
  outbox: OutboxPort;
}

/**
 * Makes a restore announce what it did to the public site, as `deletePost` does for the trash.
 *
 * The post adapter only flips the marker, so without this a restored published post stayed out of
 * the cached sitemap and the site-search index, both of which drop it on `entry.unpublished`.
 * A post that is not public after the restore (a draft, or one still scheduled) announces nothing;
 * the go-live sweep announces a scheduled one when its time comes.
 *
 * The event joins the restore's transaction, so a failed enqueue puts the post back in the Trash.
 *
 * @complexity O(1): two reads by id and at most one enqueue.
 */
export function announcePostRestores(required: AnnouncePostRestoresRequired, _optional = {}): TrashAdapter {
  const { adapter, postRepo, outbox } = required;
  return {
    ...adapter,
    async unhide(input, optional) {
      const target = { workspaceId: input.workspaceId, id: input.entityId };
      const before = await postRepo().findById(target);
      const result = await adapter.unhide(input, optional);
      if (!result.ok || !before || !isTrashed(before)) return result;
      const restored = await postRepo().findById(target);
      // `previous: null`: a trashed post was not public, whatever its stored status still says.
      if (restored) await emitPublicTransitionEvent({ outbox, previous: null, next: restored, nowIso: input.at, actorId: optional?.actor?.principalId });
      return result;
    },
  };
}
