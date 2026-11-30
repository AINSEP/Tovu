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

test('scoped main-menu links publish sorted mobile identities and escaped accessible metadata', () => {
  const label = 'Docs & "help" <today>';
  const html = publishVisitorPage({
    path: '/docs', workspaceId: 'menu-metadata-site',
    html: `<body><nav class="site main-nav extra" data-visitor-scope><div>
      <a href="/docs" data-toolname="docs" data-tooldescription="Docs &amp; &quot;help&quot; &lt;today&gt;" data-tool-action="navigate">Docs</a>
      </div></nav><div id="tovu-site-assistant-root"></div></body>`,
  });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'menu-metadata-site' }), {
    revision, path: '/docs', workspaceId: 'menu-metadata-site', elements: [
      { handle: 'visitor-docs', label, action: 'navigate', href: '/docs' },
      { handle: 'visitor-docs-mobile', label, action: 'navigate', href: '/docs' },
      { handle: 'visitor-docs-submenu', label: `${label} submenu`, action: 'menu' },
    ],
  });
  assert.match(html, /data-visitor-mobile-handle="visitor-docs-mobile" data-visitor-submenu-handle="visitor-docs-submenu"/);
  assert.match(html, /data-agent-element="visitor-docs" data-agent-label="Docs &amp; &quot;help&quot; &lt;today&gt;" data-agent-role="link"/);
  assert.match(html, /"label":"Docs & \\"help\\" \\u003ctoday>"/);
});

test('publication requires scope, complete declarations and eligible action hosts, excluding private subtrees', () => {
  const html = publishVisitorPage({
    workspaceId: 'eligibility-site',
    html: `<body>
      <p data-toolname="unscoped" data-tooldescription="Unscoped" data-tool-action="read">Outside</p>
      <main data-visitor-scope>
        <section data-toolname="valid" data-tooldescription="Readable" data-tool-action="read">Public</section>
        <button data-toolname="implicit" data-tooldescription="Implicit submit" data-tool-action="menu">Menu</button>
        <div data-toolname="wrong-host" data-tooldescription="Wrong" data-tool-action="navigate"></div>
        <button type="button" data-toolname="unknown" data-tooldescription="Unknown" data-tool-action="erase">Erase</button>
        <p data-toolname="no-description" data-tool-action="read">Incomplete</p>
        <p data-toolname="no-action" data-tooldescription="No action">Incomplete</p>
        <aside data-agent-private><p data-toolname="private" data-tooldescription="Private" data-tool-action="read">Secret</p></aside>
        <aside data-agent-personalized><p data-toolname="personal" data-tooldescription="Personal" data-tool-action="read">Secret</p></aside>
        <nav data-member-nav><p data-toolname="member" data-tooldescription="Member" data-tool-action="read">Secret</p></nav>
        <template><p data-toolname="inert" data-tooldescription="Inert" data-tool-action="read">Hidden</p></template>
      </main><div id="tovu-site-assistant-root"></div></body>`,
  });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'eligibility-site' })?.elements, [
    { handle: 'visitor-valid', label: 'Readable', action: 'read' },
  ]);
  assert.deepEqual([...html.matchAll(/data-agent-element="([^"]+)"/g)].map(match => match[1]), ['visitor-valid']);
});

test('submit publication uses the page path and GET defaults but refuses unowned or unsafe targets', () => {
  const html = publishVisitorPage({ workspaceId: 'submit-defaults-site', path: '/search', html: `<body><main data-visitor-scope>
    <form><div><button data-toolname="search" data-tooldescription="Search" data-tool-action="submit">Search</button></div></form>
    <button data-toolname="orphan" data-tooldescription="Orphan" data-tool-action="submit">No form</button>
    <form action="https://other.example/send"><button data-toolname="external" data-tooldescription="External" data-tool-action="submit">Send</button></form>
    <form action="/search#private"><button data-toolname="fragment" data-tooldescription="Fragment" data-tool-action="submit">Send</button></form>
    <form action="/admin"><button data-toolname="admin" data-tooldescription="Admin" data-tool-action="submit">Send</button></form>
    </main><div id="tovu-site-assistant-root"></div></body>` });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'submit-defaults-site' })?.elements, [
    { handle: 'visitor-search', label: 'Search', action: 'submit', target: { action: '/search', method: 'get' } },
  ]);
});

