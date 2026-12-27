import { useAgentScreenEntry } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
import { useMediaItemLink } from "@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks";

type MediaItemLinkInput = Parameters<typeof useMediaItemLink>[0];

/**
 * The Media screen's `?id=` link, plus the open asset published as the screen's entry, so the
 * assistant's page context names the asset the operator has open. Only an asset the loaded library
 * holds is published: an id the list does not contain (deleted, purged or mistyped) reports none.
 * @complexity O(n) over the loaded media, once per render, like the link hook's own not-found check.
 */
export function useMediaItemLinkWithAgentEntry(input: MediaItemLinkInput): ReturnType<typeof useMediaItemLink> {
  const link = useMediaItemLink(input);
  const open = input.editingId === null ? undefined : input.media?.find(item => item.id === input.editingId);
  useAgentScreenEntry({ entry: open === undefined ? null : { kind: "media", id: open.id, title: open.title } });
  return link;
}
