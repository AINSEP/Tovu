import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { renderLazySiteChatMarkup } from '../../../website/src/server/inbound/public-http/http/site/site-chat-markup.js';
import { startSiteChatLoader } from '../loader-host';
import { SITE_CHAT_DICTIONARY } from '../site-chat-i18n';

/** Boot the real loader on the server's real markup and return what it hands the lazy installer. */
function boot({ language }: { language: string }) {
  const markup = renderLazySiteChatMarkup({ variant: 'vanilla' }, { language });
  const dom = new JSDOM(markup.body, { url: 'https://example.test/' });
  const configs: Parameters<Parameters<typeof startSiteChatLoader>[0]['install']>[0][] = [];
  startSiteChatLoader({ install: args => { configs.push(args); return { activate: async () => {} }; }, loadAssets: async () => {} },
    { document: dom.window.document, location: dom.window.location, events: dom.window as unknown as Window,
      loadState: () => ({ open: false, messages: [] }) });
  const name = configs[0]!.button.getAttribute('aria-label');
  dom.window.close();
  return { name, loading: configs[0]!.loadingLabel, retry: configs[0]!.retryLabel };
}

test('the launcher is labelled in every widget language before any widget code loads', () => {
  const english = boot({ language: 'en' });
  assert.deepEqual(english, { name: 'Chat with this site', loading: 'Loading chat…', retry: 'Chat could not load. Activate to retry.' });
  for (const [language, dictionary] of Object.entries(SITE_CHAT_DICTIONARY)) {
    const labels = boot({ language });
    assert.equal(labels.name, dictionary['Chat with this site'], language);
    assert.notEqual(labels.loading, english.loading, language);
    assert.notEqual(labels.retry, english.retry, language);
  }
});

test('a regional or unknown page language picks the widget\'s own fallback', () => {
  assert.deepEqual(boot({ language: 'fr-CA' }), boot({ language: 'fr' }));
  assert.deepEqual(boot({ language: 'zh-HK' }), boot({ language: 'zh-TW' }));
  assert.deepEqual(boot({ language: 'pt' }), boot({ language: 'pt-BR' }));
  assert.deepEqual(boot({ language: 'xx' }), boot({ language: 'en' }));
});
