import assert from 'node:assert/strict';
import test from 'node:test';
import { rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createSiteChatAssetReadiness, renderLazySiteChatMarkup } from '../site-chat-markup.js';
import { renderSite } from '../render-site.js';
import { injectSiteAssistantIntoStaticPage, siteAssistantMarkup } from '../render/site-assistant-mount.js';
import { useSiteChatBuild } from './site-chat.fixture.js';

for (const variant of ['react', 'vanilla'] as const) test(`${variant}: enabled public markup includes only bubble CSS and the tiny loader`, () => {
  const markup = renderLazySiteChatMarkup({ variant })!;
  assert.match(markup.head, /data-jini-chat-bubble/);
  assert.doesNotMatch(markup.head, /<link/);
  assert.match(markup.body, /<button type="button" class="jini-chat-bubble"/);
  assert.match(markup.body, new RegExp(`data-widget="${variant}"`));
  assert.doesNotMatch(markup.body, /data-consent-category/);
  assert.match(markup.body, /aria-haspopup="dialog"/);
  assert.match(markup.body, /aria-label="Chat with this site"/);
  assert.match(markup.head, /--jini-chat-accent:oklch\(55\.29% 0\.1129 43\.4\)/);
  assert.match(markup.body, /<script defer src="\/site-chat\/site-assistant-loader\.js"><\/script>/);
  assert.doesNotMatch(markup.head + markup.body, /remixicon|src="\/site-chat\/site-assistant(?:-vanilla)?\.js"/);
});
test('disabled and missing build artifacts emit no widget at the host entry', t => {
  useSiteChatBuild({ test: t, ready: true });
  assert.deepEqual(siteAssistantMarkup({ enabled: false }), { head: '', body: '' });
  unlinkSync(path.join(process.env.TOVU_SITE_CHAT_DIST!, 'site-assistant-loader.js'));
  assert.deepEqual(siteAssistantMarkup({ enabled: 'react' }), { head: '', body: '' });
});

