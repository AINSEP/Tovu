import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { createTovuAgentPluginLifecycle } from '#src/features/agent-plugins/lifecycle';
import { resolveAgentPluginLayout } from '#src/features/agent-plugins/layout';
import { agentPluginActivations } from '#src/features/agent-plugins/activation-effects';
import { forceRemove } from '#src/features/agent-plugins/__tests__/fixtures/force-remove';
import { discoverAllBuiltInThemes } from '#src/features/theme/theme-discovery';
import { createSiteCookieConsentDeps } from '#src/server/runtime/composition/site-cookie-consent';
import { registerThemeStaticAssets } from '../../theme-static-assets.js';
import { AUTOMATIC, consentRuntimeFixture } from './consent-runtime.fixture.js';

const PLUGIN_ID = 'consent-fixture';
const THEME_ID = 'consent-fixture';
export const THEME_SCRIPT = `/theme-assets/${THEME_ID}/js/functional.js`;
export const PLUGIN_SCRIPT = '/assets/installed-plugin.js';

/** Effect scripts record their URL; the manifests, discovery, trust and activation are real. */
function effect({ src }: { src: string }, _optional = {}): string {
  return `(window.consentExecutions ??= []).push(${JSON.stringify(src)});`;
}

async function writeTheme({ root }: { root: string }, _optional = {}) {
  const themeRoot = path.join(root, 'themes', 'static');
  const dir = path.join(themeRoot, THEME_ID);
  await mkdir(path.join(dir, 'pages'), { recursive: true });
  await mkdir(path.join(dir, 'js'));
  await writeFile(path.join(dir, 'theme.json'), JSON.stringify({ id: THEME_ID, name: 'Consent fixture',
    version: '0.1.0', tier: 'static', scripts: [
      { src: AUTOMATIC[0] }, { src: AUTOMATIC[1], consent: ['necessary'] },
      { src: './js/functional.js', consent: ['functional'] },
    ] }));
  await writeFile(path.join(dir, 'tokens.json'), '{}');
  await writeFile(path.join(dir, 'js/functional.js'), effect({ src: THEME_SCRIPT }));
  await writeFile(path.join(dir, 'pages/index.html'), '<!doctype html><html><head><title>Authored consent proof</title>' +
    '<script src="/_consent/load.js" defer data-jini-consent-loader></script></head><body><main>Authored page</main></body></html>');
  const themes = discoverAllBuiltInThemes({ dir: path.join(root, 'themes'), source: 'site' });
  assert.equal(themes.length, 1);
  const theme = themes[0]!;
  assert.equal(theme.status, 'valid', theme.errors.join('\n'));
  assert.deepEqual(theme.manifest.scripts?.map(script => script.src), [...AUTOMATIC, THEME_SCRIPT]);
  return { themeRoot, themes, theme };
}

async function seedPlugin({ root }: { root: string }, _optional = {}) {
  const sourceRoot = path.join(root, 'sources');
  const source = path.join(sourceRoot, PLUGIN_ID);
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'plugin.json'), JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: PLUGIN_ID, version: '0.1.0',
  }));
  await writeFile(path.join(source, 'jini-consent.json'), JSON.stringify({ schemaVersion: 2,
    contributions: [{ kind: 'declared-scripts', id: 'analytics', scripts: [{ src: PLUGIN_SCRIPT, consent: ['analytics'] }] }],
  }));
  const layout = resolveAgentPluginLayout({ siteDir: path.join(root, 'site') }, { env: {} });
  const lifecycle = createTovuAgentPluginLifecycle({ layout }, { bundledSourceRoot: sourceRoot });
  await lifecycle.seedBundledAgentPlugins({ layout, workspaceId: 'ws', sourceRoot });
  const workspaceRoot = layout.forWorkspace({ workspaceId: 'ws' }).root;
  const setPluginEnabled = ({ enabled }: { enabled: boolean }, _options = {}) =>
    lifecycle.setAgentPluginEnabled({ workspaceId: 'ws', pluginId: PLUGIN_ID, enabled, actor: 'owner' });
  await setPluginEnabled({ enabled: false });
  const pluginEnabled = async (_required: Record<string, never>, _options = {}) => {
    const row = (await agentPluginActivations.readAgentPluginActivations({ workspaceRoot })).plugins[PLUGIN_ID];
    assert.ok(row, 'seeding and activation must persist a real plugin record');
    return row.enabled;
  };
  return { lifecycle, setPluginEnabled, pluginEnabled };
}

/** The authored page uses Tovu's real loader, active-theme resolver and disk asset middleware. */
export async function manifestConsentFixture({ t }: { t: TestContext }, _optional = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-consent-manifests-'));
  t.after(() => forceRemove(root));
  const theme = await writeTheme({ root });
  const plugin = await seedPlugin({ root });
  let now = 0;
  const consent = createSiteCookieConsentDeps({ workspaceId: 'ws', loadContributions: plugin.lifecycle.loadPluginContributions },
    { env: {}, nowMs: () => now });
  const f = await consentRuntimeFixture({ t }, { consent });
  f.deps.themes = theme.themes;
  f.deps.resolveActiveThemeId = async () => THEME_ID;
  registerThemeStaticAssets({ app: f.app, themeRoots: [theme.themeRoot] }, { themes: theme.themes });
  f.app.get('/authored', (_req, res) => res.type('html').send(theme.theme.pages.index));
  f.app.get(PLUGIN_SCRIPT, (_req, res) => res.type('js').send(effect({ src: PLUGIN_SCRIPT })));
  const refreshDeclarations = async (_required: Record<string, never>, _options = {}) => {
    // Composition deliberately caches plugin contributions for a minute; honor that existing contract.
    now += 60_000;
    await f.deps.cookieConsent!.refresh!();
  };
  return { ...f, ...plugin, refreshDeclarations };
}
