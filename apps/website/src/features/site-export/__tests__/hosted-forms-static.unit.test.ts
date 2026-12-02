import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as yauzl from 'yauzl';
import type { FormCollectionProvider } from '@jini-ai/core/contracts/forms';
import type { JsonObject } from '@jini-ai/core/primitives';
import { renderWidgetIr } from '../../../server/inbound/public-http/http/site/render/content-html.js';
import { zipFolderFiles } from '@jini-ai/agent-plugins/folder-zip';
import { exportHtml } from "@jini-ai/cms/html/site/export-html-policy";
import { withoutNativeFormTools as stripNativeFormTools } from "#src/platform/html/published-webmcp-strip";
import { downloadForms } from '@jini-ai/devops/backup/site/static-download-html';
import { downloadHtmlSourceEdits as sourceEdits } from '#src/features/site-backup/download-html-source-edits';
import { buildStaticSiteZip } from '../../site-backup/share-zip.js';
import { createShareArchiveReader } from '../../site-backup/import-archive-reader.js';

const publicUrl = 'https://docs.google.com/forms/d/e/FAKE_static-form/viewform';
const widget = (plan: ReturnType<FormCollectionProvider['plan']>, consentOff = false) => renderWidgetIr({ componentId: 'contact-form', props: { slug: 'contact', fields: [], collectionPlan: plan as unknown as JsonObject, collectionConsentOff: consentOff } });

/** Load the real self-contained built artifact through its distribution subpath, never vendor APIs. */
async function provider(): Promise<FormCollectionProvider> {
  const manifest = createRequire(import.meta.url).resolve('@jini-ai/provider-plugins/google-forms');
  const plugin = (await import(pathToFileURL(path.join(path.dirname(manifest), 'server/index.mjs')).href)).default;
  let result: FormCollectionProvider | undefined;
  plugin.definition.setup({ providers: { register(entry: { factory(required: object, optional: object): { port: FormCollectionProvider } }) {
    result = entry.factory({}, {}).port;
  } } });
  assert.ok(result);
  return result;
}

test('the packaged hosted form keeps the same consent and fallback markup through static HTML and ZIP', async () => {
  const plan = (await provider()).plan({ slug: 'contact', config: { url: publicUrl } });
  assert.equal(plan.kind, 'embed');
  const live = widget(plan);
  const html = exportHtml({ html: `<!doctype html><html><head></head><body>${live}</body></html>`, stripNativeFormTools });
  const download = downloadForms({ html, page: '/contact', sourceEdits });
  assert.deepEqual(download.removed, []);
  assert.ok(download.html.includes(live));
  assert.doesNotMatch(live, /<iframe[^>]*\ssrc=/);
  assert.match(live, /data-jini-consent="\[&quot;functional&quot;\]"/);
  assert.ok(live.includes(`href="${publicUrl}"`));
  const archive = await buildStaticSiteZip({ copy: {
    filename: 'hosted-static.zip', siteSlug: 'fixture',
    metadata: { exportedAt: '2026-11-05T00:00:00Z', theme: 'fixture', routes: ['/contact'], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } },
    files: [{ path: 'contact/index.html', content: Buffer.from(download.html) }],
  }, zip: zipFolderFiles });
  let found = false;
  for await (const entry of createShareArchiveReader({ yauzl }).entries({ archive })) {
    if (entry.kind !== 'file' || !entry.entryPath.endsWith('/contact/index.html')) continue;
    const chunks: Buffer[] = [];
    for await (const chunk of entry.openReadStream({})) chunks.push(Buffer.from(chunk));
    const zippedHtml = Buffer.concat(chunks).toString();
    assert.ok(zippedHtml.includes(live));
    assert.doesNotMatch(zippedHtml, /<iframe[^>]*\ssrc=/);
    found = true;
  }
  assert.ok(found, 'the static ZIP must carry the page containing the hosted form');
});

test('the same packaged plan delivers ordinarily in explicit consent-off mode', async () => {
  const plan = (await provider()).plan({ slug: 'contact', config: { url: publicUrl } });
  const html = widget(plan, true);
  assert.ok(html.includes(`<iframe src="${publicUrl}?embedded=true"`));
  assert.match(html, /If this form does not open, open it on Google or contact the site owner\./);
  assert.ok(downloadForms({ html, page: '/contact', sourceEdits }).html.includes(html));
});


test('native form occurrence IDs use the current host UUID source', t => {
  t.mock.method(crypto, 'randomUUID', () => '00000000-0000-4000-8000-000000000001');
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const render = () => renderWidgetIr({ componentId: 'contact-form', props: {
    slug: 'native', fields: [{ id: 'message', type: 'textarea', label: 'Message', required: true }],
  } });
  assert.match(render(), /widget-contact-00000000-0000-4000-8000-000000000001/);
  assert.equal(render(), render());
});

test('two static form exports agree when time and occurrence identifiers are controlled', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-05T00:00:00Z').getTime() });
  t.mock.method(crypto, 'randomUUID', () => '00000000-0000-4000-8000-000000000001');
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const plan = (await provider()).plan({ slug: 'contact', config: { url: publicUrl } });
  const exportOnce = async () => {
    const native = renderWidgetIr({ componentId: 'contact-form', props: { slug: 'native', fields: [
      { id: 'message', type: 'textarea', label: 'Message', required: true },
    ] } });
    const html = downloadForms({ html: exportHtml({ html: `<!doctype html><html><head></head><body>${native}${widget(plan)}</body></html>`, stripNativeFormTools }), page: '/contact', sourceEdits }).html;
    const archive = await buildStaticSiteZip({ copy: {
      filename: 'repeat-static.zip', siteSlug: 'fixture',
      metadata: { exportedAt: new Date().toISOString(), theme: 'fixture', routes: ['/contact'], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } },
      files: [{ path: 'contact/index.html', content: Buffer.from(html) }],
    }, zip: zipFolderFiles });
    const files = new Map<string, string>();
    for await (const entry of createShareArchiveReader({ yauzl }).entries({ archive })) {
      if (entry.kind !== 'file') continue;
      const chunks: Buffer[] = [];
      for await (const chunk of entry.openReadStream({})) chunks.push(Buffer.from(chunk));
      files.set(entry.entryPath, Buffer.concat(chunks).toString());
    }
    return files;
  };
  const first = await exportOnce(), second = await exportOnce();
  assert.deepEqual(second, first);
  const page = [...first].find(([name]) => name.endsWith('/contact/index.html'))?.[1];
  assert.ok(page?.includes('widget-contact-00000000-0000-4000-8000-000000000001'));
  assert.ok(page?.includes(publicUrl));
});