for (const selection of [true, 'react', 'vanilla'] as const) {
  for (const proxy of [false, true]) test(`${selection}, proxy=${proxy}: legacy assets cannot trigger an eager fallback`, async t => {
    useSiteChatBuild({ test: t, ready: proxy });
    if (proxy) process.env.TOVU_SITE_CHAT_DEV_PROXY_URL = 'http://localhost:5174';
    else {
      // Simulate a rolling deployment containing the old React bundle but no lazy loader.
      for (const name of ['site-assistant.js', 'site-assistant.css']) {
        writeFileSync(path.join(process.env.TOVU_SITE_CHAT_DIST!, name), 'legacy fixture');
      }
    }
    const page = '<html><head></head><body>Page</body></html>';
    assert.equal(injectSiteAssistantIntoStaticPage({ html: page, enabled: selection }), page);
    const html = await renderSite({ theme: null, route: 'home', siteTitle: 'Page', posts: [], siteAssistantEnabled: selection });
    assert.doesNotMatch(html, /tovu-site-assistant-root|site-assistant[^"']*\.(?:js|css)|modulepreload/i);
  });
}

for (const variant of ['react', 'vanilla'] as const) test(`server wiring selects the site's ${variant} choice with ready assets`, t => {
  useSiteChatBuild({ test: t, ready: true });
  const html = injectSiteAssistantIntoStaticPage({ html: '<html><head></head><body>Page</body></html>', enabled: variant });
  assert.match(html, new RegExp(`data-widget="${variant}"`));
  assert.match(html, /src="\/site-chat\/site-assistant-loader\.js"/);
  assert.doesNotMatch(html, /<link rel="stylesheet"/);
  assert.equal(html.indexOf('data-jini-chat-bubble') < html.indexOf('</head>'), true);
  assert.equal(html.indexOf('data-jini-chat-loader') < html.indexOf('</body>'), true);
});

test('legacy boolean callers keep the default React widget', t => {
  useSiteChatBuild({ test: t, ready: true });
  const html = injectSiteAssistantIntoStaticPage({ html: '<html><head></head><body>Page</body></html>', enabled: true });
  assert.match(html, /data-widget="react"/);
});


test('the host chat bubble and loader are untagged necessary features', () => {
  const markup = renderLazySiteChatMarkup({ variant: 'vanilla' })!;
  assert.equal(markup.body.includes('<button type="button" class="jini-chat-bubble" data-jini-chat-loader'), true);
  assert.equal(markup.body.includes('<script defer src="/site-chat/site-assistant-loader.js"></script>'), true);
});

test('successful asset probes are bounded to the sixteen newest deployments', () => {
  const expectedFiles = ['site-assistant-loader.js', 'site-assistant.js', 'site-assistant.css'];
  const available = new Map<string, Set<string>>(Array.from({ length: 17 }, (_, index) =>
    [`/deploy/${index}`, new Set(expectedFiles)]));
  const probes: string[] = [];
  const isReady = createSiteChatAssetReadiness({
    exists: ({ directory, name }) => {
      probes.push(`${directory}/${name}`);
      return available.get(directory)?.has(name) ?? false;
    },
  });
  const ready = (index: number) => isReady({ directory: `/deploy/${index}`, variant: 'react' });

  for (let index = 0; index < 16; index++) assert.equal(ready(index), true);
  available.get('/deploy/0')?.delete('site-assistant.css');
  probes.length = 0;
  assert.equal(ready(0), true);
  assert.deepEqual(probes, [], 'the first deployment remains cached at exactly sixteen');

  assert.equal(ready(16), true);
  probes.length = 0;
  assert.equal(ready(1), true);
  assert.deepEqual(probes, [], 'inserting one deployment did not evict the whole cache');
  assert.equal(ready(0), false, 'the evicted deployment is checked against its current files');
  assert.deepEqual(probes, [
    '/deploy/0/site-assistant-loader.js', '/deploy/0/site-assistant.js', '/deploy/0/site-assistant.css',
  ]);
});

test('a completed React build does not mark the lightweight build ready, and missing assets are retried', () => {
  const files = new Set(['site-assistant-loader.js', 'site-assistant.js', 'site-assistant.css', 'site-assistant-vanilla.js']);
  const probes: string[] = [];
  const isReady = createSiteChatAssetReadiness({
    exists: ({ directory, name }) => {
      probes.push(name);
      return directory === '/new-release' && files.has(name);
    },
  });
  assert.equal(isReady({ directory: '/new-release', variant: 'react' }), true);
  probes.length = 0;
  assert.equal(isReady({ directory: '/new-release', variant: 'vanilla' }), false);
  assert.deepEqual(probes, ['site-assistant-loader.js', 'site-assistant-vanilla.js', 'site-assistant-vanilla.css']);

  files.add('site-assistant-vanilla.css');
  probes.length = 0;
  assert.equal(isReady({ directory: '/new-release', variant: 'vanilla' }), true);
  assert.deepEqual(probes, ['site-assistant-loader.js', 'site-assistant-vanilla.js', 'site-assistant-vanilla.css']);
});

for (const { variant, names } of [
  { variant: 'react', names: ['site-assistant-loader.js', 'site-assistant.js', 'site-assistant.css'] },
  { variant: 'vanilla', names: ['site-assistant-loader.js', 'site-assistant-vanilla.js', 'site-assistant-vanilla.css'] },
] as const) {
  for (const missing of names) test(`${variant}: missing ${missing} blocks readiness until that asset arrives`, () => {
    const directory = '/rolling-release';
    const available = new Set<string>(names);
    available.delete(missing);
    const probes: Array<{ directory: string; name: string }> = [];
    const isReady = createSiteChatAssetReadiness({
      exists: args => {
        probes.push(args);
        return args.directory === directory && available.has(args.name);
      },
    });

    assert.equal(isReady({ directory, variant }), false);
    assert.deepEqual(probes.filter(probe => probe.name === missing), [{ directory, name: missing }]);
    available.add(missing);
    probes.length = 0;
    assert.equal(isReady({ directory, variant }), true);
    assert.deepEqual(probes, names.map(name => ({ directory, name })));
    probes.length = 0;
    assert.equal(isReady({ directory, variant }), true);
    assert.deepEqual(probes, [], 'a recovered deployment is cached just like an initially complete one');
  });
}

test('readiness for one directory cannot authorize an incomplete deployment of the same widget', () => {
  const complete = new Set(['site-assistant-loader.js', 'site-assistant.js', 'site-assistant.css']);
  const partial = new Set(['site-assistant-loader.js', 'site-assistant.js']);
  const deployments = new Map([['/release-a', complete], ['/release-b', partial]]);
  const probes: Array<{ directory: string; name: string }> = [];
  const isReady = createSiteChatAssetReadiness({
    exists: args => {
      probes.push(args);
      return deployments.get(args.directory)?.has(args.name) ?? false;
    },
  });

  assert.equal(isReady({ directory: '/release-a', variant: 'react' }), true);
  probes.length = 0;
  assert.equal(isReady({ directory: '/release-b', variant: 'react' }), false);
  assert.deepEqual(probes, [
    { directory: '/release-b', name: 'site-assistant-loader.js' },
    { directory: '/release-b', name: 'site-assistant.js' },
    { directory: '/release-b', name: 'site-assistant.css' },
  ]);
  partial.add('site-assistant.css');
  assert.equal(isReady({ directory: '/release-b', variant: 'react' }), true);
  probes.length = 0;
  assert.equal(isReady({ directory: '/release-a', variant: 'react' }), true);
  assert.deepEqual(probes, [], 'probing the new directory preserves the previous successful deployment');
});

for (const { variant, stylesheet } of [
  { variant: 'react', stylesheet: 'site-assistant.css' },
  { variant: 'vanilla', stylesheet: 'site-assistant-vanilla.css' },
] as const) test(`${variant}: static pages recover after the selected widget stylesheet arrives without restarting`, t => {
  useSiteChatBuild({ test: t, ready: true });
  const filename = path.join(process.env.TOVU_SITE_CHAT_DIST!, stylesheet);
  // The other variant stays complete: only the selected variant may authorize its own markup.
  rmSync(filename);
  const page = '<html><head><title>Shop</title></head><body><main>Catalog</main></body></html>';
  assert.equal(injectSiteAssistantIntoStaticPage({ html: page, enabled: variant }), page);

  writeFileSync(filename, 'completed stylesheet');
  const recovered = injectSiteAssistantIntoStaticPage({ html: page, enabled: variant });
  assert.match(recovered, new RegExp(`data-widget="${variant}"`));
  assert.match(recovered, /<div id="tovu-site-assistant-root"><\/div>/);
  assert.equal(recovered.match(/<script defer src="\/site-chat\/site-assistant-loader\.js"><\/script>/g)?.length, 1);
  assert.match(recovered, /<title>Shop<\/title><style data-jini-chat-bubble>/);
  assert.match(recovered, /<\/style><\/head>/);
  assert.match(recovered, /<main>Catalog<\/main><div id="tovu-site-assistant-root">/);
  assert.match(recovered, /<\/script><\/body><\/html>$/);
  assert.equal(injectSiteAssistantIntoStaticPage({ html: page, enabled: variant }), recovered);
});

test('a static theme page gets launcher labels in the language it declares', t => {
  useSiteChatBuild({ test: t, ready: true });
  const html = injectSiteAssistantIntoStaticPage({ html: '<!doctype html><html lang="fr"><head></head><body></body></html>', enabled: 'react' });
  assert.match(html, /aria-label="Discuter avec ce site"/);
  assert.match(html, /data-loading-label="Chargement du chat…"/);
  assert.match(html, /data-retry-label="Le chat n'a pas pu se charger\. Activez pour réessayer\."/);
});
