// First: the build's composed plugin bundle and an isolated catalog home, before any app module.
import '../../features/agent-plugins/__tests__/fixtures/composed-bundle-env.js';
import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createContributionRegistry, createToolRegistry, type ToolExecutionOptions } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createRandomUuidGenerator, createSystemClock } from '@jini-ai/platform/system';
import { MAGIC_LINK_PER_EMAIL, createRateLimiter } from '../../contracts/core/rate-limit/rate-limit.js';
import { createRouteDeps } from '../../server/runtime/composition/app.js';
import { installFirstPartyToolContributors } from '../../server/runtime/composition/tool-catalog-manifest.js';
import { buildAssistantToolRegistrations } from '../tool-registrations.js';
import type { DerivedToolContributor, ToolContributor } from '../index.js';

/** @file The engine marks these four for the executor's own approval, which nothing on this site
 * answers. Each runs here through the registered tool and the real executor. */

/** The chat's full registered path over in-memory site storage, with one member and a share backend. */
async function site() {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const deps = createRouteDeps();
  await Promise.all([deps.identityReady, deps.siteTitleReady]);
  const revoked: unknown[] = [];
  const siteShareBackend = { revoke: async (input: unknown) => { revoked.push(input); return { shareId: 'share-1', status: 'revoked' }; } };
  // The in-memory site has no Trash; this stands in for the site's own member removal.
  const removed: string[] = [];
  const removeMember = async ({ id }: { id: string }) => { removed.push(id); return { ok: true }; };
  const routeDeps = { ...deps, siteShareBackend, removeMember, magicLinkPerEmailLimiter: createRateLimiter({ profile: MAGIC_LINK_PER_EMAIL, clock: deps.clock }) };
  await deps.memberRepo.save({ id: 'member-1', workspaceId: deps.workspaceId, email: 'member@example.test', status: 'active',
    createdAt: deps.clock.nowIso(), updatedAt: deps.clock.nowIso(), version: 1 });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const registry = createToolRegistry({});
  for (const registration of buildAssistantToolRegistrations(routeDeps as unknown as Parameters<typeof buildAssistantToolRegistrations>[0],
    { surfaces: { surfaceExchanges }, options: { contributions } })) registry.register(registration);
  const executor = createToolExecutor({ registry });
  const call = async ({ toolId, input, principalId, decision = 'confirm' }: { toolId: string; input: object; principalId: string; decision?: 'confirm' | 'cancel' }) => {
    const cards: string[] = [];
    const emitSurface: NonNullable<ToolExecutionOptions['emitSurface']> = async (emission) => {
      const html = (emission.payload as { resource?: { resource?: { text?: string } } }).resource?.resource?.text ?? '';
      const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
      if (!exchangeId) return;
      cards.push(html);
      setImmediate(() => surfaceExchanges.deliver({ exchangeId, principalId, params: { decision } }, { toolId }));
    };
    // A parked call ends as cancelled here instead of holding the suite for the approval's 30 minutes.
    const result = await executor.execute({ toolId, principal: { id: principalId }, run: { id: 'run' }, input }, { emitSurface, signal: AbortSignal.timeout(10_000) });
    return { result, cards };
  };
  const member = () => deps.memberRepo.findById({ workspaceId: deps.workspaceId, id: 'member-1' });
  const subscriptions = async () => (await deps.newsletterSubscriptionRepo.list({ workspaceId: deps.workspaceId, listId: 'list-1' })).items;
  return { call, member, removed, revoked, subscriptions, owner: await deps.ownerPrincipalId };
}

for (const toolId of ['members_delete', 'members_disable', 'members_enable']) {
  test(`${toolId} finishes without a card, as it did before the engine flag`, async () => {
    const host = await site();
    const { result, cards } = await host.call({ toolId, input: { memberId: 'member-1' }, principalId: host.owner });
    assert.equal(result.status, 'completed', String(result.error));
    assert.equal(cards.length, 0);
    assert.deepEqual(host.removed, toolId === 'members_delete' ? ['member-1'] : []);
  });

  test(`${toolId} still refuses a caller without permission`, async () => {
    const host = await site();
    const before = await host.member();
    const { result, cards } = await host.call({ toolId, input: { memberId: 'member-1' }, principalId: 'nobody' });
    assert.equal(result.status, 'failed');
    assert.match(String(result.error), /not authorized|FORBIDDEN/i);
    assert.equal(cards.length, 0);
    assert.deepEqual(await host.member(), before, 'the member is unchanged');
    assert.deepEqual(host.removed, []);
  });
}

for (const decision of ['cancel', 'confirm'] as const) {
  test(`site_share_revoke shows one delete card and ${decision === 'confirm' ? 'runs after a yes' : 'does nothing when declined'}`, async () => {
    const host = await site();
    const { result, cards } = await host.call({ toolId: 'site_share_revoke', input: { shareId: 'share-1' }, principalId: host.owner, decision });
    assert.equal(result.status, 'completed', String(result.error));
    assert.equal(cards.length, 1);
    assert.match(cards[0]!, /Revoke the export link and delete the ZIP/);
    assert.equal(host.revoked.length, decision === 'confirm' ? 1 : 0);
  });
}

test('a batch of subscriptions asks once per item, and a declined item writes nothing', async () => {
  const host = await site();
  const item = { listId: 'list-1', subscriberId: 'member-1' };
  const { result, cards } = await host.call({ toolId: 'newsletter_create_subscription', input: { items: [item, item] }, principalId: host.owner, decision: 'cancel' });
  assert.equal(result.status, 'completed', String(result.error));
  assert.equal(cards.length, 2);
  assert.deepEqual(await host.subscriptions(), []);
});
