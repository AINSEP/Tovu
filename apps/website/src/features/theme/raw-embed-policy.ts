import { ToolInputError } from '@jini-ai/core';
import { absolute, ASSET_PROTOCOLS, attr } from '@jini-ai/platform/web';
import { isThemeMarkup } from '@tovu/contracts/html-consent-warning';
import { html, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

const SITE = 'https://theme.invalid/';
type ExternalEmbed = { tag: 'script' | 'iframe'; src: string };

function externalEmbed(element: DefaultTreeAdapterTypes.Element, base: string): ExternalEmbed | undefined {
  const tag = element.tagName;
  if (tag !== 'script' && tag !== 'iframe') return undefined;
  const name = tag === 'script' && element.namespaceURI === html.NS.SVG ? 'href' : 'src';
  const src = absolute({ raw: attr({ element, name }), base, protocols: ASSET_PROTOCOLS });
  return src && !src.startsWith(SITE) ? { tag, src } : undefined;
}

function themeDocumentBase(element: DefaultTreeAdapterTypes.Element, current: string | undefined): string | undefined {
  if (current !== undefined || element.tagName !== 'base') return current;
  const href = attr({ element, name: 'href' });
  return href === undefined ? undefined : absolute({ raw: href, base: SITE, protocols: ASSET_PROTOCOLS }) ?? SITE;
}

function externalThemeEmbeds(content: string): ExternalEmbed[] {
  // Parse real tags only. Comments, script strings and inert template contents stay untouched.
  const pending = parseFragment(content).childNodes.reverse();
  const external: ExternalEmbed[] = [];
  let base: string | undefined;
  while (pending.length) {
    const element = pending.pop();
    if (!element || !('tagName' in element)) continue;
    for (let i = element.childNodes.length - 1; i >= 0; i--) pending.push(element.childNodes[i]);
    base = themeDocumentBase(element, base);
    const embed = externalEmbed(element, base ?? SITE);
    if (embed) external.push(embed);
  }
  return external;
}

/** Assistant HTML writes have no deployment origin. Relative assets travel with the theme. */
export function assertNoRawExternalEmbeds(
  { relativePath, content }: { relativePath: string; content: string },
  { reviewedManagedSources }: { reviewedManagedSources?: readonly string[] } = {},
): void {
  if (!isThemeMarkup({ path: relativePath }) || !/<(?:script|iframe)\b/i.test(content)) return;
  const embeds = externalThemeEmbeds(content);
  const managed = reviewedManagedSources && new Set(reviewedManagedSources.map(raw => absolute({ raw, base: SITE, protocols: ASSET_PROTOCOLS })));
  const blocked = managed ? embeds.find(({ src }) => managed.has(src)) : embeds[0];
  if (!blocked) return;

  // URLs can contain credentials or private query values.
  const guidance = blocked.tag === 'script'
    ? 'In theme.json, add it to scripts with its src and the consent categories it needs.'
    : 'Use the provider’s managed embed. If it needs a script, declare it with consent in theme.json under scripts.';
  const review = managed ? '' : ' Script and iframe changes require approval in an interactive chat.';
  throw new ToolInputError({ message: `An external <${blocked.tag}> cannot go directly in theme HTML. ${guidance}${review} Nothing was written.` });
}
