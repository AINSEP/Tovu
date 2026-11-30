/** Tovu's cloud report adapter. Parsing and max-hit union belong to the existing desktop helpers. */
import { existsSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { areaOwns, isProductionSource, readLcovImage, unionLcovImages } from '../../apps/desktop/src/coverage-floors.js';
import type { CoverageArea, LcovImage } from '../../apps/desktop/src/coverage-floors.js';
import { coverageSourceArea, trackedCoverageInventory } from './coverage-report-inventory.js';
import type { InventoryOptions, SourceExclusion } from './coverage-report-inventory.js';
import { coverageEvidenceFiles, SETUP_EVIDENCE_FILES } from './coverage-report-artifacts.mjs';

type Options = Record<string, never>;
interface EvidenceFile { file: string; bytes: number | null }
export interface Shard { id: string; suite: string; outcome: string; text: string; evidence?: EvidenceFile[]; setupEvidence?: EvidenceFile[] }
interface Row { file: string; image?: LcovImage }
const AXES = ['line', 'branch', 'funcs'] as const;
interface ReportInput { shards: Shard[]; repo: string; inventory?: string[]; excluded?: SourceExclusion[] }

/** Runner-relative SF paths need a package prefix; absolute paths stay checkout-relative. */
export function coveragePath({ file, suite, repo }: { file: string; suite: string; repo: string }, _options: Options = {}): string {
  const clean = file.trim().replaceAll('\\', '/');
  if (path.isAbsolute(clean)) return path.relative(repo, clean).split(path.sep).join('/');
  const relative = clean.replace(/^\.\//, '');
  if (relative.startsWith('apps/') || suite === 'root') return relative;
  return `${suite === 'admin' ? 'apps/admin' : 'apps/desktop'}/${relative}`;
}

/** Keep each product's own runner image: Node and Vitest use different line denominators. */
function ownsRecord({ file, suite }: { file: string; suite: string }, _options: Options = {}): boolean {
  if (file.startsWith('../') || file.split('/').includes('node_modules')) return false;
  if (suite === 'admin') return file.startsWith('apps/admin/src/');
  if (suite.startsWith('desktop-')) return file.startsWith('apps/desktop/');
  return !file.startsWith('apps/admin/') && !file.startsWith('apps/desktop/');
}

/** Union by hit identity, never sum shard denominators. Preserve zero-hit include records. */
export function mergeShards({ shards, repo }: { shards: Shard[]; repo: string }, _options: Options = {}): { rows: Row[]; warnings: string[] } {
  const images = new Map<string, LcovImage>(), warnings: string[] = [];
  for (const shard of shards) {
    const blocks = shard.text.replaceAll('\r\n', '\n').split(/^end_of_record\s*$/m);
    if (/^SF:/m.test(blocks.at(-1) ?? '')) warnings.push(`${shard.id}: truncated final LCOV record omitted`);
    for (const record of blocks.slice(0, -1)) {
      const sf = /^SF:(.+)$/m.exec(record);
      if (!sf) continue;
      const file = coveragePath({ file: sf[1]!, suite: shard.suite, repo });
      if (!ownsRecord({ file, suite: shard.suite })) continue;
      const next = readLcovImage({ record }), previous = images.get(file);
      images.set(file, previous ? unionLcovImages({ a: previous, b: next }) : next);
    }
  }
  return { rows: [...images].map(([file, image]) => ({ file, image })), warnings };
}

/** Desktop already uses disk-owned area files as its denominator, including never-loaded files. */
export function desktopInventory({ repo }: { repo: string }, _options: Options = {}): string[] {
  const root = path.join(repo, 'apps/desktop');
  const { areas } = JSON.parse(readFileSync(path.join(root, 'coverage-floors.json'), 'utf8')) as { areas: CoverageArea[] };
  const dirs = [...new Set(areas.flatMap(area => area.dirs ?? []))];
  return [...new Set(dirs.flatMap(dir => globSync(`${dir}/**/*`, { cwd: root })))].filter(file =>
    isProductionSource({ file }) && areas.some(area => areaOwns({ area, file }))).map(file => `apps/desktop/${file}`);
}

/** Missing files have unknown executable counts, not made-up AST coverage or a perfect empty axis. */
function percentages({ row }: { row: Row }, _options: Options = {}): number[] {
  return AXES.map(axis => {
    if (!row.image) return 0;
    const { found, hit } = row.image[axis];
    return found === 0 ? 100 : hit * 100 / found;
  });
}

function escapeCell({ text }: { text: string }, _options: Options = {}): string {
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

/** Compact the same numeric ranges used in the owner's existing per-file Markdown report. */
export function ranges({ positions }: { positions: number[] }, _options: Options = {}): string {
  const values = [...new Set(positions)].sort((a, b) => a - b), result: string[] = [];
  for (let index = 0; index < values.length; index++) {
    const start = values[index]!;
    let end = start;
    while (values[index + 1] === end + 1) end = values[++index]!;
    result.push(start === end ? String(start) : `${start}-${end}`);
  }
  return result.join(',');
}

function gaps({ row }: { row: Row }, _options: Options = {}): string {
  if (!row.image) return 'whole file (no coverage) / unknown / unknown';
  const { line, branch, funcs } = row.image;
  const lines = [...line.entries].filter(([, hit]) => hit === 0).map(([key]) => Number(key));
  const branches = [...branch.entries].filter(([, hit]) => hit === 0).map(([key]) => Number(key.split('#')[0]));
  const functions = [...funcs.entries].filter(([, hit]) => hit === 0).map(([key]) => key);
  return `${ranges({ positions: lines }) || '—'} / ${ranges({ positions: branches }) || '—'} / ${functions.join(',') || '—'}`;
}

function table({ rows }: { rows: Row[] }, _options: Options = {}): string[] {
  return ['path | L% | B% | F% | uncovered (lines / branch lines / fns)', '---|---|---|---|---',
    ...rows.map(row => `${escapeCell({ text: row.file })} | ${percentages({ row }).map(value => value === 100 ? '100.0' : value.toFixed(2)).join(' | ')} | ${escapeCell({ text: gaps({ row }) })}`)];
}

/** An explicit census is authoritative even when empty. Loaded-only rendering is legacy input. */
function reportRows({ shards, repo, inventory }: ReportInput, _optional: Options = {}) {
  const { rows: measured, warnings } = mergeShards({ shards, repo });
  if (inventory === undefined) return { rows: measured, warnings, ignoredCoverage: [] as string[] };
  const images = new Map(measured.map(row => [row.file, row.image]));
  const files = new Set(inventory);
  return { rows: [...files].map(file => ({ file, image: images.get(file) })), warnings,
    ignoredCoverage: measured.filter(row => !files.has(row.file)).map(row => row.file).sort() };
}

/** Missing executable counters stay unknown; zero-hit include records are still measured. */
function inventoryFile({ row }: { row: Row }, _optional: Options = {}) {
  const axis = ({ name }: { name: typeof AXES[number] }, _unused: Options = {}) => {
    if (!row.image) return null;
    const { found, hit } = row.image[name];
    return { found, hit, pct: found === 0 ? 100 : hit * 100 / found };
  };
  return { file: row.file, area: coverageSourceArea({ file: row.file }) ?? 'outside census',
    status: row.image ? 'MEASURED' : 'ABSENT-FROM-LCOV',
    coverage: { line: axis({ name: 'line' }), branch: axis({ name: 'branch' }), funcs: axis({ name: 'funcs' }) },
    uncovered: gaps({ row }) };
}

/** A status file alone does not prove usable coverage, and a truncated record is not coverage. */
function hasCoverage({ text }: { text: string }, _optional: Options = {}): boolean {
  return /^SF:[^\r\n]+\r?\n[\s\S]*?^end_of_record\s*$/m.test(text);
}

function inventoryEvidence({ rows, shards, excluded, ignoredCoverage, warnings }: {
  rows: Row[]; shards: Shard[]; excluded: SourceExclusion[]; ignoredCoverage: string[]; warnings: string[];
}, _optional: Options = {}) {
  const files = [...rows].sort((a, b) => a.file.localeCompare(b.file)).map(row => inventoryFile({ row }));
  const areas = [...new Set(files.map(row => row.area))].sort().map(area => {
    const owned = files.filter(row => row.area === area);
    return { area, files: owned.length, absent: owned.filter(row => row.status === 'ABSENT-FROM-LCOV').length };
  });
  const outcomes = shards.map(({ id, suite, outcome, text, evidence = [], setupEvidence = [] }) =>
    ({ id, suite, outcome, coverageAvailable: hasCoverage({ text }), evidence, setupEvidence }));
  return { complete: outcomes.length > 0 && warnings.length === 0 && outcomes.every(row => row.outcome === 'success' && row.coverageAvailable),
    files, areas, excluded, ignoredCoverage, warnings, shards: outcomes };
}

function censusNotes({ excluded, ignoredCoverage }: { excluded: SourceExclusion[]; ignoredCoverage: string[] }, _optional: Options = {}): string[] {
  return ['', '## Tracked source exclusions', '', 'path | reason', '---|---',
    ...excluded.map(row => `${escapeCell({ text: row.file })} | ${escapeCell({ text: row.reason })}`),
    '', '## LCOV paths outside the census', '', ...ignoredCoverage.map(text => `- ${escapeCell({ text })}`), ''];
}

/** Presence is an evidence index, never a diagnosis or a claim that a reporter completed. */
function failureEvidence({ shards }: { shards: Shard[] }, _optional: Options = {}): string[] {
  return ['', '## Failure evidence', '',
    'Failures remain unresolved until the retained diagnostics support product bug, fixture drift or environment failure classification. File presence and exit status do not establish blame. Paths refer to the separately retained raw artifact directories; 0 bytes means present but empty.', '',
    'shard | outcome | raw artifact path | size', '---|---|---|---',
    ...shards.flatMap(shard => [...(shard.evidence ?? []), ...(shard.setupEvidence ?? [])].map(row =>
      `${escapeCell({ text: shard.id })} | ${escapeCell({ text: shard.outcome })} | ${escapeCell({ text: row.file })} | ${row.bytes === null ? 'missing' : `${row.bytes} bytes`}`)), ''];
}

/** Exact percentages decide membership; display rounding must not hide a remaining gap. */
export function renderCoverageReport({ shards, repo, inventory, excluded = [] }: ReportInput, _options: Options = {}) {
  const { rows, warnings, ignoredCoverage } = reportRows({ shards, repo, inventory });
  const evidence = inventoryEvidence({ rows, shards, excluded, ignoredCoverage, warnings });
  const below = rows.filter(row => percentages({ row }).some(value => value < 100));
  const under99 = rows.filter(row => percentages({ row }).some(value => value < 99));
  const failed = shards.filter(shard => shard.outcome === 'failure').length;
  const unavailable = evidence.shards.filter(shard => !['success', 'failure'].includes(shard.outcome) || !shard.coverageAvailable).length;
  const header = ['# Tovu per-file cloud coverage', '',
    `Files at 100/100/100: **${rows.length - below.length}/${rows.length}**. Files below 99% on any axis: **${under99.length}**.`, '',
    `**${failed} shards had failing tests**. ${unavailable} shards unavailable, skipped, or missing coverage (of ${shards.length} expected).`, '',
    'Partial/red runs are informative lower bounds. Missing coverage is not evidence of passing tests.', '',
    inventory === undefined ? 'Legacy loaded-record view; no tracked-source census was supplied.' : 'The tracked-source census owns the denominator across website, admin, desktop, site-chat, contracts, SDK, tooling and bundled content.', '',
    'Absent LCOV files display 0% as unresolved gaps; executable counters are unknown (null in JSON). Zero-hit include records remain measured. Type-only files and barrels need individual exception review. Non-LCOV tooling is listed under exclusions and still needs its own measurement.', '',
    `Shard evidence complete: **${evidence.complete ? 'yes' : 'no'}**. This describes runner artifacts, not full coverage or failure triage.`, '',
    'Node counts comments/blanks; Vitest uses a different denominator. Compare each file with its own runner. tsx indices may differ from source lines; branch lines are instrumented indices. Union reuses desktop hit identities (functions by name/ordinal, branches by line/ordinal); different instrumentation layouts may not correspond.', '',
    ...warnings.map(warning => `- ${warning}`), '', ...failureEvidence({ shards })];
  const worst = [...below].sort((a, b) => Math.min(...percentages({ row: a })) - Math.min(...percentages({ row: b })) || a.file.localeCompare(b.file)).slice(0, 40);
  return { markdown: [...header, ...table({ rows: below.sort((a, b) => a.file.localeCompare(b.file)) }),
    ...censusNotes({ excluded, ignoredCoverage })].join('\n'),
    summary: [...header, 'Worst 40 files (lowest axis first):', '', ...table({ rows: worst }), ''].join('\n'), inventory: evidence };
}

/** Fixed filenames avoid scanning artifacts or interpreting untrusted runner log contents. */
function readEvidence({ root, id, names }: { root: string; id: string; names: readonly string[] }, _optional: Options = {}): EvidenceFile[] {
  return names.map(name => {
    const stat = statSync(path.join(root, name), { throwIfNoEntry: false });
    return { file: `raw-coverage-${id}/${name}`, bytes: stat?.isFile() ? stat.size : null };
  });
}

/** Expected identities make missing/failed setup artifacts visible, even when no tests started. */
export function readShards({ directory, layout }: { directory: string; layout: string }, _options: Options = {}): Shard[] {
  return layout.split(',').flatMap(entry => {
    const [suite, count] = entry.split(':');
    if (!suite || !/^\d+$/.test(count ?? '')) throw new Error(`Invalid shard layout: ${entry}`);
    return Array.from({ length: Number(count) }, (_, index) => {
      const id = `${suite}-${index + 1}`, root = path.join(directory, `raw-coverage-${id}`);
      const read = ({ name }: { name: string }, _optional: Options = {}) =>
        existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8') : '';
      return { id, suite, outcome: read({ name: 'status.txt' }).trim() || 'missing', text: read({ name: 'lcov.info' }),
        evidence: readEvidence({ root, id, names: coverageEvidenceFiles({ suite }) }),
        setupEvidence: readEvidence({ root, id, names: SETUP_EVIDENCE_FILES }) };
    });
  });
}

/** No test outcome changes this report's exit status; infrastructure errors still surface. */
export function writeCoverageReport({ directory, layout, out, repo }: { directory: string; layout: string; out: string; repo: string }, options: InventoryOptions = {}): void {
  const shards = readShards({ directory, layout });
  const { files, excluded } = trackedCoverageInventory({ repo }, options);
  const { markdown, summary, inventory } = renderCoverageReport({ shards, repo, inventory: files, excluded });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'coverage-report.md'), markdown);
  writeFileSync(path.join(out, 'coverage-summary.md'), summary);
  writeFileSync(path.join(out, 'coverage-inventory.json'), JSON.stringify(inventory, null, 2) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { flag: 'a' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [directory, layout, out] = process.argv.slice(2);
  if (!directory || !layout || !out) throw new Error('Usage: coverage-report.ts <artifact-dir> <suite:count,...> <out>');
  writeCoverageReport({ directory, layout, out, repo: process.cwd() });
}
