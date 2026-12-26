import { html as htmlNames, parse, type DefaultTreeAdapterTypes } from "parse5";
import { absolute, ASSET_PROTOCOLS, attr } from "@jini-ai/platform/web";
import type { ConsentState } from "@jini-ai/core/contracts/site/cookie-consent";

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

function documentElements({ html }: { html: string }): Element[] {
  const pending: Node[] = [parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: false })];
  const elements: Element[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node) elements.push(node);
    if ("childNodes" in node) pending.push(...node.childNodes.slice().reverse());
  }
  return elements;
}

function resourceAttribute({ element }: { element: Element }): string | undefined {
  if (element.tagName === "iframe") return attr({ element, name: "src" });
  if (element.tagName !== "script") return undefined;
  if (element.namespaceURI !== htmlNames.NS.SVG) return attr({ element, name: "src" });
  return attr({ element, name: "href" }) ?? element.attrs.find(attribute => attribute.name === "href" && attribute.prefix === "xlink")?.value;
}

function externalResources({ html, origin }: { html: string; origin: string }) {
  const elements = documentElements({ html });
  const baseElement = elements.find(element => element.tagName === "base" && attr({ element, name: "href" }) !== undefined);
  const base = absolute({ raw: baseElement && attr({ element: baseElement, name: "href" }), base: origin, protocols: ASSET_PROTOCOLS }) ?? origin;
  return elements.flatMap(element => {
    const url = absolute({ raw: resourceAttribute({ element }), base, protocols: ASSET_PROTOCOLS });
    const location = element.sourceCodeLocation;
    if (!url || !location || new URL(url).origin === origin) return [];
    return [{ start: location.startOffset, end: location.endOffset }];
  }).sort((a, b) => a.start - b.start);
}

function omitResources({ html, ranges }: { html: string; ranges: readonly { start: number; end: number }[] }): string {
  let offset = 0;
  const fragments: string[] = [];
  for (const { start, end } of ranges) {
    if (start >= offset) fragments.push(html.slice(offset, start));
    offset = Math.max(offset, end);
  }
  fragments.push(html.slice(offset));
  return fragments.join("");
}

/** Undeclared remote scripts and frames have no known purpose, so require an explicit marketing
 * choice. This runs before renderer-owned widgets and plugin head assets are added. Keep the
 * original markup bytes except for the removed elements to preserve templates and inline sources.
 */
export async function gateRawExternalResources({ html, origin, readPolicy, readConsent }: {
  html: string;
  origin: () => string;
  readPolicy: () => Promise<boolean>;
  readConsent: () => Promise<Pick<ConsentState, "status" | "allowed"> | null>;
}, _options = {}): Promise<{ html: string; varies: boolean }> {
  if (!/<(?:script|iframe)\b/i.test(html)) return { html, varies: false };
  const ranges = externalResources({ html, origin: new URL(origin()).origin });
  if (!ranges.length) return { html, varies: false };
  if (!await readPolicy()) return { html, varies: true };
  const consent = await readConsent();
  const allows = consent?.status === "set" && consent.allowed.marketing;
  return { html: allows ? html : omitResources({ html, ranges }), varies: true };
}
