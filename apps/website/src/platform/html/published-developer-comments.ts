import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap } from "parse5";

type CommentRange = { startOffset: number; endOffset: number };

function keepComment({ data }: { data: string }): boolean {
  const text = data.trim();
  return text === "" || text.startsWith("!") ||
    /^(?:\[if\b|(?:<!\[|\[)endif\]|\/?jini-)/i.test(text) ||
    /\b(?:licen[cs]e|copyright|spdx)\b|©/i.test(text) ||
    // Compiled themes can carry React or Svelte hydration boundaries.
    /^(?:\$[?!~]?|\/\$|\[!?|\[-?\d+|\])$/.test(text);
}

function developerCommentRanges({ html }: { html: string }): CommentRange[] {
  const document = parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const nodes: DefaultTreeAdapterMap["childNode"][] = [...document.childNodes];
  const ranges: CommentRange[] = [];
  for (const node of nodes) {
    if (defaultTreeAdapter.isCommentNode(node)) {
      const location = removableComment({ html, node });
      if (location) ranges.push(location);
    } else if ("childNodes" in node) {
      for (const child of childrenOf(node)) nodes.push(child);
    }
  }
  return ranges;
}

/** A developer comment's source range, when it was written as `<!--` and is not one to keep. */
function removableComment({ html, node }: { html: string; node: DefaultTreeAdapterMap["commentNode"] }): CommentRange | undefined {
  const location = node.sourceCodeLocation;
  return location && html.startsWith("<!--", location.startOffset) && !keepComment(node) ? location : undefined;
}

/** A template's content fragment, or an element's own children. */
function childrenOf(node: DefaultTreeAdapterMap["parentNode"]): DefaultTreeAdapterMap["childNode"][] {
  return "content" in node ? node.content.childNodes : node.childNodes;
}

/** Theme copies retain their authoring notes on disk. Remove them from the rendered response using
 * source ranges so template content is covered and script text, attributes and formatting stay intact.
 * @complexity O(n + r log r) for n HTML characters and r removed comments. */
export function stripDeveloperComments({ html }: { html: string }, _optional = {}): string {
  if (!html.includes("<!--")) return html;
  const ranges = developerCommentRanges({ html });
  if (ranges.length === 0) return html;

  const parts: string[] = [];
  let start = 0;
  for (const range of ranges.sort((a, b) => a.startOffset - b.startOffset)) {
    parts.push(html.slice(start, range.startOffset));
    start = range.endOffset;
  }
  parts.push(html.slice(start));
  return parts.join("");
}
