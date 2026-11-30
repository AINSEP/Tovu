/** Anonymous privacy navigation through real public routes; DOM parsing never executes scripts. */
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivacyPageCheck } from '#src/server/inbound/public-http/middleware/site-consent';
import { ensureSiteConsentPrivacy } from '#src/server/runtime/composition/site-consent';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { assertDefaultConsentPage } from '#src/server/__tests__/helpers/default-consent-page';
import { registerResolvePhase } from '#src/platform/routing/adapter';
import { addRouteContent, followBannerPrivacy, OWNER_POLICY, privacyRouteFixture, THEME_POLICY } from './helpers/consent-privacy-route.fixture.js';

test('bootstrap creates an anonymous editable privacy Page and the enabled banner follows its stored link', async t => {
  const f = await privacyRouteFixture({ t });
  assert.equal(f.config.enabled, false, 'bootstrap preserves the later default-OFF decision');
  const before = await dispatchHttpRequest({ app: f.app, method: 'GET', url: '/consent-proof' });
  assert.equal(before.status, 200);
  assertDefaultConsentPage({ html: before.body });
  assert.equal(f.page.kind, 'page');
  assert.equal(f.page.status, 'published');
  assert.equal(f.page.bodyFormat, 'html');
  assert.match(f.page.bodyHtml!, /data-agent-element="privacy-policy"/);
  await f.publish({});
  const { href, response } = await followBannerPrivacy(f);
  assert.equal(href, f.config.privacyPolicyUrl);
  assert.equal(response.status, 200);
  assert.match(String(response.headers['content-type']), /text\/html/);
  assert.match(response.body, /data-agent-element="privacy-policy"/);
  assert.doesNotMatch(response.body, new RegExp(THEME_POLICY), 'the stored CMS Page wins by default');
  // Reopening a site must not overwrite the ordinary editable policy with another seed.
  const store = f.deps.pagesHtmlStore({ workspaceId: f.deps.workspaceId, postId: f.page.id, actorId: f.principalId });
  await store.read();
  await store.write({ html: `<main>${OWNER_POLICY}</main>` });
  const edited = await f.deps.postRepo.findById({ workspaceId: f.deps.workspaceId, id: f.page.id });
  await ensureSiteConsentPrivacy({ deps: Promise.resolve(f.deps) });
  assert.deepEqual(await f.deps.postRepo.findById({ workspaceId: f.deps.workspaceId, id: f.page.id }), edited);
  assert.match((await followBannerPrivacy(f)).response.body, new RegExp(OWNER_POLICY));
});

test('bootstrap collision selects another privacy slug and the banner reaches that exact Page', async t => {
  const f = await privacyRouteFixture({ t }, { collision: true });
  const unrelated = await f.deps.postRepo.findBySlug({ workspaceId: f.deps.workspaceId, slug: 'privacy' });
  assert.ok(unrelated);
  assert.equal(unrelated.kind, 'post');
  assert.equal(f.config.privacyPolicyUrl, '/privacy-policy');
  await f.publish({});
  const { href, response } = await followBannerPrivacy(f);
  assert.equal(href, '/privacy-policy');
  assert.equal(response.status, 200);
  assert.match(response.body, /data-agent-element="privacy-policy"/);
  assert.doesNotMatch(response.body, /Unrelated article/);
  assert.deepEqual(await f.deps.postRepo.findById({ workspaceId: f.deps.workspaceId, id: unrelated.id }), unrelated);
});

for (const overridesThemePage of [null, true, false] as const) {
  test(`privacy navigation respects the stored theme collision choice ${overridesThemePage}`, async t => {
    const f = await privacyRouteFixture({ t });
    await f.deps.postRepo.save({ ...f.page, overridesThemePage });
    await f.publish({});
    const { href, response } = await followBannerPrivacy(f);
    assert.equal(href, '/privacy');
    assert.equal(response.status, 200);
    if (overridesThemePage === false) {
      assert.match(response.body, new RegExp(THEME_POLICY));
      assert.doesNotMatch(response.body, /data-agent-element="privacy-policy"/);
    } else {
      assert.match(response.body, /data-agent-element="privacy-policy"/);
      assert.doesNotMatch(response.body, new RegExp(THEME_POLICY));
    }
    assert.equal((await f.deps.postRepo.findById({ workspaceId: f.deps.workspaceId, id: f.page.id }))?.overridesThemePage,
      overridesThemePage, 'consent never changes the owner\'s collision decision');
  });
}

test('an unpublished theme policy cannot hide the published CMS privacy Page even with a theme-wins choice', async t => {
  const f = await privacyRouteFixture({ t });
  const theme = f.deps.themes[0]!;
  f.deps.themes = [{ ...theme, manifest: { ...theme.manifest, publishedPages: [] } }];
  await f.deps.postRepo.save({ ...f.page, overridesThemePage: false });
  await f.publish({});
  const { response } = await followBannerPrivacy(f);
  assert.equal(response.status, 200);
  assert.match(response.body, /data-agent-element="privacy-policy"/);
  assert.doesNotMatch(response.body, new RegExp(THEME_POLICY));
});

test('an override redirect takes precedence over the banner privacy Page and its anonymous destination renders', async t => {
  const f = await privacyRouteFixture({ t });
  await addRouteContent({ deps: f.deps, slug: 'legal', title: 'Legal policy', html: `<main>${OWNER_POLICY}</main>` });
  await f.publish({});
  t.after(registerResolvePhase({ phase: 'pre_content', resolver: async pathname => pathname === '/privacy'
    ? { kind: 'redirect', location: '/legal', statusCode: 302 } : null }));
  const { href, response } = await followBannerPrivacy(f);
  assert.equal(href, '/privacy');
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/legal');
  const destination = await dispatchHttpRequest({ app: f.app, method: 'GET', url: String(response.headers.location) });
  assert.equal(destination.status, 200);
  assert.match(destination.body, new RegExp(OWNER_POLICY));
  assert.doesNotMatch(destination.body, /data-agent-element="privacy-policy"/);
});

