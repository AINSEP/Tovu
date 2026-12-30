import type { ExportReport } from "@tovu/contracts/export-report";

type Reference = ExportReport["droppedReferences"][number];

/** The report's own cap on listed references. */
const MAX_REFERENCES = 200;

/** Keep the report's total even when the details exceed its sample cap. */
export function appendDroppedExportReferences(
  { report, added }: { report: ExportReport; added: readonly Reference[] },
  _optional = {},
): ExportReport {
  if (added.length === 0) return report;
  return {
    ...report,
    droppedReferences: [...report.droppedReferences, ...added].slice(0, MAX_REFERENCES),
    droppedReferenceCount: (report.droppedReferenceCount ?? report.droppedReferences.length) + added.length,
  };
}
