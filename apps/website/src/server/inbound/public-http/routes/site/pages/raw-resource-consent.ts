import { html as htmlNames, parse, type DefaultTreeAdapterTypes } from "parse5";
import { absolute, ASSET_PROTOCOLS, attr } from "@jini-ai/platform/web";
import { holdTrackerTags } from "@jini-ai/cookie-consent/site/hold-trackers";
import { matchTracker, type HostChoices } from "@jini-ai/cookie-consent/trackers";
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
  // The parser stores xlink:href under the same local name as href. Prefer the unprefixed SVG attribute.
  const href = element.attrs.find(attribute => attribute.name === "href" && attribute.prefix === undefined);
  return href?.value ?? element.attrs.find(attribute => attribute.name === "href" && attribute.prefix === "xlink")?.value;
}

function assetReference({ raw, base }: { raw: string | undefined; base: string | undefined }): string | undefined {
  if (base) return absolute({ raw, base, protocols: ASSET_PROTOCOLS });
  // Without a serving origin, relative assets stay local and explicit remote references still need consent.
  const value = raw?.trim();
  if (!value) return undefined;
  const url = URL.parse(value.startsWith("//") ? `https:${value}` : value);
  return url && ASSET_PROTOCOLS.has(url.protocol) ? url.href : undefined;
}

function keepsTracker({ url, choices }: { url: string; choices?: HostChoices }) {
  // The default is to hold unknown resources. Only a published choice for a catalogued URL can override it.
  if (!choices) return false;
  const tracker = matchTracker({ src: url });
  return tracker !== undefined && Object.hasOwn(choices, tracker.host) && choices[tracker.host]?.choice === "keep";
}

/** Undeclared remote scripts and frames have no known purpose, so require an explicit marketing
 * choice. This runs before renderer-owned widgets and plugin head assets are added. Keep the
 * original markup bytes except for the removed elements to preserve templates and inline sources.
 */
function externalResources({ html, origin, choices }: { html: string; origin: string | undefined; choices?: HostChoices }) {
  const elements = documentElements({ html });
  const baseElement = elements.find(element => element.tagName === "base" && attr({ element, name: "href" }) !== undefined);
  const base = assetReference({ raw: baseElement && attr({ element: baseElement, name: "href" }), base: origin }) ?? origin;
  return elements.flatMap(element => {
    const url = assetReference({ raw: resourceAttribute({ element }), base });
    const location = element.sourceCodeLocation;
    if (!url || !location || new URL(url).origin === origin || keepsTracker({ url, choices })) return [];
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

async function holdKnownTrackers({ html, readHostChoices }: { html: string; readHostChoices?: () => Promise<HostChoices | undefined> }) {
  const detected = holdTrackerTags({ html });
  // Only pages with a known tracker need to load the owner's published host choices.
  if (detected.held.length === 0) return { html, hasTrackers: false };
  const choices = await readHostChoices?.();
  return {
    html: choices ? holdTrackerTags({ html }, { choices }).html : detected.html,
    choices,
    hasTrackers: true,
  };
}

/** Known trackers use the shared consent client; unknown remote scripts and frames require an explicit
 * marketing choice. Run before renderer-owned widgets and plugin head assets are added.
 */
export async function gateRawExternalResources({ html, origin, readPolicy, readConsent, readHostChoices }: {
  html: string;
  origin: () => string | undefined;
  readPolicy: () => Promise<boolean>;
  readConsent: () => Promise<Pick<ConsentState, "status" | "allowed"> | null>;
  readHostChoices?: () => Promise<HostChoices | undefined>;
}, _options = {}): Promise<{ html: string; varies: boolean }> {
  // Pages without resource tags need neither an HTML parse nor a settings read.
  if (!/<(?:script|iframe|img|embed|object|link|noscript)\b/i.test(html)) return { html, varies: false };
  const held = await holdKnownTrackers({ html, readHostChoices });
  // A page with only images or links has no remaining script or frame policy to evaluate.
  const ranges = /<(?:script|iframe)\b/i.test(held.html)
    ? externalResources({ html: held.html, origin: URL.parse(origin() ?? "")?.origin, choices: held.choices })
    : [];
  if (!ranges.length) return { html: held.html, varies: held.hasTrackers };
  if (!await readPolicy()) return { html: held.html, varies: true };
  const consent = await readConsent();
  const allows = consent?.status === "set" && consent.allowed.marketing;
  return { html: allows ? held.html : omitResources({ html: held.html, ranges }), varies: true };
}
