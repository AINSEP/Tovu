import { downloadForms, withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import { downloadHtmlSourceEdits as sourceEdits } from "./download-html-source-edits.js";
import { disableStaticServerNavigation, staticServerDestination } from "./static-server-navigation.js";
import { disableStaticSubmitOverrides, isNativeFormSubmitPath } from "./static-submit-overrides.js";
import { disableStaticScriptActions } from "./static-script-actions.js";
import { isExportedHtmlPath } from "./static-page-paths.js";

type Reference = ExportReport["droppedReferences"][number];
type Page = ExportReport["routes"]["succeeded"][number];
type Node = ReturnType<typeof sourceEdits.elements>[number];

/** Report each disabled route once even when many exported pages use it. */
export function disabledServerRoutes({ references }: { references: readonly Reference[] }, _optional = {}): string[] {
  return [...new Set(references.map(reference => reference.url))];
}

// Keep the native form endpoint available for the hosting adapter to attach its receiver.
/** The publishing adapter can attach a receiver only to native form submissions. */
function publishForm({ action, base, basePath }: { action: string; base: URL; basePath?: string }): boolean {
  if (!URL.canParse(action, base.href)) return false;
  const url = new URL(action, base);
  return url.origin === base.origin && !isNativeFormSubmitPath({ pathname: withoutExportPrefix({ url, basePath }).pathname });
}

function folderGetNeedsServer({ action, base, basePath, exportedPages }: {
  action: string; base: URL; basePath?: string; exportedPages: ReadonlySet<string>;
}): boolean {
  if (!URL.canParse(action, base.href)) return false;
  const url = new URL(action, base);
  return url.origin === base.origin && !isExportedHtmlPath({ pathname: withoutExportPrefix({ url, basePath }).pathname, exportedPages });
}

type StaticActionOptions = { keepNativeForms?: boolean; exportedPages?: ReadonlySet<string> };

function needsRewrite({ node, base, basePath, keepNativeForms, exportedPages }: {
  node: Node; base: URL; basePath?: string;
} & StaticActionOptions): boolean {
  if (node.tagName !== "form") return true;
  const action = sourceEdits.attribute({ node, name: "action" }) ?? "";
  const method = sourceEdits.attribute({ node, name: "method" })?.toLowerCase();
  if (staticServerDestination({ href: action, base, basePath })) return true;
  if (keepNativeForms) return method === "post" && publishForm({ action, base, basePath });
  // Browsers submit an ordinary form with no method as GET.
  if ((method ?? "get") !== "get") return true;
  return exportedPages !== undefined && folderGetNeedsServer({ action, base, basePath, exportedPages });
}

function formSourceEdits({ page, publicOrigin, basePath, ...options }: {
  page: string; publicOrigin?: string; basePath?: string;
} & StaticActionOptions): typeof sourceEdits {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  return { ...sourceEdits, elements: required => sourceEdits.elements(required).filter(node => needsRewrite({ node, base, basePath, ...options })) };
}

function formReference({ reference, basePath }: { reference: Reference; basePath?: string }): Reference {
  const url = new URL("https://static-copy.invalid");
  url.pathname = reference.url;
  return { ...reference, url: withoutExportPrefix({ url, basePath }).pathname };
}

/** Shared final HTML policy. A host may wire up native forms after these edits. */
export function rewriteStaticServerActions({ route, report }: {
  route: Page; report: Pick<ExportReport, "basePath" | "publicOrigin">;
}, { keepNativeForms = false, exportedPages }: StaticActionOptions = {}): { route: Page; removed: Reference[] } {
  if (!/\.html$/i.test(route.outputFile)) return { route, removed: [] };
  const page = route.kind === "not-found" ? `/${route.outputFile}` : route.path || "/";
  const { publicOrigin, basePath } = report;
  /** The folder rewrite has already prefixed links. Present the site-relative sign-in path to the
   * shared detector while retaining the original link and its source location in the exported HTML. */
  const context = { page, publicOrigin, basePath };
  const overrides = disableStaticSubmitOverrides({ ...context, html: route.data }, { exportedPages, keepNativeForms });
  const forms = downloadForms({ ...context, html: overrides.html,
    sourceEdits: formSourceEdits({ ...context, keepNativeForms, exportedPages }) }, { keepSignInLinks: keepNativeForms });
  const navigation = disableStaticServerNavigation({ ...context, html: forms.html });
  const scripts = disableStaticScriptActions({ ...context, html: navigation.html });
  const references = [...overrides.removed, ...forms.removed.map(reference => formReference({ reference, basePath })), ...forms.serverLinks, ...navigation.removed, ...scripts.removed];
  // One per page: a header and a footer link are the same finding.
  const removed = [...new Map(references.map(reference => [`${reference.attribute}:${reference.url}`, reference])).values()];
  return { route: route.data === scripts.html ? route : { ...route, data: scripts.html }, removed };
}
