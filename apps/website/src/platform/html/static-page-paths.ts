import type { ExportReport } from "@tovu/contracts/export-report";

type Page = ExportReport["routes"]["succeeded"][number];

function pagePath({ pathname }: { pathname: string }, _optional = {}): string {
  return pathname.replace(/\/$/, "") || "/";
}

/** Use the files this export wrote, including the directory aliases of index pages. */
export function exportedHtmlPaths({ routes }: { routes: readonly Page[] }, _optional = {}): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const route of routes) {
    if (!/\.html$/i.test(route.outputFile) && !/^text\/html\b/i.test(route.contentType ?? "")) continue;
    const file = `/${route.outputFile}`;
    paths.add(file);
    if (file.endsWith("/index.html")) paths.add(pagePath({ pathname: file.slice(0, -"/index.html".length) }));
    if (route.kind !== "not-found") paths.add(pagePath({ pathname: route.path }));
  }
  return paths;
}

export function isExportedHtmlPath({ pathname, exportedPages }: { pathname: string; exportedPages: ReadonlySet<string> }, _optional = {}): boolean {
  return exportedPages.has(pagePath({ pathname }));
}
