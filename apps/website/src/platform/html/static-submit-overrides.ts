import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import * as sourceEdits from "@jini-ai/cms/html/site/source-edits";
import { staticServerDestination } from "./static-server-navigation.js";
import { isExportedHtmlPath } from "./static-page-paths.js";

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

function submitTarget({ node, forms, base }: {
  node: Node; forms: ReadonlyMap<string, Node>; base: URL;
}): { url: URL; method?: string } | undefined {
  const action = attr(node, "formaction");
  const method = attr(node, "formmethod");
  if ((action === undefined && method === undefined) || !isSubmitter(node)) return undefined;
  const form = formOwner({ node, forms });
  if (!form) return undefined;
  const url = localUrl({ destination: action ?? attr(form, "action") ?? "", base });
  return url && { url, method: (method ?? attr(form, "method"))?.toLowerCase() };
}

function localUrl({ destination, base }: { destination: string; base: URL }): URL | undefined {
  if (!URL.canParse(destination, base.href)) return undefined;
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

/** Only native form paths can be wired to a receiver by the publish adapter. */
export function isNativeFormSubmitPath({ pathname }: { pathname: string }, _optional = {}): boolean {
  return /^\/forms\/[\w-]+\/submit$/.test(pathname);
}

type SubmitRewriteOptions = { exportedPages?: ReadonlySet<string>; keepNativeForms?: boolean };

function disabledSubmitPath({ target, base, basePath, exportedPages, keepNativeForms }: {
  target: NonNullable<ReturnType<typeof submitTarget>>; base: URL; basePath?: string;
} & SubmitRewriteOptions): string | undefined {
  if (target.method === "post") {
    const pathname = withoutExportPrefix({ url: target.url, basePath }).pathname;
    return keepNativeForms && isNativeFormSubmitPath({ pathname }) ? undefined : pathname;
  }
  const known = staticServerDestination({ href: target.url.href, base, basePath });
  if (known) return known;
  if (!exportedPages || target.method === "dialog") return undefined;
  const pathname = withoutExportPrefix({ url: target.url, basePath }).pathname;
  return isExportedHtmlPath({ pathname, exportedPages }) ? undefined : pathname;
}

/** A submitter can override its form’s method or route. Disable that control without disabling other submissions. */
export function disableStaticSubmitOverrides({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, options: SubmitRewriteOptions = {}): { html: string; removed: Reference[] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const nodes = sourceEdits.elements({ html });
  const forms = new Map<string, Node>();
  for (const node of nodes) {
    const id = attr(node, "id");
    if (node.tagName === "form" && id && !forms.has(id)) forms.set(id, node);
  }
  const found = new Set<string>();
  const edits = nodes.flatMap(node => {
    const target = submitTarget({ node, forms, base });
    if (!target) return [];
    const route = disabledSubmitPath({ target, base, basePath, ...options });
    if (!route) return [];
    found.add(route);
    return disableSubmitter({ node });
  });
  return {
    html: sourceEdits.editedHtml({ html, edits }),
    removed: [...found].map(url => ({ page, url, attribute: "action", reason: "needs-server" })),
  };
}
