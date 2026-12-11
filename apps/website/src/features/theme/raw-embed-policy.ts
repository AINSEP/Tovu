import { ToolInputError } from '@jini-ai/core';
import { absolute, ASSET_PROTOCOLS, attr } from '@jini-ai/platform/web';
import { html, parseFragment } from 'parse5';

const SITE = 'https://theme.invalid/';

/** Assistant HTML writes have no deployment origin. Relative assets travel with the theme. */
export function assertNoRawExternalEmbeds(
  { relativePath, content }: { relativePath: string; content: string },
  _optional = {},
): void {
  if (!/\.(?:html?|liquid|hbs|handlebars)$/i.test(relativePath) || !/<(?:script|iframe)\b/i.test(content)) return;

  // Parse real tags only. Comments, script strings and inert template contents stay untouched.
  const pending = parseFragment(content).childNodes.reverse();
  let base: string | undefined;
  while (pending.length) {
    const element = pending.pop();
    if (!element || !('tagName' in element)) continue;
    for (let i = element.childNodes.length - 1; i >= 0; i--) pending.push(element.childNodes[i]);
    const tag = element.tagName;
    if (tag === 'base' && base === undefined) {
      const href = attr({ element, name: 'href' });
      if (href !== undefined) base = absolute({ raw: href, base: SITE, protocols: ASSET_PROTOCOLS }) ?? SITE;
    }
    if (tag !== 'script' && tag !== 'iframe') continue;
    const name = tag === 'script' && element.namespaceURI === html.NS.SVG ? 'href' : 'src';
    const src = absolute({ raw: attr({ element, name }), base: base ?? SITE, protocols: ASSET_PROTOCOLS });
    if (!src || src.startsWith(SITE)) continue;

    // URLs can contain credentials or private query values.
    const guidance = tag === 'script'
      ? 'In theme.json, add it to scripts with its src and the consent categories it needs.'
      : 'Use the provider’s managed embed. If it needs a script, declare it with consent in theme.json under scripts.';
    throw new ToolInputError({ message: `An external <${tag}> cannot go directly in theme HTML. ${guidance} Nothing was written.` });
  }
}
