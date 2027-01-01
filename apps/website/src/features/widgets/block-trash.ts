import { loadWhereUsedSources, WidgetReferencedError, type EntryRefsRepoPort } from "@jini-ai/cms/widgets";
import type { TrashPort } from "@jini-ai/cms/trash";
import { BLOCK_PREFIX } from "./reusable-blocks.js";

type Sources = Parameters<typeof loadWhereUsedSources>[0]["deps"];
export type BlockSources = Sources & { entryRefsRepo: EntryRefsRepoPort };

// Both the generic Trash and widget-specific commands reach this same boundary.
export function protectUsedBlocks<T extends TrashPort>(trash: T, sources: () => BlockSources): T {
  const move: TrashPort["trash"] = async (request, options) => {
    if (request.entityType === "widget") await assertUnused(sources(), request.workspaceId, request.entityId);
    return trash.trash(request, options);
  };
  return { ...trash, trash: move };
}

async function assertUnused(deps: BlockSources, workspaceId: string, id: string) {
  const entry = await deps.entryRepo.findById({ workspaceId, id });
  if (!entry?.slug.startsWith(BLOCK_PREFIX)) return;
  const refs = await deps.entryRefsRepo.findByTarget({ workspaceId, targetKind: "entry", targetId: id });
  if (!refs.length) return;
  const sources = await loadWhereUsedSources({ deps, workspaceId, refs });
  const names = new Set(refs.map(ref => sources.get(ref.sourceEntryId)?.title ?? ref.sourceEntryId));
  throw new WidgetReferencedError({
    message: "Separate or remove this block before moving it to Trash. Used by " + [...names].join(", "),
    referencingLocations: refs.map(ref => ({ kind: ref.sourceKind === "widget-area-placement" ? "region" : "embed", entryId: ref.sourceEntryId })),
  });
}
