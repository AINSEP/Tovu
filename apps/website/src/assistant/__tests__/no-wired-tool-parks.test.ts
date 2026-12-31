// First: the fixture loads the build's composed plugin bundle before any app module.
import { realToolCatalog } from './real-tool-catalog.fixture.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ToolExecutionOptions, ToolRegistration, ToolRegistry } from '@jini-ai/core';
import type { PluginSdk, PluginToolContribution } from '@jini-ai/core/contracts/plugin-sdk';
import { createToolExecutor } from '@jini-ai/daemon';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createRandomUuidGenerator, createSystemClock } from '@jini-ai/platform/system';
import { createPluginContributionRegistry, InMemoryPluginActivationRepo } from '@jini-ai/plugins/host';
import { createTempSiteLayoutFixture, testSiteLayoutContext } from '#src/__tests__/fixtures/site-layout-context';
import { registerInstalledExtensionTools } from '../../server/runtime/composition/installed-extension-tools.js';
import { approvalClassAsks, toolApprovalPolicyFor } from '../assistant-tool-approval-policy.js';

/**
 * @file The site has no executor delegate. Only the reviewed reversible member actions can keep
 * a delegate-only flag. Permanent deletes and sends that require approval ask on the site's card.
 */

const WORKSPACE_ID = 'ws-gate';
const OWNER = 'owner';
const DESTROY = 'p_shop__clear_orders';
const SPEND = 'p_shop__order_prints';

async function catalogWithPluginTools(t: TestContext) {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const ran: string[] = [];
  const tool = (name: string, extra: Partial<PluginToolContribution>): PluginToolContribution => ({
    name, description: `Plugin tool ${name}`, inputSchema: { type: 'object' }, handler: async () => { ran.push(name); return { ok: true }; }, ...extra,
  });
  const contributions = createPluginContributionRegistry({});
  contributions.replace({ contributions: { pluginId: 'shop', sdk: {} as PluginSdk, routes: [], widgets: [],
    tools: [tool('clear_orders', { effect: 'destructive' }), tool('order_prints', { sideEffects: 'spends-money' })] } });
  const pluginActivationRepo = new InMemoryPluginActivationRepo();
  await pluginActivationRepo.save({ pluginId: 'shop', workspaceId: WORKSPACE_ID, version: '1.0.0', enabled: true, updatedAt: '2026-01-01T00:00:00.000Z' });
  const site = createTempSiteLayoutFixture({});
  t.after(site.cleanup);
  const { registry } = await realToolCatalog();
  await registerInstalledExtensionTools({ registry, log: '[gate-test]', deps: testSiteLayoutContext({
    ...site.deps, workspaceId: WORKSPACE_ID, authorize: async () => ({ allowed: true, reason: 'matched' }), postRepo: {},
    discoverPlugins: async () => [], pluginActivationRepo, pluginContributions: contributions, surfaces: { surfaceExchanges },
  }) as unknown as Parameters<typeof registerInstalledExtensionTools>[0]['deps'] });
  return { registry, surfaceExchanges, ran };
}

const DELEGATE_ONLY_MEMBER_ACTIONS = new Set(['members_delete', 'members_disable', 'members_enable']);

// These draw the site card from their own handler, so the card can quote what will be sent.
// `admin-access-approval.test.ts` proves each one asks and that only a yes runs it.
const HANDLER_CARD_SPENDERS = new Set(['assistant_test_saved_provider_connection']);

function parksOrNeverAsks({ descriptor }: { descriptor: ReturnType<ToolRegistry['list']>[number] }): boolean {
  if (descriptor.requiresConfirmation === true) {
    return descriptor.confirmationNeedsDelegate !== true || !DELEGATE_ONLY_MEMBER_ACTIONS.has(descriptor.id);
  }
  if (descriptor.sideEffects !== 'spends-money' && !descriptor.scheduledSpendApproval) return false;
  const policy = toolApprovalPolicyFor({ registration: { descriptor } as ToolRegistration });
  const card = HANDLER_CARD_SPENDERS.has(descriptor.id) ? 'plan' : 'policy';
  return policy.confirmation !== card || !approvalClassAsks({ class: policy.class });
}

test('no wired tool waits on the executor, and every one that spends money asks on the site card', async (t) => {
  const { registry } = await catalogWithPluginTools(t);
  const descriptors = registry.list({});
  for (const id of ['media_generate_asset', DESTROY, SPEND]) assert.ok(descriptors.some(row => row.id === id), `${id} is wired`);
  assert.deepEqual(descriptors.filter(descriptor => parksOrNeverAsks({ descriptor })).map(row => row.id), []);
});

test("a plugin's destructive or paid tool draws one card, and only a yes runs it", async (t) => {
  const { registry, surfaceExchanges, ran } = await catalogWithPluginTools(t);
  for (const toolId of [DESTROY, SPEND]) {
    for (const decision of ['cancel', 'confirm']) {
      let cards = 0;
      const before = ran.length;
      const emitSurface: NonNullable<ToolExecutionOptions['emitSurface']> = async (emission) => {
        const html = (emission.payload as { resource?: { resource?: { text?: string } } }).resource?.resource?.text ?? '';
        const exchangeId = html.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
        if (!exchangeId) return;
        cards += 1;
        setImmediate(() => surfaceExchanges.deliver({ exchangeId, principalId: OWNER, params: { decision } }, { toolId }));
      };
      const result = await createToolExecutor({ registry }).execute({ toolId, principal: { id: OWNER }, run: { id: 'run' }, input: {} }, { emitSurface });
      assert.equal(result.status, 'completed', `${toolId} ${decision}: ${String(result.error)}`);
      assert.equal(cards, 1, `${toolId} ${decision}`);
      assert.equal(ran.length - before, decision === 'confirm' ? 1 : 0, `${toolId} ${decision}`);
    }
  }
});
