import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { parseAgentPluginManifest } from '@jini-ai/agent-plugins/manifest';
import { fillPluginExportTemplate, substituteHtmlEmbeds } from '@jini-ai/cms/widgets/html';
import { embedMarkerSnippetFromConfig } from '@jini-ai/cms/widgets/markers';
import { createPluginExportRuntime } from '../../../../apps/website/src/features/agent-plugins/exports/runtime.ts';
import { SELECTED_AGENT_PLUGIN_PACKAGES } from '../../../../apps/website/src/features/agent-plugins/bundled-catalog.ts';
import { agentPluginSourceDir } from '../../../../development/test-support/agent-plugin-source.mjs';

// Moved from content/agent-plugins/google-login (D-W5): the plugin ships as @jini-ai/agent-plugins/google-login; this Tovu-bound test reads it from there.
const PLUGIN_ROOT = agentPluginSourceDir({ pluginId: 'google-login' });

const root = pathToFileURL(`${PLUGIN_ROOT}/`);
const raw = JSON.parse(readFileSync(new URL('plugin.json', root), 'utf8'));
const parsed = parseAgentPluginManifest({ value: raw }, { identityNamespace: 'jini' });
const workspaceId = 'ws-google-button';
const config = { type: 'plugin', plugin: 'jini/google-login', component: 'sign-in-button', version: 1, props: { variant: 'light' } };

function harness({ enabled = true, ready = true, providerPlugin = 'google-login' } = {}) {
  assert.equal(parsed.ok, true);
  const owner = { ...parsed.manifest, id: 'jini/google-login', enabled,
    plugin: { pluginId: 'google-login', packageRoot: '/unused/google-login' } };
  return createPluginExportRuntime({ workspaceId, source: {
    list: async () => [owner],
    readFile: async ({ filename }) => readFileSync(new URL(filename, root), 'utf8'),
    readAsset: async ({ filename }) => readFileSync(new URL(filename, root), 'utf8'),
  }, listProviders: async () => ready ? [{ id: 'google', pluginId: providerPlugin }] : [] });
}

test('U1: the bundled contract pins the host link, fixed label, consent and static fallback', () => {
  assert.equal(parsed.ok, true);
  const definition = parsed.manifest.exports['sign-in-button'];
  assert.equal(definition.staticExport, 'fallback-only');
  assert.equal(definition.consent, 'necessary');
  assert.deepEqual(definition.hostLinks, { signIn: 'member-login:google' });
  assert.deepEqual(definition.props.properties.variant.enum, ['light', 'dark', 'neutral']);
});

test('U1: each variant passes the real fragment policy with native keyboard navigation and local assets', async () => {
  for (const variant of ['light', 'dark', 'neutral']) {
    const definition = await harness().forRender({ mode: 'live' }).resolve({ workspaceId, config: { ...config, props: { variant } } });
    assert.ok(definition);
    const html = fillPluginExportTemplate({ definition });
    assert.ok(html.includes(`class="plugin-google-login-sign-in-button plugin-google-login-sign-in-button--${variant}"`));
    assert.ok(html.startsWith('<a class="plugin-google-login-sign-in-button '));
    assert.ok(html.includes('href="/api/members/v1/workspaces/ws-google-button/oidc/google/start"'));
    assert.ok(html.includes('width="20" height="20" alt=""'));
    assert.ok(html.includes('>Sign in with Google</span>'));
    assert.ok(html.includes('src="/api/agent-plugin-exports/v1/google-login/sign-in-button/exports/google-g.svg"'));
    assert.doesNotMatch(html, /<script|<svg|style=|onclick=|{{|data-embed-config/);
  }
});

test('U1: disabled, unconfigured and foreign-owner providers cannot render a button', async () => {
  for (const options of [{ enabled: false }, { ready: false }, { providerPlugin: 'other-plugin' }]) {
    const runtime = harness(options);
    assert.equal(await runtime.forRender({ mode: 'live' }).resolve({ workspaceId, config }), undefined);
    const warnings = await runtime.validateHtml({ workspaceId, html: embedMarkerSnippetFromConfig({ config }) });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].code, options.enabled === false ? 'PLUGIN_DISABLED' : 'PLUGIN_HOST_UNAVAILABLE');
  }
  const rows = await harness({ ready: false }).catalog({ workspaceId });
  assert.equal(rows.get('google-login')[0].availability, 'host-unavailable');
  assert.equal(rows.get('google-login')[0].snippet, null);
  const configured = await harness().catalog({ workspaceId });
  assert.equal(configured.get('google-login')[0].availability, 'props-required');
  assert.equal(configured.get('google-login')[0].plugin, 'jini/google-login', 'the export catalog retains the Jini publisher identity');
});