test('an override privacy redirect to restricted content preserves the anonymous access gate', async t => {
  const f = await privacyRouteFixture({ t });
  const destination = await addRouteContent({ deps: f.deps, slug: 'legal', title: 'Legal policy', html: `<main>${OWNER_POLICY}</main>` });
  await f.publish({});
  await f.deps.postRepo.save({ ...destination, memberAccessJson: '{"visibility":"members"}' });
  t.after(registerResolvePhase({ phase: 'pre_content', resolver: async pathname => pathname === '/privacy'
    ? { kind: 'redirect', location: '/legal', statusCode: 302 } : null }));
  const { response } = await followBannerPrivacy(f);
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/legal');
  const denied = await dispatchHttpRequest({ app: f.app, method: 'GET', url: String(response.headers.location) });
  assert.equal(denied.status, 404);
  assert.doesNotMatch(denied.body, new RegExp(OWNER_POLICY));
  assert.doesNotMatch(denied.body, /data-agent-element="privacy-policy"/);
});

test('a fallback redirect does not replace the published privacy Page or its chosen theme page', async t => {
  const f = await privacyRouteFixture({ t });
  await f.publish({});
  t.after(registerResolvePhase({ phase: 'post_content', resolver: async pathname => pathname === '/privacy'
    ? { kind: 'redirect', location: '/missing-policy', statusCode: 301 } : null }));
  const first = await followBannerPrivacy(f);
  assert.equal(first.response.status, 200);
  assert.equal(first.response.headers.location, undefined);
  assert.match(first.response.body, /data-agent-element="privacy-policy"/);
  await f.deps.postRepo.save({ ...f.page, overridesThemePage: false });
  const theme = await followBannerPrivacy(f);
  assert.equal(theme.response.status, 200);
  assert.equal(theme.response.headers.location, undefined);
  assert.match(theme.response.body, new RegExp(THEME_POLICY));
});

test('a fallback redirect is followed once the linked CMS and theme privacy pages are both unavailable', async t => {
  const f = await privacyRouteFixture({ t });
  await addRouteContent({ deps: f.deps, slug: 'legal', title: 'Legal policy', html: `<main>${OWNER_POLICY}</main>` });
  await f.publish({});
  const theme = f.deps.themes[0]!;
  f.deps.themes = [{ ...theme, manifest: { ...theme.manifest, publishedPages: [] } }];
  await f.deps.postRepo.save({ ...f.page, status: 'draft' });
  t.after(registerResolvePhase({ phase: 'post_content', resolver: async pathname => pathname === '/privacy'
    ? { kind: 'redirect', location: '/legal', statusCode: 301 } : null }));
  const { response } = await followBannerPrivacy(f);
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/legal');
  const destination = await dispatchHttpRequest({ app: f.app, method: 'GET', url: String(response.headers.location) });
  assert.equal(destination.status, 200);
  assert.match(destination.body, new RegExp(OWNER_POLICY));
  assert.equal(await createPrivacyPageCheck({ deps: f.deps })({ url: f.config.privacyPolicyUrl }), false,
    'row readiness remains conservative; a redirect does not silently substitute another policy');
});

for (const access of [
  { visibility: 'members' }, { visibility: 'paid' }, { visibility: 'tiers', tierIds: ['supporter'] },
] as const) {
  test(`privacy restricted to ${access.visibility} after consent publication denies anonymous navigation and republishing`, async t => {
    const f = await privacyRouteFixture({ t });
    const revisionId = await f.publish({});
    assert.equal((await followBannerPrivacy(f)).response.status, 200, 'control: the policy was readable when consent was enabled');
    const request = { principalId: f.principalId, path: '/consent-proof', config: { ...f.config, enabled: true } };
    assert.equal((await f.service.readiness(request)).ready, true, 'control: unrelated readiness checks succeed');
    const restricted = { ...f.page, memberAccessJson: JSON.stringify(access) };
    await f.deps.postRepo.save(restricted);
    const { href, response } = await followBannerPrivacy(f);
    assert.equal(href, f.config.privacyPolicyUrl, 'publication keeps the owner\'s configured link');
    assert.equal(response.status, 404);
    assert.doesNotMatch(response.body, /data-agent-element="privacy-policy"/);
    assert.doesNotMatch(response.body, new RegExp(THEME_POLICY), 'denial must not fall back to the colliding public theme policy');
    const check = createPrivacyPageCheck({ deps: f.deps });
    assert.equal(await check({ url: href }), false);
    const readiness = await f.service.readiness(request);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.blockingProblems.some(problem => problem.code === 'PRIVACY_PAGE_MISSING'));
    await assert.rejects(f.service.publish({ principalId: f.principalId, draftId: revisionId, expectedPublishedId: revisionId }),
      { name: 'ToolInputError', message: 'Publish the linked privacy page before enabling consent.' });
    assert.equal((await f.deps.consentStore!.readPublished({}))?.id, revisionId);
    assert.deepEqual(await f.deps.postRepo.findById({ workspaceId: f.deps.workspaceId, id: f.page.id }), restricted);
    await f.deps.postRepo.save({ ...restricted, memberAccessJson: '{"visibility":"public"}' });
    assert.equal(await check({ url: href }), true);
    assert.equal((await followBannerPrivacy(f)).response.status, 200);
    assert.equal((await f.service.readiness(request)).ready, true);
  });
}
