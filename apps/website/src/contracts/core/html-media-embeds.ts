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

function attribute({ node, name }: { node: DefaultTreeAdapterTypes.Element; name: string }): string {
  return node.attrs.find(attr => attr.name === name)?.value ?? "";
}

function sourceKey(node: ReturnType<typeof htmlMediaEmbeds>[number]): string {
  const src = attribute({ node, name: "src" });
  const sources = node.tagName === "iframe"
    ? [attribute({ node, name: "srcdoc" })]
    : node.childNodes.flatMap(child => "tagName" in child && child.tagName === "source" ? [attribute({ node: child, name: "src" })] : []);
  return JSON.stringify([node.tagName, src, sources]);
}

/** Compare occurrences so preserving one of two identical players does not hide a removal. */
export function countMissingMediaSources({ before, after }: { before: readonly string[]; after: readonly string[] }, _optional = {}): number {
  const available = new Map<string, number>();
  for (const key of after) available.set(key, (available.get(key) ?? 0) + 1);
  let removed = 0;
  for (const key of before) {
    const count = available.get(key) ?? 0;
    if (count === 0) removed++;
    else available.set(key, count - 1);
  }
  return removed;
}

export function countRemovedMediaEmbeds({ before, after }: { before: string; after: string }, _optional = {}): number {
  return countMissingMediaSources({
    before: htmlMediaEmbeds({ html: before }).map(sourceKey),
    after: htmlMediaEmbeds({ html: after }).map(sourceKey),
  });
}
