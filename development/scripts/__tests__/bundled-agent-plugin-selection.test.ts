/**
 * Plugins plan v2 §3.4 (D0a): the composed bundled id set is pinned, so a typo in the selection or a
 * package that does not resolve fails in CI instead of silently seeding nothing at boot. Reads the real
 * selection and installed packages; needs no composition step and no npm.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, HOST_SOON_AGENT_PLUGINS, RETIRED_BUNDLED_AGENT_PLUGINS, RETIRED_PLUGIN_REPLACEMENTS, SELECTED_AGENT_PLUGIN_PACKAGES,
} from '../../../apps/website/src/features/agent-plugins/bundled-catalog.ts';
import { agentPluginSourceDir } from '../../test-support/agent-plugin-source.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Every plugin id Tovu ships: Tovu's own `content/agent-plugins` plus `SELECTED_AGENT_PLUGIN_PACKAGES`.
 * Each cutover edits this list in the same commit as its selection rows and deletions. Since the
 * plugins wave (11-02) only how-tovu-works and tovu-theme stay in content; every other id, the
 * charts-recharts face and slide-design included, comes from `@jini-ai/agent-plugins/<id>`.
 */
// The inventory also includes site-specific additions made after that package split.
const EXPECTED_BUNDLED_AGENT_PLUGIN_IDS = [
  'calendly', 'charts-recharts', 'citation-review', 'cloudflare', 'commerce', 'composio', 'crawler-review', 'fly', 'github', 'github-pages', 'google-forms', 'google-login', 'google-workspace',
  'higgsfield-media', 'how-tovu-works', 'indexnow', 'jev', 'kuinetic', 'meilisearch', 'netlify', 'opentelemetry', 'page-freshness', 'posthog',
  'railway', 'render', 'resend', 's3-compatible', 'sentry', 'shadcn-ui', 'site-compliance', 'site-import', 'slide-design', 'software-engineering', 'stripe', 'supabase',
  'tovu-theme', 'ui-ux-design', 'vercel', 'wordpress',
];

function contentPluginIds(): string[] {
  const root = path.join(REPO_ROOT, 'content/agent-plugins');
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'plugin.json')))
    .map(entry => entry.name);
}

test('the composed bundled id set is pinned, and no id ships from both content and a package', () => {
  const contentIds = contentPluginIds();
  assert.deepEqual(contentIds.filter(id => SELECTED_AGENT_PLUGIN_PACKAGES.has(id)), []);
  assert.deepEqual([...contentIds, ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()].sort(), EXPECTED_BUNDLED_AGENT_PLUGIN_IDS);
});

test('every selected package resolves to a payload whose plugin.json names its selection key', () => {
  for (const [pluginId, packageName] of SELECTED_AGENT_PLUGIN_PACKAGES) {
    const sourceDir = agentPluginSourceDir({ pluginId });
    const manifest = JSON.parse(fs.readFileSync(path.join(sourceDir, 'plugin.json'), 'utf8')) as { name?: unknown };
    assert.equal(manifest.name, pluginId, `${packageName} declares '${String(manifest.name)}'`);
  }
});

test('the source helper reads a selected plugin from its package payload and any other id from content', t => {
  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'tovu-agent-plugin-source-')));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const packageRoot = path.join(repoRoot, 'node_modules/@jini-ai/agent-plugins');
  fs.mkdirSync(path.join(packageRoot, 'jev'), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({ name: '@jini-ai/agent-plugins', exports: { './jev': './jev/plugin.json', './jev/*': './jev/*' } }));
  fs.writeFileSync(path.join(packageRoot, 'jev/plugin.json'), JSON.stringify({ name: 'jev' }));
  const selection = new Map([['jev', '@jini-ai/agent-plugins/jev'], ['gone', '@jini-ai/agent-plugins/gone']]);
  assert.equal(agentPluginSourceDir({ pluginId: 'jev' }, { selection, repoRoot }), path.join(packageRoot, 'jev'));
  assert.equal(agentPluginSourceDir({ pluginId: 'tovu-theme' }, { selection, repoRoot }), path.join(repoRoot, 'content/agent-plugins/tovu-theme'));
  assert.throws(() => agentPluginSourceDir({ pluginId: 'gone' }, { selection, repoRoot }), /gone\/plugin\.json/);
});

test('the selection file yields the same enabled, soon and retired sets and package names', () => {
  assert.deepEqual([...BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED].sort(), ['citation-review', 'crawler-review', 'github', 'how-tovu-works', 'indexnow', 'kuinetic', 'page-freshness', 'site-import', 'tovu-theme', 'ui-ux-design']);
  assert.deepEqual([...HOST_SOON_AGENT_PLUGINS].sort(), ['google-forms', 'opentelemetry', 'posthog', 'sentry', 'stripe']);
  assert.deepEqual(Object.fromEntries(RETIRED_BUNDLED_AGENT_PLUGINS), {
    'tovu-deploy-fly': 'fly',
    deploy: ['fly', 'render', 'railway', 'vercel', 'netlify', 'cloudflare', 'github-pages', 's3-compatible'],
    'cloudflare-pages': 'cloudflare',
    'create-tovu-theme': 'tovu-theme',
    'tovuize-site': 'tovu-theme',
    formspree: [],
  });
  assert.deepEqual(Object.fromEntries(RETIRED_PLUGIN_REPLACEMENTS), { deploy: 'fly', 'cloudflare-pages': 'cloudflare' });
  for (const [pluginId, packageName] of SELECTED_AGENT_PLUGIN_PACKAGES) assert.equal(packageName, `@jini-ai/agent-plugins/${pluginId}`);
});
