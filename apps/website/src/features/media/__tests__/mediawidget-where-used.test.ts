import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
/** Slug-aware where-used including fresh post content absent from the entry reference index. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Clock } from '@jini-ai/core/primitives';
import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import { findMediaWhereUsed } from '@jini-ai/cms/media/site/where-used';
import { purgeMedia } from '@jini-ai/cms/media/site/purge-media';
import { extractEntryRefs } from '@jini-ai/cms/widgets';
import { InMemoryEntryRefsRepo } from '@jini-ai/cms/widgets';
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createPost } from '@jini-ai/cms/posts/post-create';
import { InMemoryPostRepo } from '#src/features/post/index';
import { assertAdminResponse } from '#src/server/inbound/admin-http/http/__tests__/assert-admin-response';

test('usage queries canonical id and slug and combines indexed widgets with current raw and placement post bodies', async () => {
  const clock: Clock = { nowMs: () => Date.parse('2026-10-10T00:00:00.000Z') };
  const workspaceId = 'usage-ws', mediaRepo = new InMemoryVersionedMediaRepo({}), entryRefsRepo = new InMemoryEntryRefsRepo(), postRepo = new InMemoryPostRepo({});
  await entryRefsRepo.replaceForSource({ workspaceId, sourceEntryId: 'widget', refs: extractEntryRefs({ workspaceId, sourceEntryId: 'widget', sourceEntryType: 'widget', bodyJson: null, fieldsExt: { widget: { widgetType: 'media', config: { items: [{ slug: 'photo' }] } } } }) });
  const raw = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock, repo: postRepo, outbox: new InMemoryOutbox() }, input: { id: 'raw-post', workspaceId, title: 'Raw', slug: 'raw', actorId: 'owner', bodyJson: { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { widgetEntryId: 'w', placementId: 'p', content: { html: '<img data-media-slug="photo">' } } }] } } });
  const placed = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock, repo: postRepo, outbox: new InMemoryOutbox() }, input: { id: 'placed-post', workspaceId, title: 'Placed', slug: 'placed', actorId: 'owner', bodyJson: { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { widgetEntryId: 'w', placementId: 'p', content: { items: [{ slug: 'photo' }] } } }] } } });
  const usage = await findMediaWhereUsed({ deps: { entryRefsRepo, postRepo, mediaRepo }, input: { workspaceId, mediaId: 'canonical-photo', slug: 'photo' } });
  assert.deepEqual(usage.references.map(ref => ref.sourceEntryId).sort(), [raw.post.id, placed.post.id, 'widget'].sort());
  assert.equal(usage.count, 3);
  const other = await findMediaWhereUsed({ deps: { entryRefsRepo, postRepo, mediaRepo }, input: { workspaceId: 'other', mediaId: 'canonical-photo', slug: 'photo' } });
  assert.equal(other.count, 0);
});

test('usage tool matches the route, which requires workspace and media.read before lookup', async () => {
  const { registerAdminMediaWhereUsedRoute } = await import('#src/server/runtime/composition/modules/media');
  const { InMemoryVersionedMediaRepo } = await import("@jini-ai/cms/media");
  let handler: (req: any, res: any) => Promise<void> = async () => {};
  let reads = 0, allowed = false, status = 200, body: any;
  class MediaRepo extends InMemoryVersionedMediaRepo { override async findById(input: Parameters<InstanceType<typeof InMemoryVersionedMediaRepo>['findById']>[0]) { reads++; return super.findById(input); } }
  const mediaRepo = new MediaRepo({});
  const entryRefsRepo = new InMemoryEntryRefsRepo(), postRepo = new InMemoryPostRepo({});
  const app = { get: (_path: string, fn: typeof handler) => { handler = fn; } } as unknown as Parameters<typeof registerAdminMediaWhereUsedRoute>[0]['app'];
  registerAdminMediaWhereUsedRoute({ errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: 'ws', mediaRepo, entryRefsRepo, postRepo, authorize: async () => ({ allowed, reason: allowed ? 'matched' : 'insufficient_permission' }) } });
  // A fresh response per request: the reporter reports one failure per response object.
  const response = () => {
    const res = { req: { method: 'GET', route: { path: '/api/admin/v1/workspaces/:workspaceId/media/:mediaId/where-used' } },
      locals: { principal: { id: 'owner', kind: 'user' } }, status: (code: number) => { status = code; return res; }, json: (value: unknown) => { body = value; return res; } };
    return res;
  };
  await handler({ params: { workspaceId: 'other', mediaId: 'm' } }, response());
  assert.equal(status, 404); assert.equal(reads, 0);
  await handler({ params: { workspaceId: 'ws', mediaId: 'm' } }, response());
  assert.equal(status, 403); assert.equal(body.code, 'FORBIDDEN'); assert.equal(reads, 0);
  allowed = true;
  await handler({ params: { workspaceId: 'ws', mediaId: 'm' } }, response());
  assert.equal(status, 404); assert.equal(reads, 1);
  await mediaRepo.save({ id: 'm', workspaceId: 'ws', slug: 'photo', title: 'Photo', alt: '', caption: '', credit: '', source: { sha256: 'photo-sha' }, status: 'active', createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z', version: 1, width: null, height: null, cssClass: null, htmlAttributes: null });
  await entryRefsRepo.replaceForSource({ workspaceId: 'ws', sourceEntryId: 'widget', refs: extractEntryRefs({
    workspaceId: 'ws', sourceEntryId: 'widget', sourceEntryType: 'widget', bodyJson: null,
    fieldsExt: { widget: { widgetType: 'media', config: { items: [{ slug: 'photo' }] } } },
  }) });
  await handler({ params: { workspaceId: 'ws', mediaId: 'm' } }, response());
  assert.equal(body.mediaId, 'm');
  assert.equal(body.whereUsed.count, 1);
  const { buildMediaUsageRegistrations } = await import('../tool-registrations.js');
  const registrations = buildMediaUsageRegistrations({ workspaceId: 'ws', mediaRepo,
    authorize: async () => ({ allowed: true, reason: 'matched' }),
    findWhereUsed: input => findMediaWhereUsed({ deps: { entryRefsRepo, postRepo, mediaRepo }, input }),
  });
  const tool = registrations.find(registration => registration.descriptor.id === 'media_where_used');
  assert.ok(tool);
  assert.deepEqual(await tool.handler({ principal: { id: 'owner' }, input: { mediaId: 'm' } } as never), body);

  mediaRepo.findById = async () => { throw new Error('read failure'); };
  await handler({ params: { workspaceId: 'ws', mediaId: 'm' } }, response());
  // Shared admin failure envelope: exact route-owned copy and incident details, with a private cause.
  assert.equal(status, 500); assertAdminResponse({ actual: body, expected: { error: 'internal error', code: 'INTERNAL_ERROR' } }, {
    failure: { message: 'The media could not be loaded.', action: 'Try loading them again. If it still fails, copy details and report this problem.', step: 'Load media' },
  });
});

// Exercise the purge adapter, not a second copy of the scanner or deletion ladder.
test('Tovu purge refuses retired slug references from current post bodies and succeeds after removal', async () => {
  const { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryBlobStore } = await import('@jini-ai/cms/media');
  const workspaceId = 'purge-ws', entryRefsRepo = new InMemoryEntryRefsRepo(), postRepo = new InMemoryPostRepo({});
  const mediaRepo = new InMemoryVersionedMediaRepo({});
  const deps = { entryRefsRepo, postRepo, mediaRepo, blobRepo: new InMemoryAssetBlobRepo({}), renditionRepo: new InMemoryAssetRenditionRepo({}), blobStore: new InMemoryBlobStore(), clock: { nowMs: () => Date.now() } };
  await mediaRepo.save({ id: 'asset', workspaceId, slug: 'photo', title: 'Photo', alt: '', caption: '', credit: '', source: { sha256: 'sha' }, status: 'trashed', createdAt: '2026-10-17T00:00:00.000Z', updatedAt: '2026-10-17T00:00:00.000Z', version: 1, width: null, height: null, cssClass: null, htmlAttributes: null });
  const { post } = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock: { nowMs: () => 0 }, repo: postRepo, outbox: new InMemoryOutbox() }, input: { id: 'ref-post', workspaceId, title: 'Referencing post', slug: 'ref-post', actorId: 'owner', bodyJson: { type: 'doc', content: [{ type: 'image', attrs: { src: '/m/photo' } }] } } });
  // Use the same raw-HTML placement format as the existing scanner contract above.
  await postRepo.save({ ...post, bodyJson: { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { widgetEntryId: 'w', placementId: 'p', content: { html: '<img data-media-slug="photo">' } } }] } });
  const asset = await mediaRepo.findById({ workspaceId, id: 'asset' });
  assert.ok(asset);
  await mediaRepo.saveIfVersion({ record: { ...asset, slug: 'renamed', version: 2 }, ifVersion: asset.version });
  const input = { workspaceId, id: 'asset' };
  await assert.rejects(purgeMedia({ deps, input }), (error: unknown) => error instanceof Error && error.message.includes('still referenced'));
  assert.ok(await mediaRepo.findById(input));
  await postRepo.save({ ...post, bodyJson: { type: 'doc', content: [] } });
  assert.deepEqual(await purgeMedia({ deps, input }), { purged: true });
  assert.equal(await mediaRepo.findById(input), null);
});

test('usage reports an html-format post body under bodyHtml and never counts a soft-deleted post', async () => {
  const clock: Clock = { nowMs: () => Date.parse('2026-10-10T00:00:00.000Z') };
  const workspaceId = 'usage-html-ws', seedRepo = new InMemoryPostRepo({});
  const embed = { type: 'doc', content: [{ type: 'widgetEmbed', attrs: { widgetEntryId: 'w', placementId: 'p', content: { html: '<img data-media-slug="photo">' } } }] };
  const html = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock, repo: seedRepo, outbox: new InMemoryOutbox() }, input: { id: 'html-post', workspaceId, title: 'Html', slug: 'html', actorId: 'owner', bodyJson: embed } });
  const gone = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock, repo: seedRepo, outbox: new InMemoryOutbox() }, input: { id: 'gone-post', workspaceId, title: 'Gone', slug: 'gone', actorId: 'owner', bodyJson: embed } });
  const posts = [{ ...html.post, bodyFormat: 'html' as const }, { ...gone.post, deletedAt: '2026-10-11T00:00:00.000Z' }];
  const usage = await findMediaWhereUsed({ deps: { entryRefsRepo: new InMemoryEntryRefsRepo(), postRepo: { list: async () => posts }, mediaRepo: new InMemoryVersionedMediaRepo({}) }, input: { workspaceId, mediaId: 'canonical-photo', slug: 'photo' } });
  assert.equal(usage.count, 1);
  assert.deepEqual(usage.references.map(ref => [ref.sourceEntryId, ref.fieldPath, ref.targetId]), [['html-post', 'bodyHtml', 'canonical-photo']]);
});

test('cleanup usage includes restorable posts when requested and purge refuses their media', async () => {
  const { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryBlobStore } = await import('@jini-ai/cms/media');
  const workspaceId = 'trash-usage', postRepo = new InMemoryPostRepo({}), mediaRepo = new InMemoryVersionedMediaRepo({});
  const entryRefsRepo = new InMemoryEntryRefsRepo();
  const { post } = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, clock: { nowMs: () => 0 }, repo: postRepo, outbox: new InMemoryOutbox() }, input: { id: 'restorable', workspaceId, title: 'Trash', slug: 'trash', actorId: 'owner', bodyJson: { type: 'doc', content: [{ type: 'image', attrs: { assetId: 'asset' } }] } } });
  await postRepo.save({ ...post, deletedAt: '2026-10-10T00:00:00Z' });
  const deps = { postRepo, mediaRepo, entryRefsRepo, blobRepo: new InMemoryAssetBlobRepo({}), renditionRepo: new InMemoryAssetRenditionRepo({}), blobStore: new InMemoryBlobStore(), clock: { nowMs: () => 0 } };
  await mediaRepo.save({ id: 'asset', workspaceId, slug: 'photo', title: '', alt: '', caption: '', credit: '', source: { sha256: 'sha' }, status: 'trashed', createdAt: 'now', updatedAt: 'now', version: 1, width: null, height: null, cssClass: null, htmlAttributes: null });
  const usage = await findMediaWhereUsed({ deps, input: { workspaceId, mediaId: 'asset', slug: 'photo' } }, { includeTrashed: true });
  assert.deepEqual(usage.references.map(row => row.sourceEntryId), ['restorable']);
  await assert.rejects(purgeMedia({ deps, input: { workspaceId, id: 'asset' } }), /still referenced/);
  assert.ok(await mediaRepo.findById({ workspaceId, id: 'asset' }));
});
