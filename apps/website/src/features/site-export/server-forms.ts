import { writeFile } from "node:fs/promises";
import path from "node:path";
import { downloadForms } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import { downloadHtmlSourceEdits } from "#src/features/site-backup/download-html-source-edits";

/** The report's own cap on listed references. */
const MAX_REFERENCES = 200;

/**
 * A folder export has no server behind it, so a form left posting to this site fails on the host it
 * is uploaded to. Disables those forms with the same rewrite the ZIP download uses (which leaves a
 * visible note in the page) and lists each one in the report. Publishing is not routed through here:
 * a publish may install a form receiver, and then the forms must keep posting.
 * @complexity O(exported HTML bytes).
 */
export async function disableServerForms({ report }: { report: ExportReport }, _options: Record<string, never> = {}): Promise<ExportReport> {
  const disabled: ExportReport["droppedReferences"] = [];
  for (const route of report.routes.succeeded.filter(entry => /\.html$/i.test(entry.outputFile))) {
    const result = downloadForms({ html: route.data, page: route.kind === "not-found" ? `/${route.outputFile}` : route.path,
      publicOrigin: report.publicOrigin, sourceEdits: downloadHtmlSourceEdits });
    if (result.removed.length === 0) continue;
    route.data = result.html;
    await writeFile(path.join(report.outputDir, route.outputFile), result.html);
    disabled.push(...result.removed);
  }
  return disabled.length === 0 ? report : { ...report, droppedReferences: [...report.droppedReferences, ...disabled].slice(0, MAX_REFERENCES) };
}
