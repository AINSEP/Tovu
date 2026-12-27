import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createAutomaticAgentPluginUse, parseAgentPluginManifest } from '@jini-ai/agent-plugins/lifecycle';
import { rankInstalledAgentPlugins, type AgentPluginSearchCandidate } from '../../lifecycle.js';
import { formatPluginToolPointer } from '../../bundled-catalog.js';
import { composedBundledSourceRoot, type DisposableSourceRoot } from '../fixtures/bundled-source-root.js';

// The shipped set as the build composes it: Tovu's own plugins plus the selected packages (D-W1).
let bundle: DisposableSourceRoot;
before(async () => { bundle = await composedBundledSourceRoot(); });
after(() => bundle.dispose());

// Read every shipped manifest: hand-picked synthetic metadata missed the shared site/deploy words.
async function bundledCandidates(): Promise<AgentPluginSearchCandidate[]> {
  const bundledRoot = bundle.root;
  const entries = await readdir(bundledRoot, { withFileTypes: true });
  // Deleted packages can leave empty folders behind on disk (git does not track them).
  const packages = entries.filter(entry => entry.isDirectory() && existsSync(path.join(bundledRoot, entry.name, 'plugin.json')));
  return Promise.all(packages.map(async entry => {
    const parsed = parseAgentPluginManifest({ value: JSON.parse(await readFile(path.join(bundledRoot, entry.name, 'plugin.json'), 'utf8')) });
    assert.ok(parsed.ok, `Invalid bundled manifest: ${entry.name}`);
    const manifest = parsed.manifest;
    return { pluginId: manifest.name, id: manifest.id, provides: manifest.provides,
      description: manifest.description, keywords: manifest.keywords ?? [],
      enabled: true, skills: [], mcpServerIds: [] };
  }));
}

for (const [query, expected] of [
  ['Design a new theme for this site', ['tovu-theme', 'ui-ux-design']],
  ["Design a new theme for this site — just tell me which plugins you'd load, don't change anything.", ['tovu-theme', 'ui-ux-design']],
  ['Deploy this site to Vercel', ['vercel']],
  // d6b319cea added dedicated WordPress guidance alongside the import owner.
  ['Import my old WordPress site', ['site-import', 'wordpress']],
  ["what's 2+2", []],
  ['Design a theme inspired by Vercel', ['tovu-theme', 'ui-ux-design']],
] as const) {
  test(`Auto suggests only relevant bundled plugins: ${query}`, async () => {
    const candidates = await bundledCandidates();
    const rank = ({ query, candidates, limit }: { query: string; candidates: readonly AgentPluginSearchCandidate[]; limit: number }) =>
      rankInstalledAgentPlugins({ query, candidates, limit }, { automatic: true });
    const ranked = rank({ query, candidates, limit: 12 }).map(plugin => plugin.pluginId);
    assert.deepEqual([...ranked].sort(), [...expected].sort());
    const loaded: string[] = [];
    const controller = createAutomaticAgentPluginUse({ mode: 'auto', ports: {
      formatPluginToolPointer,
      list: async () => candidates, rank,
      resolve: async ({ pluginId }) => { loaded.push(pluginId); return { ok: true, promptPrefix: `Guidance: ${pluginId}` }; },
      ask: async () => { throw new Error('Auto must not ask'); },
      saveAuto: async () => {}, publish: async () => {},
    } });
    // Auto delivers the top match, its companions and up to three more relevant plugins in full (24 KB budget), and discloses the rest in a note.
    // Jini lists every enabled plugin it did not load, in id order: a full `- name (id): why` row (then its `Use for:` and `Load:` lines)
    // until the rows reach 8 KB, then the rest by id on one `Also enabled` line, so none drops out of reach (Jini 0.7.49).
    const note = await controller.prepare({ query });
    const rowIds = [...note.matchAll(/^- .+ \(([^()\s]+)\): /gm)].map(match => match[1] ?? '');
    const idOnly = (/^Also enabled \(load by id the same way\): (.+)$/m.exec(note)?.[1] ?? '').split(', ').filter(Boolean);
    const notLoaded = candidates.map(plugin => plugin.pluginId).filter(id => !ranked.includes(id)).sort();
    assert.deepEqual([...rowIds, ...idOnly].sort(), notLoaded);
    // The id-only plugins are exactly the ones that sort after the last full row.
    if (idOnly.length) assert.ok(rowIds.length > 0 && rowIds[rowIds.length - 1]!.localeCompare(idOnly[0]!) < 0, 'id-only plugins follow the full rows');
    assert.deepEqual(loaded, ranked);
  });
}