test('pages without an assistant and pages already published are returned byte-for-byte', () => {
  const unmounted = '<body><main data-visitor-scope data-toolname="read" data-tooldescription="Read" data-tool-action="read">Page</main></body>';
  assert.equal(publishVisitorPage({ html: unmounted }), unmounted);
  const first = publishVisitorPage({ html: '<body><div id="tovu-site-assistant-root"></div></body>' });
  assert.equal(publishVisitorPage({ html: first }), first);
});

test('button actions, accordions and public fields publish their action and accessible role', () => {
  const controls = [
    { name: 'accordion-button', label: 'Toggle details', action: 'accordion', role: 'button', tag: 'button' },
    { name: 'accordion-summary', label: 'Open details', action: 'accordion', role: 'button', tag: 'summary' },
    { name: 'carousel', label: 'Next slide', action: 'carousel', role: 'button', tag: 'button' },
    { name: 'field', label: 'Email', action: 'fill', role: 'field', tag: 'textarea' },
    { name: 'media', label: 'Play video', action: 'media', role: 'button', tag: 'button' },
    { name: 'menu', label: 'Open menu', action: 'menu', role: 'button', tag: 'button' },
    { name: 'select', label: 'Topic', action: 'select', role: 'field', tag: 'select' },
    { name: 'tab', label: 'Details tab', action: 'tab', role: 'button', tag: 'button' },
  ];
  const valid = controls.map(({ name, label, action, tag }) =>
    `<${tag} type="button" data-toolname="${name}" data-tooldescription="${label}" data-tool-action="${action}"></${tag}>`).join('');
  const invalid = ['accordion', 'carousel', 'media', 'menu', 'tab'].map(action =>
    `<div type="button" data-toolname="bad-${action}" data-tooldescription="Invalid host" data-tool-action="${action}"></div>`).join('');
  const html = publishVisitorPage({ workspaceId: 'action-host-site', html: `<body><main data-visitor-scope>${valid}${invalid}</main><div id="tovu-site-assistant-root"></div></body>` });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'action-host-site' })?.elements,
    controls.map(({ name, label, action }) => ({ handle: `visitor-${name}`, label, action })));
  for (const { name, label, role } of controls) {
    assert.equal(html.includes(`data-agent-element="visitor-${name}" data-agent-label="${label}" data-agent-role="${role}"`), true);
  }
});

test('publication without a closing body tag appends JSON and truncates long labels to 240 characters', () => {
  const html = publishVisitorPage({ workspaceId: 'fragment-site', html: `<body>
    <main data-visitor-scope data-toolname="long" data-tooldescription="${'x'.repeat(241)}" data-tool-action="read">Page</main>
    <div id="tovu-site-assistant-root"></div>` });
  const { revision } = publicationFrom(html);
  assert.deepEqual(readVisitorPagePublication({ revision, workspaceId: 'fragment-site' })?.elements, [
    { handle: 'visitor-long', label: 'x'.repeat(240), action: 'read' },
  ]);
  assert.match(html, /<\/div><script type="application\/json" id="tovu-visitor-publication">[^<]+<\/script>$/);
});

for (const { count, expectedCount } of [{ count: 255, expectedCount: 255 }, { count: 256, expectedCount: 256 }, { count: 257, expectedCount: 256 }]) {
  test(`publication reviews at most 256 annotations (${count} source controls)`, () => {
    const declarations = Array.from({ length: count }, (_, index) => ({ name: `item-${index}`, label: `Read item ${index}` }));
    const html = publishVisitorPage({ workspaceId: 'annotation-limit-site', html: `<body><main data-visitor-scope>${declarations.map(
      ({ name, label }) => `<p data-toolname="${name}" data-tooldescription="${label}" data-tool-action="read">${label}</p>`
    ).join('')}</main><div id="tovu-site-assistant-root"></div></body>` });
    const { revision } = publicationFrom(html);
    const publication = readVisitorPagePublication({ revision, workspaceId: 'annotation-limit-site' });
    assert.ok(publication);
    assert.equal(publication.elements.length, expectedCount);
    const expected = new Map(declarations.map(({ name, label }) => [`visitor-${name}`, { handle: `visitor-${name}`, label, action: 'read' }]));
    for (const element of publication.elements) assert.deepEqual(element, expected.get(element.handle));
    const projected = [...html.matchAll(/data-agent-element="([^"]+)"/g)].map(match => match[1]).sort();
    assert.deepEqual(projected, publication.elements.map(element => element.handle).sort());
    assert.equal(new Set(projected).size, expectedCount);
  });
}
