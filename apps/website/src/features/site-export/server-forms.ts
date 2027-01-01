import { writeFileAtomicAsync } from "@jini-ai/platform/fs";
import path from "node:path";
import type { ExportReport } from "@tovu/contracts/export-report";
import { disabledServerRoutes, rewriteStaticServerActions } from "#src/platform/html/static-server-actions";
import { appendDroppedExportReferences } from "#src/platform/html/dropped-export-references";
import { exportedHtmlPaths } from "#src/platform/html/static-page-paths";

/**
 * A folder export has no server behind it, so a form left posting to this site fails on the host it
 * is uploaded to. Disables those forms with the same rewrite the ZIP download uses (which leaves a
 * visible note in the page) and lists each one in the report. Publishing is not routed through here:
 * a publish may install a form receiver, and then the forms must keep posting. A sign-in link stays in the
 * page but is listed too, after the forms so the report's cap never drops a form for it.
 * Rewrite the HTML on disk as well as in the report. A publish applies the shared rewrite with the
 * receiver option instead.
 * @complexity O(exported HTML bytes).
 */
export async function disableServerForms({ report }: { report: ExportReport }, _options: Record<string, never> = {}): Promise<ExportReport> {
  const disabled: ExportReport["droppedReferences"] = [];
  const exportedPages = exportedHtmlPaths({ routes: report.routes.succeeded });
  // A failed write must leave the original HTML available to regenerate every warning on retry.
  const succeeded: ExportReport["routes"]["succeeded"] = [];
  for (const route of report.routes.succeeded) {
    const result = rewriteStaticServerActions({ route, report }, { exportedPages });
    succeeded.push(result.route);
    if (route === result.route) continue;
    await writeFileAtomicAsync({ filePath: path.join(report.outputDir, route.outputFile), content: result.route.data });
    disabled.push(...result.removed);
  }
  const formsFirst = [...disabled].sort((a, b) => Number(a.attribute !== "action") - Number(b.attribute !== "action"));
  const withReferences = appendDroppedExportReferences({ report: { ...report, routes: { ...report.routes, succeeded } }, added: formsFirst });
  if (disabled.length === 0) return withReferences;
  return { ...withReferences, warnings: [...(report.warnings ?? []), {
    code: "STATIC_HOST_SERVER_ROUTES", message: "These routes need a server and are disabled in this export.",
    paths: disabledServerRoutes({ references: disabled }),
  }] };
}
