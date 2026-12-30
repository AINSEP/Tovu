import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import * as sourceEdits from "@jini-ai/cms/html/site/source-edits";

type Node = ReturnType<typeof sourceEdits.elements>[number];
type Reference = ExportReport["droppedReferences"][number];

function attr(node: Node, name: string): string | undefined {
  return sourceEdits.attribute({ node, name });
}

function isSubmitter(node: Node): boolean {
  const type = attr(node, "type")?.toLowerCase();
  if (node.tagName === "input") return type === "submit" || type === "image";
  return node.tagName === "button" && type !== "button" && type !== "reset";
}

function formOwner({ node, forms }: { node: Node; forms: ReadonlyMap<string, Node> }): Node | undefined {
  const id = attr(node, "form");
  if (id !== undefined) return forms.get(id);
  let parent = node.parentNode;
  while (parent) {
    if ("tagName" in parent && parent.tagName === "form") return parent;
    parent = "parentNode" in parent ? parent.parentNode : null;
  }
  return undefined;
}

function postTarget({ node, forms, base }: { node: Node; forms: ReadonlyMap<string, Node>; base: URL }): URL | undefined {
  const action = attr(node, "formaction");
  const method = attr(node, "formmethod");
  if ((action === undefined && method === undefined) || !isSubmitter(node)) return undefined;
  const form = formOwner({ node, forms });
  if (!form || (method ?? attr(form, "method"))?.toLowerCase() !== "post") return undefined;
  const destination = action ?? attr(form, "action") ?? "";
  if (!URL.canParse(destination, base)) return undefined;
  const url = new URL(destination, base);
  return url.origin === base.origin ? url : undefined;
}

function disableSubmitter({ node }: { node: Node }) {
  const location = node.sourceCodeLocation;
  if (!location?.startTag) return [];
  const edits: sourceEdits.Edit[] = [location.attrs?.formaction, location.attrs?.formmethod].flatMap(range => range ? [{ ...range, text: "" }] : []);
  const end = location.startTag.endOffset - 1;
  if (!location.attrs?.disabled) edits.push({ startOffset: end, endOffset: end, text: " disabled" });
  return edits;
}

/** A submit button can POST even when its owner is a GET form. Disable that button only. */
export function disableStaticSubmitOverrides({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, _optional = {}): { html: string; removed: Reference[] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const nodes = sourceEdits.elements({ html });
  const forms = new Map<string, Node>();
  for (const node of nodes) {
    const id = attr(node, "id");
    if (node.tagName === "form" && id && !forms.has(id)) forms.set(id, node);
  }
  const found = new Set<string>();
  const edits = nodes.flatMap(node => {
    const url = postTarget({ node, forms, base });
    if (!url) return [];
    found.add(withoutExportPrefix({ url, basePath }).pathname);
    return disableSubmitter({ node });
  });
  return {
    html: sourceEdits.editedHtml({ html, edits }),
    removed: [...found].map(url => ({ page, url, attribute: "action", reason: "needs-server" })),
  };
}
