import { useAgentScreenEntry } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
import { useMediaItemLink } from "@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks";

/**
 * The media screen's item link, plus telling the assistant which item's detail dialog is open so
 * `get_page_context` can name it. Only an item found in the loaded library is reported: a `?id=`
 * that matches nothing opens no dialog, so there is no selected item to vouch for.
 */
export function useMediaItemLinkWithScreenEntry(
  input: Parameters<typeof useMediaItemLink>[0],
  { useItemLink = useMediaItemLink, useScreenEntry = useAgentScreenEntry } = {},
): ReturnType<typeof useMediaItemLink> {
  const open = input.media?.find((item) => item.id === input.editingId);
  useScreenEntry({
    entry: open ? { kind: "media-asset", id: open.id, title: open.title || open.slug || open.id } : null,
  });
  return useItemLink(input);
}
