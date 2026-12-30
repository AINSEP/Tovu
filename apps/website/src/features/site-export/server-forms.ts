import { writeFile } from "node:fs/promises";
import path from "node:path";
import { downloadForms } from "@jini-ai/devops/backup/site/static-download-html";
import type { ExportReport } from "@tovu/contracts/export-report";
import { disableStaticServerNavigation } from "#src/platform/html/static-server-navigation";
import { downloadHtmlSourceEdits } from "#src/platform/html/download-html-source-edits";
import { appendDroppedExportReferences } from "#src/platform/html/dropped-export-references";

/** The folder rewrite has already prefixed links. Present the site-relative sign-in path to the
 * shared detector while retaining the original link and its source location in the exported HTML. */
function sourceEditsForExportPage({ basePath, publicOrigin, page }: Pick<ExportReport, "basePath" | "publicOrigin"> & { page: string }, _options = {}) {
  if (!basePath) return downloadHtmlSourceEdits;
  const pageUrl = new URL(basePath + page, publicOrigin ?? "https://static-copy.invalid");
  const signInPath = basePath + "/signin";
  return {
    ...downloadHtmlSourceEdits,
    attribute: (input: Parameters<typeof downloadHtmlSourceEdits.attribute>[0]) => {
      const value = downloadHtmlSourceEdits.attribute(input);
      if (input.node.tagName !== "a" || input.name !== "href" || !value || !URL.canParse(value, pageUrl.href)) return value;
      const target = new URL(value, pageUrl);
      return target.origin === pageUrl.origin && target.pathname === signInPath ? "/signin" : value;
    },
  };
}

/**
 * A folder export has no server behind it, so a form left posting to this site fails on the host it
 * is uploaded to. Disables those forms with the same rewrite the ZIP download uses (which leaves a
 * visible note in the page) and lists each one in the report. Publishing is not routed through here:
 * a publish may install a form receiver, and then the forms must keep posting.
 * Sign-in and newsletter links keep their text and lose their destinations. A sign-in link is listed
 * too, after the forms so the report's cap never drops a form for it.
 * @complexity O(exported HTML bytes).
 */
export async function disableServerForms({ report }: { report: ExportReport }, _options: Record<string, never> = {}): Promise<ExportReport> {
  const disabled: ExportReport["droppedReferences"] = [];
  const signInLinks: ExportReport["droppedReferences"] = [];
  for (const route of report.routes.succeeded.filter(entry => /\.html$/i.test(entry.outputFile))) {
    const page = route.kind === "not-found" ? `/${route.outputFile}` : route.path;
    const result = downloadForms({ html: route.data, page, publicOrigin: report.publicOrigin,
      sourceEdits: sourceEditsForExportPage({ page, basePath: report.basePath, publicOrigin: report.publicOrigin }) });
    // One per page: a header and a footer link are the same finding.
    signInLinks.push(...result.serverLinks.slice(0, 1));
    const navigation = disableStaticServerNavigation({ html: result.html, page, publicOrigin: report.publicOrigin, basePath: report.basePath });
    if (route.data === navigation.html) continue;
    route.data = navigation.html;
    await writeFile(path.join(report.outputDir, route.outputFile), route.data);
    disabled.push(...result.removed, ...navigation.removed);
  }
  return appendDroppedExportReferences({ report, added: [...disabled, ...signInLinks] });
}