test('U1: arbitrary variant, label and URL props are rejected, including a mixed valid/invalid batch', async () => {
  const runtime = harness();
  for (const props of [{}, { variant: 'pink' }, { variant: 'light', label: 'Other' }, { variant: 'light', href: '//elsewhere.invalid' }]) {
    const bad = { ...config, props };
    assert.equal(await runtime.forRender({ mode: 'live' }).resolve({ workspaceId, config: bad }), undefined);
    await assert.rejects(runtime.validateHtml({ workspaceId, html: embedMarkerSnippetFromConfig({ config }) + embedMarkerSnippetFromConfig({ config: bad }) }),
      { code: 'PLUGIN_EMBED_INVALID_PROPS' });
  }
});

test('U1: static mode keeps authored fallback and bundles deduplicated CSS and G artwork references', async () => {
  const session = harness().forRender({ mode: 'static' });
  assert.equal(await session.resolve({ workspaceId, config }), undefined);
  assert.equal(await session.resolve({ workspaceId, config }), undefined);
  const marker = embedMarkerSnippetFromConfig({ config }).replace('></div>', '><p>Google sign-in is currently unavailable.</p></div>');
  const html = substituteHtmlEmbeds({ html: marker, resolve: () => undefined });
  assert.ok(html.includes('<p>Google sign-in is currently unavailable.</p>'));
  assert.doesNotMatch(html, /data-embed-config|oidc\/google\/start|<button/);
  const head = session.headHtml({});
  assert.equal((head.match(/rel="stylesheet"/g) ?? []).length, 1);
  assert.ok(head.includes('/exports/sign-in-button.css'));
  assert.ok(head.includes('/exports/google-g.svg'));
});

// Runtime admission translates externalHosts into frameHosts and validates props before rendering.
function bundledExportRuntime({ pluginId, pluginRoot, manifest }, _optional = {}) {
  const parsedManifest = parseAgentPluginManifest({ value: manifest });
  assert.equal(parsedManifest.ok, true, pluginId);
  return createPluginExportRuntime({ workspaceId, source: {
    list: async () => [{ ...parsedManifest.manifest, enabled: true,
      plugin: { pluginId, packageRoot: pluginRoot.pathname } }],
    readFile: async ({ filename }) => readFileSync(new URL(filename, pluginRoot), 'utf8'),
    readAsset: async ({ filename }) => readFileSync(new URL(filename, pluginRoot), 'utf8'),
  }, listProviders: async () => [{ id: 'google', pluginId: 'google-login' }] });
}

test('U1: every bundled public export template passes the single CMS fragment validator', async () => {
  const contentRoot = new URL('../../../agent-plugins/', import.meta.url);
  const contentIds = readdirSync(contentRoot, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name);
  let count = 0;
  const propsByExport = {
    'google-login/sign-in-button': { variant: 'light' },
    'calendly/booking-calendar': { url: 'https://calendly.com/fixture' },
  };
  // Bundled-only v1: a new export joins this contract check without an install-time CMS dependency.
  // Bundled = Tovu's content plugins plus every selected @jini-ai/agent-plugins/<id>.
  for (const pluginId of new Set([...contentIds, ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()])) {
    const pluginRoot = pathToFileURL(`${agentPluginSourceDir({ pluginId })}/`);
    let manifest;
    try { manifest = JSON.parse(readFileSync(new URL('plugin.json', pluginRoot), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const component of Object.keys(manifest.extensions?.jini?.exports ?? {})) {
      count += 1;
      // Validate the declared template with its host allowances as well as the admitted runtime fragment.
      const declaration = manifest.extensions.jini.exports[component];
      const host = Object.fromEntries(Object.keys(declaration.hostLinks ?? {}).map(key => [key, '/fixture/start']));
      host.assets = Object.fromEntries(Object.keys(declaration.assets ?? {}).map(key => [key, '/fixture/mark.svg']));
      const allowances = { frameHosts: declaration.externalHosts?.frame ?? [], scriptData: (declaration.scripts?.length ?? 0) > 0 };
      const urlFixture = `${allowances.frameHosts[0] ?? 'https://example.test'}/fixture`;
      const templateProps = { variant: 'light', ...Object.fromEntries((declaration.urlProps ?? []).map(key => [key, urlFixture])) };
      assert.doesNotThrow(() => fillPluginExportTemplate({ definition: { ...declaration, ...allowances,
        template: readFileSync(new URL(declaration.template, pluginRoot), 'utf8'), props: templateProps, host } }));
      const props = propsByExport[`${pluginId}/${component}`];
      assert.ok(props, `${pluginId}/${component} needs valid fixture props`);
      const runtime = bundledExportRuntime({ pluginId, pluginRoot, manifest });
      const definition = await runtime.forRender({ mode: 'live' }).resolve({ workspaceId,
        config: { type: 'plugin', plugin: manifest.extensions.jini.id, component, version: 1, props } });
      assert.ok(definition, `${pluginId}/${component} must be admitted before validating its fragment`);
      assert.doesNotThrow(() => fillPluginExportTemplate({ definition }), `${pluginId}/${component}`);
    }
  }
  assert.ok(count > 0);
});
