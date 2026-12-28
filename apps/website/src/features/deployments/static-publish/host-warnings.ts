import type { ExportReport } from "@tovu/contracts/export-report";

/** How many broken links the publish result names before counting the rest. */
const NAMED = 5;

/** A publish result carries only the export's one owner-facing warning, so links that will not work on
 *  the static host (sign-in, pages nothing wrote) are added to it; otherwise only the CLI lists them.
 *  Forms are left out: publish may install a receiver, and warns about forms without one itself.
 *  @complexity O(dropped references), at most the report's own sample. */
export function addBrokenLinkWarning({ report }: { report: ExportReport }, _optional = {}): ExportReport {
  const links = (report.droppedReferences ?? []).filter(reference => reference.attribute !== "action");
  if (links.length === 0) return report;
  const named = links.slice(0, NAMED).map(reference => `${reference.url} (on ${reference.page})`).join(", ");
  const more = links.length > NAMED ? `, and ${links.length - NAMED} more` : "";
  const warning = `These links will not work on the published static site: ${named}${more}.`;
  return { ...report, consentWarning: [report.consentWarning, warning].filter(Boolean).join(" ") };
}

/** The exporter as a publish run uses it. */
export function exportForPublish<Options>({ exportSiteBound }: { exportSiteBound: (options: Options) => Promise<ExportReport> }, _optional = {}) {
  return async (options: Options) => addBrokenLinkWarning({ report: await exportSiteBound(options) });
}
