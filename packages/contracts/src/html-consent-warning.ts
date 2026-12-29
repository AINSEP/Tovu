import { parseFragment } from "parse5";

/** Keep the notice generic because URLs can contain credentials or private query values. */
export const HTML_CONSENT_WARNING = "Scripts and iframes added directly to HTML load without asking visitors for cookie consent.";

export function isThemeMarkup({ path }: { path: string }, _options = {}): boolean {
  return /\.(?:html?|liquid|hbs|handlebars)$/i.test(path);
}

/** Inspect the source inertly so an editor never loads the resources it is warning about. */
export function htmlConsentWarning({ html }: { html: string }, _options = {}): string | undefined {
  if (!/<(?:script|iframe)\b/i.test(html)) return undefined;

  // Parse real tags only. Comments, script strings and inert template contents stay untouched.
  const pending = parseFragment(html).childNodes.slice();
  while (pending.length) {
    const node = pending.pop();
    if (!node || !("tagName" in node)) continue;
    if (node.tagName === "script" || node.tagName === "iframe") return HTML_CONSENT_WARNING;

    // Comments and raw-text nodes have no children. Template contents live in a separate fragment.
    for (const child of node.childNodes) pending.push(child);
  }
  return undefined;
}
