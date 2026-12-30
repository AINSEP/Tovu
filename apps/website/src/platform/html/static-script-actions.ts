import * as sourceEdits from "@jini-ai/cms/html/site/source-edits";
import { createOrderRoute, payOrderRoute } from "@jini-ai/commerce/http/purchase";
import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import { disableStaticAnchor } from "./static-server-navigation.js";

type Node = sourceEdits.Element;
type Edit = sourceEdits.Edit;
type Reference = ExportReport["droppedReferences"][number];
type Target = Pick<Reference, "url" | "attribute">;
type ScriptContext = { node: Node; base: URL; basePath?: string };
/** The server address this element leads to, with the edits that stop it leading there. */
type ScriptedControl = {
  label: string;
  targets: readonly Target[];
  disable(required: ScriptContext): Edit[];
};

/** The theme hook for a search box that asks the server. Without it the button keeps its `hidden`. */
const SEARCH_OPENER = "data-site-search-open";
const CHECKOUT_SCRIPT = "/commerce/checkout.js";

function localPath({ value, base, basePath }: { value?: string; base: URL; basePath?: string }): string | undefined {
  if (!value || !URL.canParse(value, base.href)) return undefined;
  const url = new URL(value, base);
  return url.origin === base.origin ? withoutExportPrefix({ url, basePath }).pathname : undefined;
}

function disableControl({ node, remove, marker }: { node: Node; remove: string[]; marker: string }): Edit[] {
  const tag = node.sourceCodeLocation?.startTag;
  const attrs = node.sourceCodeLocation?.attrs;
  if (!tag) return [];
  const edits: Edit[] = remove.flatMap(name => {
    const range = attrs?.[name];
    return range ? [{ ...range, text: "" }] : [];
  });
  const end = tag.endOffset - 1;
  if (!attrs?.[marker]) edits.push({ startOffset: end, endOffset: end, text: ` ${marker}` });
  return edits;
}

function matchesShopLink({ node, pathname }: { node: Node; pathname?: string }): boolean {
  const parent = node.parentNode;
  return pathname !== undefined && /^\/products\/[^/]+\/?$/.test(pathname)
    && parent !== null && "tagName" in parent && parent.tagName === "section"
    && (sourceEdits.attribute({ node: parent, name: "class" }) ?? "").split(/\s+/).includes("commerce-checkout");
}

function disableSearchButton({ node }: ScriptContext): Edit[] {
  if (node.tagName !== "button" || sourceEdits.attribute({ node, name: SEARCH_OPENER }) === undefined) return [];
  return disableControl({ node, marker: "disabled", remove: [SEARCH_OPENER] });
}

/** Checkout submits JSON, so a native form action does not identify its receiver. */
function disableCheckout({ node, base, basePath }: ScriptContext): Edit[] {
  if (node.tagName === "form" && sourceEdits.attribute({ node, name: "data-commerce-checkout" }) !== undefined) {
    const pathname = localPath({ value: sourceEdits.attribute({ node, name: "data-orders-url" }), base, basePath });
    if (!pathname || !/^\/api\/commerce\/v1\/workspaces\/[^/]+\/orders\/?$/.test(pathname)) return [];
    return disableControl({ node, marker: "inert", remove: ["data-commerce-checkout", "data-orders-url"] });
  }
  if (node.tagName !== "a") return [];
  const pathname = localPath({ value: sourceEdits.attribute({ node, name: "href" }), base, basePath });
  return matchesShopLink({ node, pathname }) ? disableStaticAnchor({ node }) : [];
}

function removeCheckoutScript({ node, base, basePath }: ScriptContext): Edit[] {
  if (node.tagName !== "script" || !node.sourceCodeLocation) return [];
  const pathname = localPath({ value: sourceEdits.attribute({ node, name: "src" }), base, basePath });
  return pathname === CHECKOUT_SCRIPT ? [{ ...node.sourceCodeLocation, text: "" }] : [];
}

// The approval runs before render, so it uses the same control definitions as the HTML rewrite.
const SCRIPTED_CONTROLS: readonly ScriptedControl[] = [
  { label: "Site search", targets: [{ url: "/api/search", attribute: SEARCH_OPENER }], disable: disableSearchButton },
  { label: "Checkout", targets: [createOrderRoute.path, payOrderRoute.path].map(url => ({ url, attribute: "data-orders-url" })), disable: disableCheckout },
  { label: "Checkout script", targets: [{ url: CHECKOUT_SCRIPT, attribute: "src" }], disable: removeCheckoutScript },
];

export function staticScriptActionsWarning(_required: Record<string, never>, _optional = {}): string {
  const controls = SCRIPTED_CONTROLS.map(({ label, targets }) => `${label} (${targets.map(target => target.url).join(", ")})`);
  return `These features need a server and will be disabled. ${controls.join(". ")}.`;
}

/** These shipped scripts rely on local endpoints. Preserve their existing external link alternatives. */
export function disableStaticScriptActions({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, _optional = {}): { html: string; removed: Reference[] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const edits: Edit[] = [];
  const removed: Reference[] = [];
  for (const node of sourceEdits.elements({ html })) {
    for (const control of SCRIPTED_CONTROLS) {
      const changes = control.disable({ node, base, basePath });
      if (!changes.length) continue;
      edits.push(...changes);
      removed.push(...control.targets.map(target => ({ ...target, page, reason: "needs-server" as const })));
    }
  }
  return { html: sourceEdits.editedHtml({ html, edits }), removed };
}
