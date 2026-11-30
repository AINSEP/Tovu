import { parse, type DefaultTreeAdapterMap } from "parse5";
import { rewriteStaticInlineCssAssets } from "./static-css-assets.js";

type Element = DefaultTreeAdapterMap["element"];
interface AssetContext { themeId: string; standalone: boolean }
interface AssetEdit { start: number; end: number; text: string }
const ASSET_ATTRIBUTES = new Set(["src", "href", "poster", "srcset", "style"]);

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
  // Encoded CSS delimiters need decoded-to-source offsets. Until that slice, preserve the whole
  // attribute rather than mistaking text inside an encoded string/comment for a real URL token.
  if (name === "style" && !hasLiteralCssSyntax({ value, decoded: node.attrs.find(({ name }) => name === "style")?.value })) return undefined;
  const next = rebaseAttributeValue({ value, name, context });
  if (next === value) return undefined;
  return { start: location.startOffset, end: location.endOffset, text: assignment + quote + next + quote };
}

function hasLiteralCssSyntax(
  { value, decoded }: { value: string; decoded: string | undefined },
  _optional = {}
): boolean {
  // These three references change no CSS token boundaries and commonly appear in URL suffixes.
  const literal = value.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
  return value === decoded || literal === decoded;
}

function rebaseAttributeValue(
  { value, name, context }: { value: string; name: string; context: AssetContext },
  _optional = {}
): string {
  if (name === "style") return rewriteStaticInlineCssAssets({ css: value, themeId: context.themeId }, { standalone: context.standalone });
  return name === "srcset" ? rebaseMediaCandidates({ value, context }) : rebaseMediaUrl({ value, context });
}

/** Style text is raw CSS in HTML; offsets also preserve SVG style markup and template contents. */
function styleElementEdit(
  { html, node, context }: { html: string; node: Element; context: AssetContext },
  _optional = {}
): AssetEdit | undefined {
  if (node.tagName !== "style") return undefined;
  const type = node.attrs.find(({ name }) => name === "type")?.value.trim().toLowerCase();
  if (type && type !== "text/css") return undefined;
  const location = node.sourceCodeLocation;
  const start = location?.startTag?.endOffset;
  if (start === undefined || !location) return undefined;
  const end = location.endTag?.startOffset ?? location.endOffset;
  const css = html.slice(start, end);
  const decoded = node.childNodes.map((child) => "value" in child ? child.value : "").join("");
  if (!hasLiteralCssSyntax({ value: css, decoded })) return undefined;
  const text = rewriteStaticInlineCssAssets({ css, themeId: context.themeId }, { standalone: context.standalone });
  return text === css ? undefined : { start, end, text };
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
      const styleEdit = styleElementEdit({ html, node, context });
      if (styleEdit) edits.set(styleEdit.start, styleEdit);
      if (node.tagName === "template") pending.push((node as DefaultTreeAdapterMap["template"]).content);
    }
    if ("childNodes" in node) pending.push(...node.childNodes);
  }
  return [...edits.values()];
}

/**
 * Resolve Tovu static-theme media/vendor HTML attributes and inline CSS after partial expansion.
 * This supplements stylesheet/script layout compatibility; CSS and JS file bodies remain opaque.
 * Source-offset edits preserve the token sentinel and every byte outside the changed URL spans.
 * No parsing is needed for documents without candidate paths. O(n + a log a), n HTML bytes/a edits.
 */
export function rewriteStaticMediaAssets(
  { html, themeId }: { html: string; themeId: string },
  { standalone = false }: { standalone?: boolean } = {}
): string {
  if (!/\.\.\/(?:assets|images|fonts|css)\//.test(html) && !(standalone && html.includes(`/theme-assets/${themeId}/`))) return html;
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
