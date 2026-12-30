import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ExportReport } from "@tovu/contracts/export-report";
import { disabledServerRoutes, rewriteStaticServerActions } from "#src/platform/html/static-server-actions";
import { appendDroppedExportReferences } from "#src/platform/html/dropped-export-references";
import { exportedHtmlPaths } from "#src/platform/html/static-page-paths";

/**
 * A folder export has no server behind it, so a form left posting to this site fails on the host it
 * is uploaded to. Rewrite the HTML on disk as well as in the report. A publish may install a
 * form receiver and applies the shared rewrite with that option instead.
 * @complexity O(exported HTML bytes).
 */
export async function disableServerForms({ report }: { report: ExportReport }, _options: Record<string, never> = {}): Promise<ExportReport> {
  const disabled: ExportReport["droppedReferences"] = [];
  const exportedPages = exportedHtmlPaths({ routes: report.routes.succeeded });
  for (const route of report.routes.succeeded) {
    const result = rewriteStaticServerActions({ route, report }, { exportedPages });
    if (route === result.route) continue;
    route.data = result.route.data;
    await writeFile(path.join(report.outputDir, route.outputFile), route.data);
    disabled.push(...result.removed);
  }
  const withReferences = appendDroppedExportReferences({ report, added: disabled });
  if (disabled.length === 0) return withReferences;
  return { ...withReferences, warnings: [...(report.warnings ?? []), {
    code: "STATIC_HOST_SERVER_ROUTES", message: "These routes need a server and are disabled in this export.",
    paths: disabledServerRoutes({ references: disabled }),
  }] };
}
