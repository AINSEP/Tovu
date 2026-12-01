import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createPublicPageSecurityHeaderSet } from '@jini-ai/cms/public-http/middleware/public-page-security-headers';
import { publicPageSecurityHeaders, readPublicThemeResources } from '../../../../features/theme/public-page-security-headers.js';
import { PAGE_HTML_CONTRACT } from '../../page-html.js';
import { addDeclaredHostsToPolicy } from '@jini-ai/core/contracts/server/security-headers';

test('page guidance sends third-party widgets to plugin embeds and names no vendor host', () => {
  const guidance = PAGE_HTML_CONTRACT.split('- EXTERNAL RESOURCES:')[1]!.split('\n')[0]!;
  assert.match(guidance, /no <script src>/);
  assert.match(guidance, /plugin's embed/);
  assert.doesNotMatch(PAGE_HTML_CONTRACT, /calendly/i);
  assert.match(PAGE_HTML_CONTRACT, /\\?"type\\?":\\?"plugin\\?"/);
});

test('theme data keeps the entire shared public header set byte-identical', () => {
  const golden = JSON.parse(readFileSync(new URL('../fixtures/public-security-headers.json', import.meta.url), 'utf8'));
  assert.deepEqual(publicPageSecurityHeaders({}), golden);
  assert.equal(Object.hasOwn(publicPageSecurityHeaders({}), 'Content-Security-Policy'), false);
  assert.ok(Object.isFrozen(publicPageSecurityHeaders({})));
});

test('origins derive from data, deduplicate stably, and retain all core directives', () => {
  const resources = { scripts: ['https://scripts.example.test/a.js', 'https://scripts.example.test/b.js'], styles: ['https://styles.example.test/a.css'], fonts: ['https://files.example.test/a.woff2'], fontPreconnects: {} };
  const headers = createPublicPageSecurityHeaderSet({ resources });
  const csp = headers['Content-Security-Policy-Report-Only'];
  assert.equal(typeof csp, 'string');
  assert.ok(csp!.includes(`script-src 'self' 'unsafe-inline' https://scripts.example.test;`));
  assert.ok(csp!.includes("style-src 'self' 'unsafe-inline' https://styles.example.test;"));
  assert.ok(csp!.includes("font-src 'self' data: https://files.example.test;"));
  const scriptOrigins = csp!.match(/https:\/\/scripts\.example\.test/g);
  assert.ok(scriptOrigins);
  assert.equal(scriptOrigins.length, 1);
  assert.ok(csp!.endsWith("object-src 'none'; base-uri 'self'"));
  const local = createPublicPageSecurityHeaderSet({ resources: { scripts: [], styles: [], fonts: [], fontPreconnects: {} } });
  assert.equal(typeof local['Content-Security-Policy-Report-Only'], 'string');
  assert.ok(local['Content-Security-Policy-Report-Only']!.includes("font-src 'self' data:;"));
  assert.throws(() => createPublicPageSecurityHeaderSet({ resources: { ...resources, scripts: ['invalid URL'] } }), TypeError);
});

test('theme data reader uses its port and preserves malformed/missing-data failures', () => {
  const data = { scripts: [], styles: [], fonts: [], fontPreconnects: {} };
  assert.deepEqual(readPublicThemeResources({ resourceFile: '/product/resources.json' }, { readText: file => {
    assert.equal(file, '/product/resources.json');
    return JSON.stringify(data);
  } }), data);
  assert.throws(() => readPublicThemeResources({ resourceFile: '/missing' }, { readText: () => { throw new Error('missing'); } }), /missing/);
  assert.throws(() => readPublicThemeResources({ resourceFile: '/bad' }, { readText: () => '{' }), SyntaxError);
});

test('a page adds its declared hosts to the matching directives only, never twice or as policy text', () => {
  const policy = "default-src 'self'; script-src 'self' https://a.test; frame-src 'self' https://b.test; connect-src 'self'; object-src 'none'";
  assert.equal(addDeclaredHostsToPolicy({ policy, hosts: { script: ['https://c.test', 'https://a.test'], frame: ['https://d.test'], connect: ['https://e.test'] } }),
    "default-src 'self'; script-src 'self' https://a.test https://c.test; frame-src 'self' https://b.test https://d.test; connect-src 'self' https://e.test; object-src 'none'");
  assert.equal(addDeclaredHostsToPolicy({ policy, hosts: { script: ["https://c.test; object-src *", "'unsafe-eval'", 'https://x.test/path'], frame: [], connect: [] } }), policy);
});

test('no vendor name is hard-coded in the core policy', () => {
  const csp = createPublicPageSecurityHeaderSet({ resources: { scripts: [], styles: [], fonts: [], fontPreconnects: {} } })['Content-Security-Policy-Report-Only'];
  assert.equal(typeof csp, 'string');
  assert.doesNotMatch(csp!, /calendly/i);
});

test('W7 embeds name the exact provider, watch fallback and native form authoring', () => {
  for (const rule of ["Use the YouTube block in rich text.", "discover an enabled embed that supports the exact provider", "use the owner’s real link and a labeled fallback", "keep the site’s consent settings", "Watch on YouTube", "Reuse or create a native form with supported fields", "An actual test submission requires authorization.", "Report notification setup separately from the ability to collect submissions."]) {
    assert.ok(PAGE_HTML_CONTRACT.includes(rule), `page guidance must state: ${rule}`);
  }
  assert.doesNotMatch(PAGE_HTML_CONTRACT, /if no suitable form exists yet, say so/, "a requested form can be authored through native tools");
  assert.match(PAGE_HTML_CONTRACT, /no sandbox loosening/, "Preview preserves its sandbox");
});

test('page authoring guidance states the gallery limits and accessible rendering contract', () => {
  const gallery = PAGE_HTML_CONTRACT.split('. Legacy Gallery compatibility:')[1];
  assert.equal(typeof gallery, 'string');
  assert.match(gallery!, /"type":"gallery","images":\[\{"mediaId":"asset-1","alt":"Description","caption":"Optional caption"\}\],"layout":"grid","columns":3/);
  assert.match(gallery!, /Use 1-50 images, each with exactly one `mediaId` or HTTP\(S\) `src`/);
  assert.match(gallery!, /Supply `alt` for every image \(empty string only for decorative images\)/);
  assert.match(gallery!, /`layout` is `grid\|carousel\|masonry`, `columns` is an integer 2-6/);
  assert.match(gallery!, /`aspectRatio` may be a positive ratio such as `16\/9`/);
  assert.match(gallery!, /carousel uses native CSS scroll-snap/);
  assert.match(gallery!, /`lightbox` is an optional boolean enhancement hint; it requires theme script support/);
  assert.match(gallery!, /Style the `jini-gallery` and `jini-gallery-item` classes with theme CSS; do not add data-kui animations/);
});
