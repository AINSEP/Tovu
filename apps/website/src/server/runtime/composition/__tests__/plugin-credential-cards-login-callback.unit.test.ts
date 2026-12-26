import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { agentPluginSourceDir } from '../../../../../../../development/test-support/agent-plugin-source.mjs';
import type { AgentPluginLayout } from '@jini-ai/core/contracts/headless/plugin-host';
import type { OriginRegistryPort } from '@jini-ai/core/contracts/server/verified-origin';
import { createPluginCredentialCardsLoader } from '../plugin-credential-cards.js';

/** The shipped Google Login plugin, read from its real files; only discovery and the origin are faked. */
async function loadGoogleCard({ origin }: { origin: OriginRegistryPort }, _options = {}) {
  const packageRoot = agentPluginSourceDir({ pluginId: 'google-login' });
  const load = createPluginCredentialCardsLoader({ agentPluginLayout: {} as AgentPluginLayout, loadMailCards: async () => [] }, {
    loginCallbackOrigin: origin,
    readFile: async ({ filename }) => readFile(path.join(packageRoot, filename), 'utf8'),
    onRefusal: () => {},
    loadContributions: async ({ definition }) => {
      const parsed = definition.parse({ raw: await readFile(path.join(packageRoot, 'plugin.json'), 'utf8') });
      assert.ok(parsed.ok, "the login callback accepts the plugin credential input");
      const items = [];
      for (const descriptor of parsed.descriptors) {
        const loaded = await definition.load({ plugin: { pluginId: 'google-login', packageRoot }, descriptor, importModule: async () => assert.fail('data only') });
        assert.notEqual(typeof loaded, 'string');
        items.push(loaded as Exclude<typeof loaded, string>);
      }
      return { items, refusals: [] };
    },
  });
  const cards = await load('ws-1');
  const card = cards.find(entry => entry.providerId === 'google-login-oauth-client');
  assert.ok(card, "the callback produces the expected credential card");
  return card;
}

test('the Google sign-in card shows the redirect URI the server computed, base path included', async () => {
  const card = await loadGoogleCard({ origin: { canonicalOrigin: async () => ({ scheme: 'https', host: 'site.example', basePath: '/blog' }) } as unknown as OriginRegistryPort });
  assert.match(card.intro ?? '', /Authorized redirect URI: https:\/\/site\.example\/blog\/api\/members\/v1\/workspaces\/ws-1\/oidc\/google\/callback$/);
});

test('without a configured site address the card stays as shipped and still loads', async () => {
  const card = await loadGoogleCard({ origin: { canonicalOrigin: async () => { throw new Error('no origin configured'); } } as unknown as OriginRegistryPort });
  assert.doesNotMatch(card.intro ?? '', /Authorized redirect URI/);
});
