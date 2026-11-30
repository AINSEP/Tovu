/**
 * @file Narrow host binding to `@jini-ai/devops/static-export/failure-summary`.
 *
 * Keep failure inspection separate from the renderer: publishing needs to inspect an existing
 * report without loading the site's theme, database or HTTP rendering graph. This split also
 * removed the historical call-time `require()` of the exporter barrel. Under tsx, mixing that
 * first-party CommonJS load with ESM produced two coverage images for the same source path.
 * Do not restore that workaround or import the exporter here.
 *
 * The implementation and `ExportFailureSummary` type now belong to Jini. This wrapper preserves
 * Tovu's report-argument call shape. Neither `index.ts` nor `site-exporter.ts` re-exports it;
 * `__tests__/index.test.ts` pins only the manifest and exporter bindings.
 */
import { firstExportFailure as firstFailure } from "@jini-ai/devops/static-export/failure-summary";
import type { ExportReport } from "@jini-ai/devops/static-export";
export type { ExportFailureSummary } from "@jini-ai/devops/static-export/failure-summary";
/**
 * Returns the first route failure, then the first asset failure, or `undefined` when both lists
 * are empty. Check both: a rendered page with a missing stylesheet or hero image is incomplete
 * even if no route failed. `identifier` is the route path or asset URL; `count` is the selected
 * collection's size, not the combined failure count.
 * @complexity O(1) — the engine reads the first element and length of each failure collection.
 */
export function firstExportFailure(report: ExportReport) { return firstFailure({ report }, {}); }
