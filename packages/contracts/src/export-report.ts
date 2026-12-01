/** @file The static export report as Tovu extends it: the exporter writes it; packagers and publishers read it. */
import type { ExportReport as BaseExportReport } from "@jini-ai/devops/static-export";
import type { ExportSiteRouteDeps } from "@jini-ai/devops/static-export/site/site-exporter";

export interface ThemePreviewExportSize extends ReturnType<ExportSiteRouteDeps["themePreviewExportSize"]> {}

export interface ExportReport extends BaseExportReport {
  /** Static pages were rendered before cookie preferences became available. */
  consentWarning?: string;
  /** Public registry evidence used for this copy; absent when identity/discovery falls back. */
  publicOrigin?: string;
  /** Configured page multiplier and measured HTML byte multiplier; assets are crawled/deduplicated. */
  themePreview?: ThemePreviewExportSize;
}
