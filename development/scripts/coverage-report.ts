/** Tovu's cloud report adapter. Parsing and max-hit union belong to the existing desktop helpers. */
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { areaOwns, isProductionSource, readLcovImage, unionLcovImages } from '../../apps/desktop/src/coverage-floors.js';
import type { CoverageArea, LcovImage } from '../../apps/desktop/src/coverage-floors.js';

type Options = Record<string, never>;
export interface Shard { id: string; suite: string; outcome: string; text: string }
interface Row { file: string; image?: LcovImage }
const AXES = ['line', 'branch', 'funcs'] as const;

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

/** Exact percentages decide membership; display rounding must not hide a remaining gap. */
export function renderCoverageReport({ shards, repo, inventory = [] }: { shards: Shard[]; repo: string; inventory?: string[] }, _options: Options = {}): { markdown: string; summary: string } {
  const { rows, warnings } = mergeShards({ shards, repo });
  const known = new Set(rows.map(row => row.file));
  rows.push(...inventory.filter(file => !known.has(file)).map(file => ({ file })));
  const below = rows.filter(row => percentages({ row }).some(value => value < 100));
  const under99 = rows.filter(row => percentages({ row }).some(value => value < 99));
  const failed = shards.filter(shard => shard.outcome === 'failure').length;
  const unavailable = shards.filter(shard => !['success', 'failure'].includes(shard.outcome) || !shard.text.trim()).length;
  const header = ['# Tovu per-file cloud coverage', '',
    `Files at 100/100/100: **${rows.length - below.length}/${rows.length}**. Files below 99% on any axis: **${under99.length}**.`, '',
    `**${failed} shards had failing tests**. ${unavailable} shards unavailable, skipped, or missing coverage (of ${shards.length} expected).`, '',
    'Partial/red runs are informative lower bounds. Missing coverage is not evidence of passing tests.', '',
    'Admin retains Vitest coverage.include zero-hit files. Desktop includes every disk-owned coverage area file; never-loaded counts are unknown. Root follows npm test:cov filtering (loaded files only).', '',
    'Node counts comments/blanks; Vitest uses a different denominator. Compare each file with its own runner. tsx indices may differ from source lines; branch lines are instrumented indices. Union reuses desktop hit identities (functions by name/ordinal, branches by line/ordinal); different instrumentation layouts may not correspond.', '',
    ...warnings.map(warning => `- ${warning}`), ''];
  const worst = [...below].sort((a, b) => Math.min(...percentages({ row: a })) - Math.min(...percentages({ row: b })) || a.file.localeCompare(b.file)).slice(0, 40);
  return { markdown: [...header, ...table({ rows: below.sort((a, b) => a.file.localeCompare(b.file)) }), ''].join('\n'),
    summary: [...header, 'Worst 40 files (lowest axis first):', '', ...table({ rows: worst }), ''].join('\n') };
}

/** Expected identities make missing/failed setup artifacts visible, even when no tests started. */
export function readShards({ directory, layout }: { directory: string; layout: string }, _options: Options = {}): Shard[] {
  return layout.split(',').flatMap(entry => {
    const [suite, count] = entry.split(':');
    if (!suite || !/^[1-9]\d*$/.test(count ?? '')) throw new Error(`Invalid shard layout: ${entry}`);
    return Array.from({ length: Number(count) }, (_, index) => {
      const id = `${suite}-${index + 1}`, root = path.join(directory, `raw-coverage-${id}`);
      const read = ({ name }: { name: string }, _optional: Options = {}) =>
        existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8') : '';
      return { id, suite, outcome: read({ name: 'status.txt' }).trim() || 'missing', text: read({ name: 'lcov.info' }) };
    });
  });
}

/** No test outcome changes this report's exit status; infrastructure errors still surface. */

// A shard that did not finish is such an error, and a failed suite counts as one: the CLI exits 1 for it.
/** Keep diagnostics even on red runs, then tell the CLI whether every shard finished. */
export function writeCoverageReport({ directory, layout, out, repo }: { directory: string; layout: string; out: string; repo: string }, _options: Options = {}): boolean {
  const shards = readShards({ directory, layout });
  const { markdown, summary } = renderCoverageReport({ shards, repo, inventory: desktopInventory({ repo }) });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'coverage-report.md'), markdown);
  writeFileSync(path.join(out, 'coverage-summary.md'), summary);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { flag: 'a' });
  return shards.every(({ outcome, text }) => outcome === 'success'
    && /^SF:.+/m.test(text) && /^DA:\d+,/m.test(text) && /(?:^|\n)end_of_record\s*$/.test(text));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [directory, layout, out] = process.argv.slice(2);
  if (!directory || !layout || !out) throw new Error('Usage: coverage-report.ts <artifact-dir> <suite:count,...> <out>');
  if (!writeCoverageReport({ directory, layout, out, repo: process.cwd() })) process.exitCode = 1;
}
