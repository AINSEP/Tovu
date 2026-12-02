/** SPEC-046 v3: both shipped themes publish reviewed controls without hand-authored agent handles. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { publishVisitorPage, readVisitorPagePublication } from '../visitor-publication.js';
for (const theme of ['tovu-starter', 'tovu-theme']) {
  test(`${theme}: scoped menu open/close and mobile publication use the author convention`, () => {
    const base = new URL(`../../../../../../content/themes/static/${theme}/`, import.meta.url);
    const nav = readFileSync(new URL('render/partials/nav.html', base), 'utf8');
    assert.match(nav, /data-visitor-scope/);
    assert.match(nav, /"variant":"tree"/);
    assert.doesNotMatch(readFileSync(new URL('css/theme.css', base), 'utf8'), /jini-menu-js/);
    assert.match(nav, /data-toolname="[^"]*menu_open"[^>]*data-tool-action="menu"/);
    assert.match(nav, /data-toolname="[^"]*menu_close"[^>]*data-tool-action="menu"/);
    assert.doesNotMatch(nav, /data-agent-element=/);
    const script = readFileSync(new URL('scripts/main.js', base), 'utf8');
    assert.match(script, /data-visitor-mobile-handle/);
    assert.match(script, /data-visitor-submenu-handle/);
    for (const page of readdirSync(new URL('render/pages/', base)).filter(name => !['signin.html', 'signup.html', '404.html'].includes(name))) {
      const html = readFileSync(new URL(`render/pages/${page}`, base), 'utf8');
      assert.match(html, /<main[^>]*data-tool-action="read"/);
    }
  });
}
test('FAQ summary publishes an accordion action; unmarked themes have zero DOM handles', () => {
  const faq = readFileSync(new URL('../../../../../../content/themes/static/tovu-theme/render/pages/pricing.html', import.meta.url), 'utf8');
  assert.match(faq, /<summary[^>]*data-tool-action="accordion"/);
  const html = publishVisitorPage({ html: '<html><body><button data-agent-element="admin-save">Save</button><div id="tovu-site-assistant-root"></div></body></html>' });
  assert.match(html, /"elements":\[\]/);
});

function publicationFrom(html: string): { revision: string } {
  const match = html.match(/<script type="application\/json" id="tovu-visitor-publication">(.*?)<\/script>/s);
  assert.ok(match, 'publication JSON script must be present');
  return JSON.parse(match[1]);
}

test('Unicode text before the closing tag leaves the publication script inside the original body', () => {
  const html = publishVisitorPage({
    html: '<html><body><p>İstanbul</p><div id="tovu-site-assistant-root"></div></BODY></html>',
  });
  assert.match(html, /<p>İstanbul<\/p><div id="tovu-site-assistant-root"><\/div><script type="application\/json" id="tovu-visitor-publication">[^<]+<\/script><\/BODY><\/html>$/);
});

test('a publication expires at thirty minutes and a newer document is still available', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-27T12:00:00Z') });
  const input = {
    html: '<body><main data-visitor-scope data-toolname="hours" data-tooldescription="Our hours" data-tool-action="read"></main><div id="tovu-site-assistant-root"></div></body>',
    path: '/hours', workspaceId: 'hours-site',
  };
  const old = publicationFrom(publishVisitorPage(input));
  const handle = { handle: 'visitor-hours', action: 'read', label: 'Our hours' };
  assert.deepEqual(readVisitorPagePublication({ ...old, workspaceId: 'hours-site' })?.elements, [handle]);
  t.mock.timers.tick(30 * 60_000 - 1);
  const current = publicationFrom(publishVisitorPage(input));
  assert.deepEqual(readVisitorPagePublication({ ...old, workspaceId: 'hours-site' })?.elements, [handle]);
  t.mock.timers.tick(1);
  assert.equal(readVisitorPagePublication({ ...old, workspaceId: 'hours-site' }), null);
  assert.deepEqual(readVisitorPagePublication({ ...current, workspaceId: 'hours-site' })?.elements, [handle]);
});

test('submit handles identify only enclosed submitters with an eligible effective target', () => {
  const html = publishVisitorPage({
    workspaceId: 'returns-site', path: '/returns',
    html: `<body><main data-visitor-scope>
      <form id="returns" method="POST">
        <div><button type="submit" data-toolname="send" data-tooldescription="Send return" data-tool-action="submit">Send</button></div>
        <button type="submit" formaction="/estimate" formmethod="GET" data-toolname="quote" data-tooldescription="Get estimate" data-tool-action="submit">Estimate</button>
        <button type="submit" formaction="/returns?mode=tracking" data-toolname="query" data-tooldescription="Track" data-tool-action="submit">Track</button>
        <button type="submit" formmethod="dialog" data-toolname="close" data-tooldescription="Close dialog" data-tool-action="submit">Close</button>
        <button type="submit" form="returns" data-toolname="associated" data-tooldescription="Associated" data-tool-action="submit">Associated</button>
      </form>
    </main><div id="tovu-site-assistant-root"></div></body>`,
  });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'returns-site' })?.elements, [
    { handle: 'visitor-quote', label: 'Get estimate', action: 'submit', target: { action: '/estimate', method: 'get' } },
    { handle: 'visitor-send', label: 'Send return', action: 'submit', target: { action: '/returns', method: 'post' } },
  ]);
  assert.match(html, /data-agent-element="visitor-send" data-agent-label="Send return" data-agent-role="button"/);
  assert.doesNotMatch(html, /data-agent-element="visitor-(query|close|associated)"/);
});

test('the publication cache drops the oldest live document only when its capacity is exceeded', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-27T12:00:00Z') });
  const workspaceId = 'cache-site';
  const publish = (path: string) => publicationFrom(publishVisitorPage({
    workspaceId, path, html: '<body><div id="tovu-site-assistant-root"></div></body>',
  })).revision;
  const first = publish('/cache/0');
  const second = publish('/cache/1');
  for (let index = 2; index < 512; index++) publish(`/cache/${index}`);
  assert.equal(readVisitorPagePublication({ revision: first, workspaceId })?.path, '/cache/0');

  const newest = publish('/cache/512');
  assert.equal(readVisitorPagePublication({ revision: first, workspaceId }), null);
  assert.equal(readVisitorPagePublication({ revision: second, workspaceId })?.path, '/cache/1');
  assert.equal(readVisitorPagePublication({ revision: newest, workspaceId })?.path, '/cache/512');
});

test('only scoped public markup is published; private and inert subtrees cannot contribute handles', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T12:00:00Z') });
  const html = publishVisitorPage({ html: `<body>
    <a href="/outside" data-toolname="outside" data-tooldescription="Outside" data-tool-action="navigate">Outside</a>
    <main data-visitor-scope>
      Text<!-- <a data-toolname="comment" data-tooldescription="Comment" data-tool-action="navigate" href="/comment"> -->
      <section><a href="/public" data-toolname="public" data-tooldescription="Public" data-tool-action="navigate">Public</a></section>
      <div data-agent-private><a href="/private" data-toolname="private" data-tooldescription="Private" data-tool-action="navigate">Private</a></div>
      <div data-agent-personalized><a href="/personal" data-toolname="personal" data-tooldescription="Personal" data-tool-action="navigate">Personal</a></div>
      <div data-member-nav><a href="/member" data-toolname="member" data-tooldescription="Member" data-tool-action="navigate">Member</a></div>
      <template><a href="/template" data-toolname="template" data-tooldescription="Template" data-tool-action="navigate">Template</a></template>
      <noscript><a href="/noscript" data-toolname="noscript" data-tooldescription="Noscript" data-tool-action="navigate">Noscript</a></noscript>
      <script>"<a href='/script' data-toolname='script' data-tooldescription='Script' data-tool-action='navigate'>"</script>
      <style>.example { content: "data-toolname"; }</style>
    </main><div id="tovu-site-assistant-root"></div></body>` });
  const publication = readVisitorPagePublication(publicationFrom(html));
  assert.deepEqual(publication?.elements, [{ handle: 'visitor-public', label: 'Public', action: 'navigate', href: '/public' }]);
  assert.match(html, /data-agent-element="visitor-public" data-agent-label="Public" data-agent-role="link"/);
  assert.doesNotMatch(html, /data-agent-element="visitor-(outside|private|personal|member|template|noscript|script)"/);
});

test('action hosts and complete declarations gate eligibility while roles and labels are projected', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T12:00:00Z') });
  const html = publishVisitorPage({ html: `<body><main data-visitor-scope>
    <div data-toolname="badnav" data-tooldescription="Wrong host" data-tool-action="navigate"></div>
    <button data-toolname="badmenu" data-tooldescription="Implicit submit" data-tool-action="menu"></button>
    <button type="button" data-toolname="unknown" data-tooldescription="Unknown" data-tool-action="erase"></button>
    <button type="button" data-toolname="nolabel" data-tool-action="menu"></button>
    <div data-toolname="badaccordion" data-tooldescription="Wrong accordion" data-tool-action="accordion"></div>
    <summary data-toolname="faq" data-tooldescription="A &quot;B&quot; &amp; C" data-tool-action="accordion">FAQ</summary>
    <button type="button" data-toolname="tabs" data-tooldescription="Choose tab" data-tool-action="tab"></button>
    <input data-toolname="query" data-tooldescription="Search terms" data-tool-action="fill">
    <select data-toolname="sort" data-tooldescription="Sort results" data-tool-action="select"></select>
  </main><div id="tovu-site-assistant-root"></div></body>` });
  assert.deepEqual(readVisitorPagePublication(publicationFrom(html))?.elements, [
    { handle: 'visitor-faq', label: 'A "B" & C', action: 'accordion' },
    { handle: 'visitor-query', label: 'Search terms', action: 'fill' },
    { handle: 'visitor-sort', label: 'Sort results', action: 'select' },
    { handle: 'visitor-tabs', label: 'Choose tab', action: 'tab' },
  ]);
  assert.match(html, /data-agent-label="A &quot;B&quot; &amp; C" data-agent-role="button"/);
  assert.match(html, /data-agent-element="visitor-query" data-agent-label="Search terms" data-agent-role="field"/);
  assert.match(html, /data-agent-element="visitor-sort" data-agent-label="Sort results" data-agent-role="field"/);
  assert.doesNotMatch(html, /data-agent-element="visitor-(badnav|badmenu|unknown|nolabel|badaccordion)"/);
});

test('main menu variants are published with their own identities and conflicting mobile handles are removed', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-03T12:00:00Z') });
  const html = publishVisitorPage({ html: `<body><main data-visitor-scope>
    <nav class="extra main-nav wide"><div><a href="/shop" data-toolname="shop" data-tooldescription="Shop" data-tool-action="navigate">Shop</a></div></nav>
    <a href="/authored-mobile" data-toolname="shop-mobile" data-tooldescription="Authored mobile" data-tool-action="navigate">Mobile</a>
    <a href="/other" data-toolname="other" data-tooldescription="Other" data-tool-action="navigate">Other</a>
  </main><div id="tovu-site-assistant-root"></div></body>` });
  assert.deepEqual(readVisitorPagePublication(publicationFrom(html))?.elements, [
    { handle: 'visitor-other', label: 'Other', action: 'navigate', href: '/other' },
    { handle: 'visitor-shop', label: 'Shop', action: 'navigate', href: '/shop' },
    { handle: 'visitor-shop-submenu', label: 'Shop submenu', action: 'menu' },
  ]);
  assert.match(html, /data-visitor-mobile-handle="visitor-shop-mobile" data-visitor-submenu-handle="visitor-shop-submenu"/);
});

test('submit defaults use the form action or page path and GET while preserving explicit empty actions', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-04T12:00:00Z') });
  const markup = `<body><main data-visitor-scope>
    <form action="/contact"><div><button type="submit" data-toolname="contact" data-tooldescription="Contact" data-tool-action="submit">Send</button></div></form>
    <form><button type="submit" data-toolname="current" data-tooldescription="Current page" data-tool-action="submit">Send</button></form>
    <form action=""><button type="submit" data-toolname="empty" data-tooldescription="Empty action" data-tool-action="submit">Send</button></form>
    <button type="submit" data-toolname="orphan" data-tooldescription="No form" data-tool-action="submit">Send</button>
  </main><div id="tovu-site-assistant-root"></div></body>`;
  const withPath = publishVisitorPage({ html: markup, path: '/current' });
  assert.deepEqual(readVisitorPagePublication(publicationFrom(withPath))?.elements, [
    { handle: 'visitor-contact', label: 'Contact', action: 'submit', target: { action: '/contact', method: 'get' } },
    { handle: 'visitor-current', label: 'Current page', action: 'submit', target: { action: '/current', method: 'get' } },
    { handle: 'visitor-empty', label: 'Empty action', action: 'submit', target: { action: '', method: 'get' } },
  ]);
  const withoutPath = publishVisitorPage({ html: markup });
  assert.deepEqual(readVisitorPagePublication(publicationFrom(withoutPath))?.elements, [
    { handle: 'visitor-contact', label: 'Contact', action: 'submit', target: { action: '/contact', method: 'get' } },
    { handle: 'visitor-current', label: 'Current page', action: 'submit', target: { action: '', method: 'get' } },
    { handle: 'visitor-empty', label: 'Empty action', action: 'submit', target: { action: '', method: 'get' } },
  ]);
});

test('publications without a closing body remain readable, bind their workspace, and are not published twice', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-05T12:00:00Z') });
  const original = '<body><main data-visitor-scope data-toolname="content" data-tooldescription="Content" data-tool-action="read">Hello</main><div id="tovu-site-assistant-root"></div>';
  const html = publishVisitorPage({ html: original, workspaceId: 'site-a' });
  const { revision } = publicationFrom(html);
  assert.match(html, /<\/script>$/);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'site-a' })?.elements, [
    { handle: 'visitor-content', label: 'Content', action: 'read' },
  ]);
  assert.equal(readVisitorPagePublication({ revision, workspaceId: 'site-b' }), null);
  assert.equal(readVisitorPagePublication({ revision }), null);
  assert.equal(publishVisitorPage({ html, workspaceId: 'site-a' }), html);
  assert.equal(publishVisitorPage({ html: '<body>No assistant</body>' }), '<body>No assistant</body>');
});

test('duplicate authored handles are all withheld while unrelated reviewed content keeps its truncated label', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-06T12:00:00Z') });
  const html = publishVisitorPage({ html: `<body><main data-visitor-scope>
    <a href="/first" data-toolname="duplicate" data-tooldescription="First" data-tool-action="navigate">First</a>
    <section data-toolname="unique" data-tooldescription="${'x'.repeat(241)}" data-tool-action="read">Unique</section>
    <a href="/second" data-toolname="duplicate" data-tooldescription="Second" data-tool-action="navigate">Second</a>
  </main><div id="tovu-site-assistant-root"></div></body>` });
  assert.deepEqual(readVisitorPagePublication(publicationFrom(html))?.elements, [
    { handle: 'visitor-unique', label: 'x'.repeat(240), action: 'read' },
  ]);
  assert.match(html, /data-agent-element="visitor-unique"/);
  assert.doesNotMatch(html, /data-agent-element="visitor-duplicate"/);
});
