interface CssAssetContext { themeId: string; standalone: boolean }

// Consume whole CSS strings/comments before looking for URL tokens: examples in content and
// custom properties must not turn into live dependencies. Escapes stay authored, never decoded.
const CSS_COMMENT = String.raw`\/\*[\s\S]*?(?:\*\/|$)`;
const CSS_STRING = String.raw`(?:"(?:\\[\s\S]|[^"\\\r\n\f])*"|'(?:\\[\s\S]|[^'\\\r\n\f])*')`;
const CSS_BAD_STRING = String.raw`(?:"(?:\\[\s\S]|[^"\\\r\n\f])*(?=[\r\n\f]|$)|'(?:\\[\s\S]|[^'\\\r\n\f])*(?=[\r\n\f]|$))`;
const CSS_TRIVIA = String.raw`(?:[\t\n\f\r ]|\/\*[\s\S]*?\*\/)*`;
const CSS_URL_SPACE = String.raw`[\t\n\f\r ]*`;
const CSS_UNQUOTED_URL = String.raw`(?:\\[\s\S]|[^\\\t\n\f\r "'()])*`;
const CSS_URL = String.raw`url\(${CSS_URL_SPACE}(?:${CSS_STRING}|${CSS_UNQUOTED_URL})${CSS_URL_SPACE}\)`;
const CSS_IMPORT = String.raw`@import\b${CSS_TRIVIA}${CSS_STRING}`;
// Whole identifiers prevent matching a suffix such as myurl(), --url() or an escaped identifier.
const CSS_IDENTIFIER = String.raw`(?:[-\w\u0080-\uFFFF]|\\[\s\S])+`;
const CSS_TOKEN = `${CSS_COMMENT}|${CSS_STRING}|${CSS_BAD_STRING}|${CSS_URL}|${CSS_IMPORT}|${CSS_IDENTIFIER}`;
const URL_PARTS = new RegExp(String.raw`^(url\(${CSS_URL_SPACE})(${CSS_STRING}|${CSS_UNQUOTED_URL})(${CSS_URL_SPACE}\))$`, "i");
const IMPORT_PARTS = new RegExp(String.raw`^(@import\b${CSS_TRIVIA})(${CSS_STRING})$`, "i");

/** Match only Tovu's theme-relative roots; inline CSS uses the document's base, unlike CSS files. */
function rebaseCssUrl(
  { value, context }: { value: string; context: CssAssetContext },
  _optional = {}
): string {
  const leading = value.match(/^[\t\n\f\r ]*/)?.[0] ?? "";
  const url = value.slice(leading.length);
  const prefix = `/theme-assets/${context.themeId}/`;
  if (context.standalone && url.startsWith(prefix)) return leading + url.slice(prefix.length);
  if (!/^\.\.\/(?:assets|images|fonts|css)\//.test(url)) return value;
  return leading + (context.standalone ? "" : prefix) + url.slice(3);
}

/** Edit just the URL span, retaining its quotes, escapes, trivia and import condition bytes. */
function rebaseCssToken(
  { token, context }: { token: string; context: CssAssetContext },
  _optional = {}
): string {
  const parts = token.match(URL_PARTS) ?? token.match(IMPORT_PARTS);
  if (!parts) return token;
  const [, before, value, after = ""] = parts;
  const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
  const url = quote ? value.slice(1, -1) : value;
  return before + quote + rebaseCssUrl({ value: url, context }) + quote + after;
}

/**
 * Tovu's static HTML CSS URL contract, not a CSS-file transformer. CSS files resolve relative to
 * their own location and must not use the page's theme-root rules. Source bytes outside literal
 * URL roots stay intact; escaped roots and HTML-entity-encoded CSS syntax are left for a later slice.
 * O(n) token scan; regex state belongs to this invocation so separate renders cannot interfere.
 */
export function rewriteStaticInlineCssAssets(
  { css, themeId }: { css: string; themeId: string },
  { standalone = false }: { standalone?: boolean } = {}
): string {
  const context = { themeId, standalone };
  return css.replace(new RegExp(CSS_TOKEN, "gi"), (token) => rebaseCssToken({ token, context }));
}
