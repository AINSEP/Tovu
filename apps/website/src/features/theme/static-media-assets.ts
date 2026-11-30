import { parse, type DefaultTreeAdapterMap } from "parse5";

type Element = DefaultTreeAdapterMap["element"];
interface AssetContext { themeId: string; standalone: boolean }
interface AssetEdit { start: number; end: number; text: string }
const ASSET_ATTRIBUTES = new Set(["src", "href", "poster", "srcset"]);

/** Tovu's page-relative media roots retain their on-disk spelling in either theme layout. */
function rebaseMediaUrl(
  { value, context }: { value: string; context: AssetContext },
  _optional = {}
): string {
  const leading = value.match(/^[\t\n\f\r ]*/)?.[0] ?? "";
  const url = value.slice(leading.length);
  const prefix = `/theme-assets/${context.themeId}/`;
  if (context.standalone && url.startsWith(prefix)) return leading + url.slice(prefix.length);
  if (!/^\.\.\/(?:assets|images|fonts)\//.test(url)) return value;
  return leading + (context.standalone ? "" : prefix) + url.slice(3);
}

/**
 * A srcset URL ends at ASCII whitespace, not an internal comma (data URLs use those).
 * Trailing commas finish a descriptor-free candidate; otherwise skip its descriptors to the
 * next separator. Only URL spans change, preserving descriptors, entities and authored spacing.
 */
function rebaseMediaCandidates(
  { value, context }: { value: string; context: AssetContext },
  _optional = {}
): string {
  const tokens = /[^\t\n\f\r ]+/g;
  let result = "";
  let copiedThrough = 0;
  for (let token = tokens.exec(value); token; token = tokens.exec(value)) {
    const url = token[0].replace(/,+$/, "");
    result += value.slice(copiedThrough, token.index) + rebaseMediaUrl({ value: url, context });
    copiedThrough = token.index + url.length;
    if (!token[0].endsWith(",")) {
      const separator = value.indexOf(",", tokens.lastIndex);
      tokens.lastIndex = separator < 0 ? value.length : separator + 1;
    }
  }
  return result + value.slice(copiedThrough);
}

/** Read raw attribute bytes so HTML entities and quote styles survive without reserialization. */
function mediaAttributeEdit(
  { html, node, name, context }: { html: string; node: Element; name: string; context: AssetContext },
  _optional = {}
): AssetEdit | undefined {
  const location = node.sourceCodeLocation?.attrs?.[name];
  if (!location) return undefined;
  const raw = html.slice(location.startOffset, location.endOffset);
  const quoted = raw.match(/^([^=]*=\s*)(["'])([\s\S]*)\2$/);
  if (!quoted) return undefined;
  const [, assignment, quote, value] = quoted;
  const next = name === "srcset" ? rebaseMediaCandidates({ value, context }) : rebaseMediaUrl({ value, context });
  if (next === value) return undefined;
  return { start: location.startOffset, end: location.endOffset, text: assignment + quote + next + quote };
}

/** Real HTML nodes keep examples in comments, prose and script strings outside this transform. */
function collectMediaEdits(
  { html, context }: { html: string; context: AssetContext },
  _optional = {}
): AssetEdit[] {
  const pending: DefaultTreeAdapterMap["node"][] = [parse(html, { sourceCodeLocationInfo: true })];
  // HTML error recovery may clone formatting nodes; edit each authored attribute only once.
  const edits = new Map<number, AssetEdit>();
  for (let node = pending.pop(); node; node = pending.pop()) {
    if ("tagName" in node) {
      for (const { name } of node.attrs) {
        if (!ASSET_ATTRIBUTES.has(name)) continue;
        const edit = mediaAttributeEdit({ html, node, name, context });
        if (edit) edits.set(edit.start, edit);
      }
      if (node.tagName === "template") pending.push((node as DefaultTreeAdapterMap["template"]).content);
    }
    if ("childNodes" in node) pending.push(...node.childNodes);
  }
  return [...edits.values()];
}

/**
 * Resolve Tovu static-theme media/vendor HTML attributes after partial expansion. This supplements
 * the existing stylesheet/script layout compatibility rules; CSS and JS file bodies remain opaque.
 * Source-offset edits preserve the token sentinel and every byte outside the changed attributes.
 * No parsing is needed for documents without candidate paths. O(n + a log a), n HTML bytes/a edits.
 */
export function rewriteStaticMediaAssets(
  { html, themeId }: { html: string; themeId: string },
  { standalone = false }: { standalone?: boolean } = {}
): string {
  if (!/\.\.\/(?:assets|images|fonts)\//.test(html) && !(standalone && html.includes(`/theme-assets/${themeId}/`))) return html;
  const edits = collectMediaEdits({ html, context: { themeId, standalone } }).sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let copiedThrough = 0;
  for (const edit of edits) {
    parts.push(html.slice(copiedThrough, edit.start), edit.text);
    copiedThrough = edit.end;
  }
  parts.push(html.slice(copiedThrough));
  return parts.join("");
}
