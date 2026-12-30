import { downloadForms, withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import { downloadHtmlSourceEdits } from "#src/platform/html/download-html-source-edits";
import { appendDroppedExportReferences } from "#src/platform/html/dropped-export-references";
import type { ExportReport } from "@tovu/contracts/export-report";

/** How many broken links the publish result names before counting the rest. */
const NAMED = 5;
type Reference = ExportReport["droppedReferences"][number];
type Page = ExportReport["routes"]["succeeded"][number];

/** Keep the native form endpoint available for the hosting adapter to attach its receiver. */
function hasHostedReceiverPath({ action, pageUrl, basePath }: { action: string; pageUrl: URL; basePath?: string }): boolean {
  if (!URL.canParse(action, pageUrl)) return false;
  const url = new URL(action, pageUrl);
  return url.origin === pageUrl.origin && /^\/forms\/[\w-]+\/submit$/.test(withoutExportPrefix({ url, basePath }).pathname);
}

function publishPostActions({ page, report }: { page: Page; report: ExportReport }) {
  const location = page.path || "/";
  const pageUrl = new URL((report.basePath ?? "") + location, report.publicOrigin ?? "https://static-copy.invalid");
  const sourceEdits: typeof downloadHtmlSourceEdits = {
    ...downloadHtmlSourceEdits,
    elements: (input) => downloadHtmlSourceEdits.elements(input).filter(node => {
      if (node.tagName !== "form") return true;
      const method = downloadHtmlSourceEdits.attribute({ node, name: "method" })?.toLowerCase();
      const action = downloadHtmlSourceEdits.attribute({ node, name: "action" }) ?? "";
      return method === "post" && !hasHostedReceiverPath({ action, pageUrl, basePath: report.basePath });
    }),
  };
  return downloadForms({ html: page.data, page: location, publicOrigin: report.publicOrigin, sourceEdits }, { keepSignInLinks: true });
}

/** Rewrite export bytes before passing them to the hosting adapter. Its receiver only serves native forms. */
function disablePublishPostActions({ report }: { report: ExportReport }): { report: ExportReport; actions: Reference[] } {
  const actions: Reference[] = [];
  const succeeded = report.routes.succeeded.map(page => {
    if (!/\.html$/i.test(page.outputFile)) return page;
    const result = publishPostActions({ page, report });
    actions.push(...result.removed);
    return result.removed.length ? { ...page, data: result.html } : page;
  });
  if (!actions.length) return { report, actions };
  const routes = { ...report.routes, succeeded };
  return { report: appendDroppedExportReferences({ report: { ...report, routes }, added: actions }), actions };
}

/** A publish result carries only the export's one owner-facing warning, so links that will not work on
 *  the static host (sign-in, pages nothing wrote) are added to it; otherwise only the CLI lists them.
 *  Native forms are left out: publish may install a receiver, and warns about forms without one itself.
 *  @complexity O(dropped references), at most the report's own sample. */
export function addBrokenLinkWarning({ report }: { report: ExportReport }, { actions = [] }: { actions?: Reference[] } = {}): ExportReport {
  const links = [...(report.droppedReferences ?? []).filter(reference => reference.attribute !== "action"), ...actions];
  if (links.length === 0) return report;
  const named = links.slice(0, NAMED).map(reference => `${reference.url} (on ${reference.page})`).join(", ");
  const more = links.length > NAMED ? `, and ${links.length - NAMED} more` : "";
  const warning = `These links will not work on the published static site: ${named}${more}.`;
  return { ...report, consentWarning: [report.consentWarning, warning].filter(Boolean).join(" ") };
}

/** The exporter as a publish run uses it. */
export function exportForPublish<Options>({ exportSiteBound }: { exportSiteBound: (options: Options) => Promise<ExportReport> }, _optional = {}) {
  return async (options: Options) => {
    const { report, actions } = disablePublishPostActions({ report: await exportSiteBound(options) });
    return addBrokenLinkWarning({ report }, { actions });
  };
}
