import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

export type HtmlMediaEmbedTag = "video" | "iframe";

function isMediaEmbed(node: DefaultTreeAdapterTypes.Element): node is DefaultTreeAdapterTypes.Element & { tagName: HtmlMediaEmbedTag } {
  return node.tagName === "video" || node.tagName === "iframe";
}

/** Parse live elements so commented, escaped and inert markup is never counted as a player. */
export function htmlMediaEmbeds({ html }: { html: string }, _optional = {}) {
  if (!/<(?:video|iframe)\b/i.test(html)) return [];
  const pending = parseFragment(html, { scriptingEnabled: true }).childNodes.slice();
  const embeds: Array<DefaultTreeAdapterTypes.Element & { tagName: HtmlMediaEmbedTag }> = [];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || !("tagName" in node)) continue;
    if (isMediaEmbed(node)) embeds.push(node);
    for (const child of node.childNodes) pending.push(child);
  }
  return embeds;
}
