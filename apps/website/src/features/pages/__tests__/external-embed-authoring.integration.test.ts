import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { contributeSitePagesTools, type PagesToolDeps } from "#src/features/pages/tool-host";
import { readPageTheme, type PageThemeDeps } from "#src/features/theme/index";
import { createPageHtmlStatements } from "#src/features/pages/html-document-store.sqlite";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import { pageHtmlChangeTestDeps } from "./page-html-change-test-deps.js";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import '../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { freshSqliteContentKernel } from '../../../platform/db/kernel/__tests__/dialect-matrix.js';
import { postRepoFor } from '../../post/repo.js';
import { SqlPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store";

test('H2: guidance points to plugin embeds, and owner-authorized page HTML is still saved unchanged', async t => {
  const kernel = freshSqliteContentKernel();
  t.after(() => kernel.close());
  const clock = { nowMs: () => Date.parse('2026-10-31T00:00:00Z') };
  await kernel.run(q => q.insertInto('posts').values({ id: 'booking', workspace_id: 'site', title: 'Book', slug: 'book', kind: 'page', body_format: 'html', body_html: '<section data-agent-element="booking"></section>', body_json: null, status: 'draft', updated_at: '2026-10-31T00:00:00Z', version: 1, ext: '{}' }).execute());
  const deps = { workspaceId: 'site', authorize: async () => ({ allowed: true as const, reason: 'matched' as const }), postRepo: postRepoFor({ kernel, mediaAccessEvidence: createMediaAccessEvidence() }, {}), ...pageHtmlChangeTestDeps(), pagesHtmlStore: (scope: { workspaceId: string; postId: string }) => new SqlPagesHtmlDocumentStore({ scope, deps: { statements: createPageHtmlStatements({ kernel }), clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} }) };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock,
    idGenerator: { newId: () => crypto.randomUUID() }, defaultChannel: "mcp-ui" });
  const tools = contributeSitePagesTools<PagesToolDeps & PageThemeDeps>({ readTheme: readPageTheme }).build(deps, { surfaceExchanges });
  const embed = '<div class="vendor-inline-widget" data-url="https://book.vendor.test/owner/meeting"></div><script async src="https://assets.vendor.test/widget.js"></script>';
  const context = (input: unknown) => ({ executionId: crypto.randomUUID(), principal: { id: 'owner' }, run: { id: 'chat' }, input, signal: new AbortController().signal });
  for (const name of ['pages_write_html', 'pages_write_region']) {
    const tool = tools.find(entry => entry.descriptor.id === name)!;
    assert.ok(tool.descriptor.description);
    assert.match(tool.descriptor.description, /no <script src>/i, 'raw external scripts stay out of the assistant page guidance');
    assert.match(tool.descriptor.description, /holds remote scripts and frames until the visitor allows marketing cookies/, "the guidance names the public consent behavior");
    assert.match(tool.descriptor.description, /plugin's embed/, 'the model learns the supported path');
    assert.doesNotMatch(tool.descriptor.description, /calendly/i, 'no vendor belongs in core guidance');
    const html = name === 'pages_write_html' ? embed : embed.replace('widget.js', 'new-widget.js');
    const version = name === 'pages_write_html' ? 1 : 2;
    const input = name === 'pages_write_html'
      ? { id: 'booking', expectedVersion: version, html: `<section data-agent-element="booking">${html}</section>` }
      : { id: 'booking', expectedVersion: version, regionId: 'booking', html };
    await assert.rejects(tool.handler(context(input), {}), /require approval/);
    const result = await tool.handler(context(input), { emitSurface: async emission => {
      const row = await kernel.run(q => q.selectFrom('posts').select('version').where('id', '=', 'booking').executeTakeFirstOrThrow());
      assert.equal(row.version, version);
      const resource = (emission.payload as { resource: { resource: { uri: string } } }).resource.resource;
      const exchangeId = resource.uri.split('/').at(-1)!;
      const response = { exchangeId, principalId: 'owner', params: { decision: 'confirm' } };
      assert.equal(surfaceExchanges.deliver(response, { toolId: name }).ok, false);
      assert.deepEqual(surfaceExchanges.deliver(response, { toolId: 'markup_review_response' }), { ok: true });
    } }) as { written: boolean; warning: string };
    assert.equal(result.written, true);
    assert.match(result.warning, /load without asking visitors for cookie consent/);
    const saved = await kernel.run(q => q.selectFrom('posts').select(['body_html', 'body_format']).where('id', '=', 'booking').executeTakeFirstOrThrow());
    assert.equal(saved.body_format, 'html');
    assert.equal(saved.body_html, `<section data-agent-element="booking">${html}</section>`);
  }
  const denied = contributeSitePagesTools<PagesToolDeps & PageThemeDeps>({ readTheme: readPageTheme }).build({ ...deps, authorize: async () => ({ allowed: false, reason: 'insufficient_permission' }) }, undefined);
  for (const name of ['pages_write_html', 'pages_write_region']) {
    await assert.rejects(denied.find(tool => tool.descriptor.id === name)!.handler(context({ id: 'booking', regionId: 'booking', html: '<p>unauthorized</p>' }), {}));
  }
  assert.equal((await kernel.run(q => q.selectFrom('posts').select('body_html').where('id', '=', 'booking').executeTakeFirstOrThrow())).body_html, `<section data-agent-element="booking">${embed.replace('widget.js', 'new-widget.js')}</section>`);
});
