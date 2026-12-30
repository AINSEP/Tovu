import { readdirSync } from 'node:fs';
import path from 'node:path';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createRequire } from 'node:module';
import { classifyBundledPluginFile } from '@jini-ai/agent-plugins/lifecycle';
import { createBundledExportFilePolicy as createPolicy, type BundledExportFilePolicy } from '@jini-ai/devops/backup/site/bundled-export-file-policy';

/** Read the same product-owned directories that seed the site. Missing bundles fall back to scanning. */
function shippedDirectories({ sourceRoot }: { sourceRoot: string }, _optional = {}): ReadonlyMap<string, string> {
  const entries = orFallbackSync({ work: () => readdirSync(sourceRoot, { withFileTypes: true }), fallback: [], step: "Read shipped plugin directories for export" });
  return new Map(entries.filter(entry => entry.isDirectory()).map(entry => [entry.name, path.join(sourceRoot, entry.name)]));
}

/**
 * Host binding: Tovu's selected npm subpaths, its module resolution and Jini's byte comparison.
 * The selection (`selection`, plugin id -> package) is injected by the host composition root.
 * @returns An export-local policy; no inventory, persistent cache, network or content mutation.
 *
 * Compare against the seeded product bundle and the selected npm originals. Build projections and
 * repository plugins only exist in the former. Edited, missing and custom files still scan.
 * @example const policy = createBundledExportFilePolicy({ selection, sourceRoot }); await policy({ path, bytes });
 */
export function createBundledExportFilePolicy({ selection, sourceRoot }: { selection: ReadonlyMap<string, string>; sourceRoot?: string }, optional: {
  resolve?: (specifier: string) => string; readFile?: (filename: string) => Promise<Uint8Array>;
} = {}): BundledExportFilePolicy {
  const reader = optional.readFile ? { readFile: optional.readFile } : {};
  const npm = createPolicy({ selection, resolve: optional.resolve ?? createRequire(import.meta.url).resolve, classifyBundledPluginFile }, reader);
  if (!sourceRoot) return npm;
  const shipped = createPolicy({ selection: shippedDirectories({ sourceRoot }), resolve: filename => filename, classifyBundledPluginFile }, reader);
  return async input => await shipped(input) === "skip" ? "skip" : npm(input);
}
