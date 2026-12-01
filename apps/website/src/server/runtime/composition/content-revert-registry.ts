import { createPostRevertRegistry, type PostReverterDeps } from "@jini-ai/cms/posts/reverters";
import { registerMenuReverters, type MenuReverterDeps } from "@jini-ai/cms/navigation/site/reverters";
import { bindForgetRemovedEntity } from "@jini-ai/cms/trash";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";

/** The site's post/menu history shares one registry; each root retains its own transaction port. */
export function createContentRevertRegistry(
  { postRepo, clock, outbox, menuRepo, idGen, trashRepo }: Omit<PostReverterDeps, "forgetRemoved"> & MenuReverterDeps & {
    trashRepo: Parameters<typeof bindForgetRemovedEntity>[0]["repo"];
  },
  _optional: Record<string, never> = {},
) {
  return registerMenuReverters({
    registry: createPostRevertRegistry({ postRepo, clock, outbox,
      // Undoing a post deletion must also remove its Trash index entry.
      forgetRemoved: bindForgetRemovedEntity({ repo: trashRepo, entityType: POST_ENTITY_TYPE }),
    }),
    deps: { menuRepo, clock, idGen, outbox },
  });
}
