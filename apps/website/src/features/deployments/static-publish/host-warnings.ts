import { disabledServerRoutes, rewriteStaticServerActions } from "#src/platform/html/static-server-actions";
import { appendDroppedExportReferences } from "#src/platform/html/dropped-export-references";
import type { ExportReport } from "@tovu/contracts/export-report";

/** How many broken links the publish result names before counting the rest. */
const NAMED = 5;
type Reference = ExportReport["droppedReferences"][number];

/** Rewrite export bytes before passing them to the hosting adapter. Its receiver only serves native forms. */
function disablePublishServerActions({ report }: { report: ExportReport }): { report: ExportReport; actions: Reference[] } {
  const actions: Reference[] = [];
  const succeeded = report.routes.succeeded.map(route => {
    const result = rewriteStaticServerActions({ route, report }, { keepNativeForms: true });
    actions.push(...result.removed);
    return result.route;
  });
  if (!actions.length) return { report, actions };
  const routes = { ...report.routes, succeeded };
  return { report: appendDroppedExportReferences({ report: { ...report, routes }, added: actions }), actions };
}

/** Keep every disabled server route in the warning even when it occurs on many exported pages. */
function serverActionWarning({ actions }: { actions: Reference[] }, _optional = {}): string | undefined {
  const routes = disabledServerRoutes({ references: actions });
  if (routes.length === 0) return undefined;
  return `These actions need a server and are disabled on the published site: ${routes.join(", ")}.`;
}

/** A publish result carries only the export's one owner-facing warning, so links that will not work on
 *  the static host (sign-in, pages nothing wrote) are added to it; otherwise only the CLI lists them.
 *  Native forms are left out: publish may install a receiver, and warns about forms without one itself.
 *  The disabled server actions are named in their own sentence.
 *  @complexity O(dropped references + disabled actions). */
export function addBrokenLinkWarning({ report }: { report: ExportReport }, { actions = [] }: { actions?: Reference[] } = {}): ExportReport {
  const disabled = new Set(actions);
  const links = (report.droppedReferences ?? []).filter(reference => reference.attribute !== "action" && !disabled.has(reference));
  const brokenLinks = brokenLinkSummary({ links });
  const serverActions = serverActionWarning({ actions });
  if (!brokenLinks && !serverActions) return report;
  return { ...report, consentWarning: [report.consentWarning, brokenLinks, serverActions].filter(Boolean).join(" ") };
}

function brokenLinkSummary({ links }: { links: Reference[] }, _optional = {}): string | undefined {
  if (links.length === 0) return undefined;
  const named = links.slice(0, NAMED).map(reference => `${reference.url} (on ${reference.page})`).join(", ");
  const more = links.length > NAMED ? `, and ${links.length - NAMED} more` : "";
  return `These links will not work on the published static site: ${named}${more}.`;
}

/** The exporter as a publish run uses it. */
export function exportForPublish<Options>({ exportSiteBound }: { exportSiteBound: (options: Options) => Promise<ExportReport> }, _optional = {}) {
  return async (options: Options) => {
    const { report, actions } = disablePublishServerActions({ report: await exportSiteBound(options) });
    return addBrokenLinkWarning({ report }, { actions });
  };
}
