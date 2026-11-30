import assert from 'node:assert/strict';
import test from 'node:test';
import { RESERVED_SEGMENTS } from '@jini-ai/cms/routing/site/reserved-paths';
import { createPost } from '@jini-ai/cms/posts/post-create';
import { InMemoryPostRepo } from '#src/features/post/repo.memory';
import { createPrivacyPageCheck } from '#src/server/inbound/public-http/middleware/site-consent';
import { consentFixture } from './fixture.js';

async function privacyFixture(_required: Record<string, never>, _optional = {}) {
  const repo = new InMemoryPostRepo({});
  const { post } = await createPost({
    deps: { repo, reservedSegments: RESERVED_SEGMENTS, clock: { nowMs: () => 0 } },
    input: { workspaceId: 'ws', id: 'policy', kind: 'page', slug: 'privacy', title: 'Privacy Policy', status: 'published' },
  });
  const check = createPrivacyPageCheck({ deps: { postRepo: repo, workspaceId: 'ws' } });
  return { repo, post, check };
}

for (const [label, raw] of [
  ['members', '{"visibility":"members"}'],
  ['paid', '{"visibility":"paid"}'],
  ['tiers', '{"visibility":"tiers","tierIds":["supporter"]}'],
  ['unknown visibility', '{"visibility":"internal"}'],
  ['invalid JSON', '{'],
  ['JSON null', 'null'],
  ['JSON array', '[]'],
  ['JSON primitive', 'true'],
  ['missing visibility', '{}'],
] as const) {
  test(`local privacy policy with ${label} access cannot pass consent readiness`, async () => {
    const f = await privacyFixture({});
    assert.equal(await f.check({ url: '/privacy' }), true, 'precondition: an ungated policy is usable');
    await f.repo.save({ ...f.post, memberAccessJson: raw });
    assert.equal(await f.check({ url: '/privacy' }), false, 'every anonymous visitor needs access to the linked policy');
    assert.equal((await f.repo.findById({ workspaceId: 'ws', id: f.post.id }))?.memberAccessJson, raw,
      'checking consent must preserve the owner\'s content access setting');
  });
}

test('local public privacy policies retain legacy empty access values and workspace isolation', async () => {
  const f = await privacyFixture({});
  for (const raw of [null, '', '{"visibility":"public"}']) {
    await f.repo.save({ ...f.post, memberAccessJson: raw });
    assert.equal(await f.check({ url: '/privacy' }), true);
    assert.equal(await f.check({ url: '/privacy/' }), true);
  }
  const otherSite = createPrivacyPageCheck({ deps: { postRepo: f.repo, workspaceId: 'other-site' } });
  assert.equal(await otherSite({ url: '/privacy' }), false);
});

test('member-gating the policy after draft review blocks publication until anonymous access is restored', async t => {
  const f = consentFixture({ t });
  const privacy = await privacyFixture({});
  f.ports.privacyPageExists = privacy.check;
  const draft = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null });
  await privacy.repo.save({ ...privacy.post, memberAccessJson: '{"visibility":"members"}' });
  const readiness = await f.service.readiness({ principalId: 'owner', config: f.config });
  assert.equal(readiness.ready, false);
  assert.ok(readiness.blockingProblems.some(problem => problem.code === 'PRIVACY_PAGE_MISSING'));
  await assert.rejects(f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: null }),
    { name: 'ToolInputError', message: 'Publish the linked privacy page before enabling consent.' });
  assert.equal(await f.store.readPublished({}), null, 'a refused publication must leave the public policy untouched');
  assert.equal((await f.store.read({})).draft?.id, draft.revision.id, 'the reviewed draft remains available');
  await privacy.repo.save({ ...privacy.post, memberAccessJson: '{"visibility":"public"}' });
  assert.equal((await f.service.readiness({ principalId: 'owner', config: f.config })).ready, true);
  await f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: null });
  assert.equal((await f.store.readPublished({}))?.id, draft.revision.id);
});
