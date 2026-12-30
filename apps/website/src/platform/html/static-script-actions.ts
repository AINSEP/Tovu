import * as sourceEdits from "@jini-ai/cms/html/site/source-edits";
import { createOrderRoute, payOrderRoute } from "@jini-ai/commerce/http/purchase";
import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import { disableStaticAnchor } from "./static-server-navigation.js";

type Node = sourceEdits.Element;
type Edit = sourceEdits.Edit;
type Target = Pick<ExportReport["droppedReferences"][number], "url" | "attribute">;
type Rewrite = { targets: readonly Target[]; edits: Edit[] };

const CHECKOUT_TARGETS = [createOrderRoute.path, payOrderRoute.path].map(url => ({ url, attribute: "data-orders-url" }));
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

/** The checkout script submits JSON and therefore has no native form action to find. */
function checkoutAction({ node, base, basePath }: { node: Node; base: URL; basePath?: string }): Rewrite | undefined {
  if (node.tagName === "form" && sourceEdits.attribute({ node, name: "data-commerce-checkout" }) !== undefined) {
    const pathname = localPath({ value: sourceEdits.attribute({ node, name: "data-orders-url" }), base, basePath });
    if (!pathname || !/^\/api\/commerce\/v1\/workspaces\/[^/]+\/orders\/?$/.test(pathname)) return undefined;
    return { targets: CHECKOUT_TARGETS, edits: disableControl({ node, marker: "inert", remove: ["data-commerce-checkout", "data-orders-url"] }) };
  }
  if (node.tagName === "a" && matchesShopLink({ node, pathname: localPath({ value: sourceEdits.attribute({ node, name: "href" }), base, basePath }) })) {
    return { targets: CHECKOUT_TARGETS, edits: disableStaticAnchor({ node }) };
  }
  if (node.tagName === "script" && node.sourceCodeLocation && localPath({ value: sourceEdits.attribute({ node, name: "src" }), base, basePath }) === CHECKOUT_SCRIPT) {
    return { targets: [{ url: CHECKOUT_SCRIPT, attribute: "src" }], edits: [{ ...node.sourceCodeLocation, text: "" }] };
  }
}

/** These shipped scripts rely on local endpoints. Preserve their existing external link alternatives. */
export function disableStaticScriptActions({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, _optional = {}): { html: string; removed: ExportReport["droppedReferences"] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const rewrites = sourceEdits.elements({ html }).flatMap(node => {
    if (node.tagName === "button" && sourceEdits.attribute({ node, name: "data-site-search-open" }) !== undefined) {
      return [{ targets: [{ url: "/api/search", attribute: "data-site-search-open" }],
        edits: disableControl({ node, marker: "disabled", remove: ["data-site-search-open"] }) }];
    }
    return checkoutAction({ node, base, basePath }) ?? [];
  });
  return {
    html: sourceEdits.editedHtml({ html, edits: rewrites.flatMap(({ edits }) => edits) }),
    removed: rewrites.flatMap(({ targets }) => targets.map(target => ({ ...target, page, reason: "needs-server" }))),
  };
}
