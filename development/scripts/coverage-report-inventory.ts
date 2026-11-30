/** Tovu's report census: path ownership belongs here, not in the shared LCOV parser. */
import { execFileSync } from 'node:child_process';

type Options = Record<string, never>;
const SCOPES = [
  { area: 'website', roots: ['apps/website/src'] },
  { area: 'admin', roots: ['apps/admin/src'] },
  { area: 'desktop', roots: ['apps/desktop/src', 'apps/desktop/bin'] },
  { area: 'site-chat', roots: ['apps/site-chat/src'] },
  { area: 'contracts', roots: ['packages/contracts/src'] },
  { area: 'sdk', roots: ['packages/sdk/src'] },
  { area: 'tooling', roots: ['development/scripts', 'development/eslint-rules', 'scripts'] },
  { area: 'bundled-content', roots: ['content/agent-plugins', 'content/agent-plugin-overlays'] },
];
export interface SourceExclusion { file: string; reason: string }
export interface TrackedInventory { files: string[]; excluded: SourceExclusion[] }
interface DiscoveryInput { repo: string; roots: readonly string[] }
export interface InventoryOptions { listTrackedFiles?: (input: DiscoveryInput) => string[] }

/** Segment boundaries prevent a future sibling such as src-copy from entering the census. */
export function coverageSourceArea({ file }: { file: string }, _optional: Options = {}): string | undefined {
  return SCOPES.find(scope => scope.roots.some(root => file.startsWith(`${root}/`)))?.area;
}

/** Git owns membership, not disk globs or LCOV. Discovery errors must not shrink the denominator. */
function listGitSources({ repo, roots }: DiscoveryInput, _optional: Options = {}): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', ...roots], {
    cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }).split('\0').filter(Boolean);
}

/** Keep executable generated files and barrels: filename guesses cannot establish exceptions. */
function excludedReason({ file }: { file: string }, _optional: Options = {}): string | undefined {
  if (/(^|\/)(node_modules|dist|dist-electron|build|out|coverage|\.next|\.cache)(\/|$)/.test(file)) return 'dependency or build output';
  if (/(^|\/)vendor(\/|$)/.test(file)) return 'vendor source';
  if (/\.d\.[cm]?ts$/.test(file)) return 'type declaration';
  if (/(^|\/)(__tests__|__fixtures__|__mocks__|__measurements__|fixtures|test-fixtures|testdata|e2e)(\/|$)/.test(file)) return 'test or fixture';
  if (/\.(?:test|spec|fixture|typecheck)\.|\.test-helper(?:\.|$)/.test(file)) return 'test or fixture';
  if (/\.(?:py|sh|bash)$/.test(file)) return 'requires a non-LCOV runner';
  return undefined;
}

/** Return every candidate or its explicit exclusion; read no source and run no test commands. */
export function trackedCoverageInventory({ repo }: { repo: string }, { listTrackedFiles = listGitSources }: InventoryOptions = {}): TrackedInventory {
  const roots = SCOPES.flatMap(scope => scope.roots);
  const tracked = [...new Set(listTrackedFiles({ repo, roots }))].sort();
  const files: string[] = [], excluded: SourceExclusion[] = [];
  for (const file of tracked) {
    if (!coverageSourceArea({ file }) || !/\.(?:[cm]?[jt]sx?|py|sh|bash)$/.test(file)) continue;
    const reason = excludedReason({ file });
    if (reason) excluded.push({ file, reason });
    else files.push(file);
  }
  return { files, excluded: excluded.sort((a, b) => a.file.localeCompare(b.file)) };
}
