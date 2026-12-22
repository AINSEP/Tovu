import { ALL_CHAT_DELETE_TOOLS } from "../permanent-delete-tool-gate.js";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { withChatDeleteGrant } from "./fixtures/chat-delete-grant.js";
import { createContributionRegistry, resolveHostReadRefs, batchDescriptorFor } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file Webhooks catalog completeness: every entry is wired. Subscription update and
 * signing-secret rotation/generation/reveal are absent from the catalog; see agent-tools.ts's
 * header. Also covers published contracts, risk cross-check and the ADR-021 authorization half
 * (explicit-handler style — none of `createSubscription`/`pauseSubscription`/`deleteSubscription`
 * call `authorize()` themselves), and a multi-tool workflow test chaining create -> list -> remove,
 * asserting state stays consistent across the whole sequence.
 *
 * Uses the REAL in-memory `WebhookSubscriptionRepoPort`/`WebhookDeliveryRepoPort` adapters and the
 * real `createSubscription`/`pauseSubscription`/`deleteSubscription` domain functions, so "the
 * subscription is actually disabled" is asserted against real repo state, not a spy.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { type AgentToolDefinition } from "@jini-ai/core";
import { getWebhooksAgentToolCatalog } from "@jini-ai/integrations/webhooks/tools";
import { InMemoryWebhookDeliveryRepo, InMemoryWebhookSubscriptionRepo } from "@jini-ai/integrations/webhooks/site/repo.memory";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import type { WebhookDeliveryRecord } from "@jini-ai/integrations/webhooks";
import { contributeWebhooksTools } from "../../features/webhooks/tool-registrations.js";

import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { executeRegisteredTool, executeDelegatedRegisteredTool, delegatedText } from "./fixtures/execute-registered-tool.js";
import { pointRetiredReadsAtCards, publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
// Reset first to isolate this file's registrations in the process registry.
// Webhooks retain the public integrations domain key; see their contributor contract.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeWebhooksTools() });

const WORKSPACE_ID = "ws-webhooks-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function fakeRouteDeps(options: { allow?: boolean; allowedTarget?: boolean } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];

  const webhookSubscriptionRepo = new InMemoryWebhookSubscriptionRepo({ assertVersionedWrite });
  const webhookDeliveryRepo = new InMemoryWebhookDeliveryRepo();

  let idCounter = 0;
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW };
  const idGen = { newId: () => `sub-${++idCounter}` };
  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };
  const originRegistry = { isAllowedEgressTarget: async () => options.allowedTarget ?? true };

  const deps = {
    workspaceId: WORKSPACE_ID,
    webhookSubscriptionRepo,
    webhookDeliveryRepo,
    originRegistry,
    clock,
    idGen,
    authorize,
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, authorizeCalls, webhookSubscriptionRepo, webhookDeliveryRepo };
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function webhooksRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: withChatDeleteGrant({ deps }) }), { surfaces: undefined, options: { contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } }).filter((r) => r.descriptor.id.startsWith("webhooks_") || r.descriptor.id === "content_read.webhook_subscription").map((r) => [r.descriptor.id, r]));
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = webhooksRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/**
 * `webhooks_delete_subscription` now raises a confirmation dialog (2026-09-08, ADS-memory/reports/
 * 2026-09-08-delete-confirmation-build.md) rather than deleting synchronously. `wired()`/
 * `webhooksRegistrations()` above build a FRESH `buildAssistantToolRegistrations` (and so a fresh,
 * unshared `SurfaceExchangeStore`) on every call — this helper builds against ONE explicit store so
 * the raise-then-confirm round trip lands on the same exchange, standing in for the human's click in
 * this workflow test (the confirmation gate itself is certified by
 * `webhooks/__tests__/agent-tools.delete-confirmation.test.ts`).
 */
async function deleteSubscriptionConfirmed(deps: RegistryDepsWithoutLimiter, subscriptionId: string): Promise<{ subscription: { status: string; disabledAt: string | null } }> {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: withChatDeleteGrant({ deps }) }), { surfaces: { surfaceExchanges }, options: { contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } }).find((r) => r.descriptor.id === "webhooks_delete_subscription");
  assert.ok(deleteTool, "expected 'webhooks_delete_subscription' to be wired");
  const emitted: unknown[] = [];
  const pending = invokeFixtureHandler(deleteTool, { ...executionContext({ subscriptionId }), emitSurface: async (s) => void emitted.push(s) });
  await new Promise((resolve) => setImmediate(resolve));
  const html = (emitted[0] as { payload: { resource: UIResource } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id");
  surfaceExchanges.deliver({ exchangeId: match[1]!, principalId: PRINCIPAL_ID, params: { decision: "confirm" } }, { toolId: "webhooks_delete_subscription" });
  return pending as Promise<{ subscription: { status: string; disabledAt: string | null } }>;
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = getWebhooksAgentToolCatalog().find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  // Registrations publish the entry with its `{{read:<entity>}}` references resolved by the host's vocabulary.
  return resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
}

const ALL_WEBHOOKS_TOOL_IDS = [
  "content_read.webhook_subscription",
  "webhooks_create_subscription",
  "webhooks_delete_subscription",
  "webhooks_get_deliveries",
  "webhooks_pause_subscription",
  "webhooks_update_subscription",
];

// ---------------------------------------------------------------------------
// 1. Catalog completeness — every entry wired, subscription-update and keyring ops absent entirely
// ---------------------------------------------------------------------------

test("exactly the 6 webhooks catalog entries are registered — nothing withheld as a stub in this domain", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...webhooksRegistrations(deps).keys()].sort(), [...ALL_WEBHOOKS_TOOL_IDS].sort());
  assert.equal(getWebhooksAgentToolCatalog().length, 6, "sanity: the owner-approved update extends the catalog");
});

test("subscription update is available while signing-secret rotation and reveal remain absent", () => {
  const { deps } = fakeRouteDeps();
  const ids = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: withChatDeleteGrant({ deps }) }), { surfaces: undefined, options: { contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } }).map((r) => r.descriptor.id);
  assert.equal(ids.includes("webhooks_update_subscription"), true);
  assert.equal(ids.some((id) => id.includes("rotate") || id.includes("reveal") || id.includes("keyring")), false);
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired webhooks registration publishes its catalog contract, including the shared delete plan", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of webhooksRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.webhook_subscription") continue;
    const catalog = catalogEntry(id);
    // This set collapses the webhook reads, so the plan's text names the read card too.
    const { descriptor } = pointRetiredReadsAtCards({ ...registration, descriptor: { id, inputSchema: catalog.inputSchema, description: catalog.description } });
    // d1c1fbd9a added one-card delete plans; 13138e356 normalizes their items in Jini.
    const plan = id === "webhooks_delete_subscription";
    const expected = plan ? batchDescriptorFor({ descriptor, tool: { toolId: id } }) : publishedCatalogDescriptor({ registration, entry: catalog });
    assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema, `${id}'s published schema must derive from its catalog entry`);
    assert.equal(registration.descriptor.description, plan
      ? `${descriptor.description} Batch: pass items: [{...}, ...] (up to 25) to review all targets in ONE confirmation card. No per-item asks. All inputs are prepared before confirmation; a failure during execution stops subsequent items, and earlier effects are not rolled back. Returns {batch:true,total,results}.`
      : expected.description);
  }
});

test("requiresConfirmation is unset on every wired webhooks tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [, registration] of webhooksRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for every wired webhooks tool", () => {
  const { deps } = fakeRouteDeps();
  for (const id of webhooksRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.webhook_subscription") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a webhooks catalog entry cannot downgrade its own risk — declaring sideEffects:'none' for webhooks_create_subscription fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "webhooks_create_subscription", catalogEntry: { ...catalogEntry("webhooks_create_subscription"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired webhooks registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of webhooksRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2)
// ---------------------------------------------------------------------------

const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  "content_read.webhook_subscription": {},
  webhooks_create_subscription: { label: "My Endpoint", targetUrl: "https://example.test/hooks", topics: ["post.published"] },
};

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with 'admin.integrations.manage' and the run's principal`, async () => {
    const { deps, authorizeCalls } = fakeRouteDeps();
    authorizeCalls.length = 0;

    await invokeFixtureHandler(wired(deps, toolId), executionContext(TOOL_INPUTS[toolId]));

    assert.ok(authorizeCalls.length >= 1);
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0].permission, "admin.integrations.manage");
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  });

  test(`${toolId}: a denied principal is rejected and nothing is written`, async () => {
    const { deps, webhookSubscriptionRepo } = fakeRouteDeps({ allow: false });
    const before = await webhookSubscriptionRepo.listByWorkspace({ workspaceId: WORKSPACE_ID });

    await assert.rejects(
      () => invokeFixtureHandler(wired(deps, toolId), executionContext(TOOL_INPUTS[toolId])),
      (error: unknown) => {
        assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`);
        assert.match((error as Error).message, /is not authorized for/);
        return true;
      },
    );

    const after = await webhookSubscriptionRepo.listByWorkspace({ workspaceId: WORKSPACE_ID });
    assert.deepEqual(after, before, "the permission gate must run ahead of any durable effect");
  });
}

test("webhooks_create_subscription: rejects a non-https target the same way the domain function does", async () => {
  const { deps, webhookSubscriptionRepo } = fakeRouteDeps();
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "webhooks_create_subscription"), executionContext({ label: "x", targetUrl: "http://example.test", topics: ["post.published"] })),
    { message: "WEBHOOKS_VALIDATION_FAILED: target_url must use https://" },
  );
  assert.deepEqual(await webhookSubscriptionRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

test("webhooks_create_subscription: rejects a target the egress allowlist disallows", async () => {
  const { deps, webhookSubscriptionRepo } = fakeRouteDeps({ allowedTarget: false });
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "webhooks_create_subscription"), executionContext({ label: "x", targetUrl: "https://example.test", topics: ["post.published"] })),
    { message: "WEBHOOKS_VALIDATION_FAILED: target_url 'https://example.test' is not an allowed egress target" },
  );
  assert.deepEqual(await webhookSubscriptionRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

test("webhooks_get_deliveries: an unknown subscriptionId propagates WebhookSubscriptionNotFoundError unwrapped", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "webhooks_get_deliveries"), executionContext({ subscriptionId: "no-such-id" })),
    /was not found/,
  );
});

test("webhooks_get_deliveries returns recent delivery details in newest-first order with a limit, and listing reports the latest delivery", async () => {
  const { deps, webhookDeliveryRepo } = fakeRouteDeps();
  const created = await invokeFixtureHandler(wired(deps, "webhooks_create_subscription"), executionContext(TOOL_INPUTS.webhooks_create_subscription)) as {
    subscription: { id: string };
  };
  const delivery = (id: string, createdAt: string): WebhookDeliveryRecord => ({
    id, workspaceId: WORKSPACE_ID, subscriptionId: created.subscription.id, eventId: `event-${id}`,
    topic: "post.published", status: "delivered", attempts: 2, nextAttemptAt: createdAt,
    lastResponseStatus: 202, lastError: null, signedWithVersion: 1, createdAt,
    deliveredAt: createdAt, deadAt: null,
  });
  const middle = delivery("middle", "2026-07-29T00:01:00.000Z");
  const newest = delivery("newest", "2026-07-29T00:02:00.000Z");
  const oldest = delivery("oldest", NOW);
  // Deliberately insert out of order: the handler cannot rely on repo ordering.
  for (const row of [middle, newest, oldest]) await webhookDeliveryRepo.enqueue({ record: row });
  await webhookDeliveryRepo.enqueue({ record: { ...newest, id: "foreign-workspace", workspaceId: "other-ws" } });
  await webhookDeliveryRepo.enqueue({ record: { ...newest, id: "foreign-subscription", subscriptionId: "other-sub" } });
  const view = ({ workspaceId: _workspaceId, ...row }: WebhookDeliveryRecord) => row;

  const all = await invokeFixtureHandler(wired(deps, "webhooks_get_deliveries"), executionContext({ subscriptionId: created.subscription.id })) as { deliveries: unknown[] };
  assert.deepEqual(all.deliveries, [newest, middle, oldest].map(view));
  const limited = await invokeFixtureHandler(wired(deps, "webhooks_get_deliveries"), executionContext({ subscriptionId: created.subscription.id, limit: 2 })) as { deliveries: unknown[] };
  assert.deepEqual(limited.deliveries, [newest, middle].map(view));
  const listed = await invokeFixtureHandler(wired(deps, "content_read.webhook_subscription"), executionContext({})) as { subscriptions: Array<{ lastDelivery: unknown }> };
  assert.deepEqual(listed.subscriptions[0]?.lastDelivery, view(newest));
});

// ---------------------------------------------------------------------------
// 5. Multi-tool workflow
// ---------------------------------------------------------------------------

test("workflow: create a subscription, list to confirm it appears, pause it, list again to confirm the status change, then remove it", async () => {
  const { deps, webhookSubscriptionRepo } = fakeRouteDeps();

  const created = (await invokeFixtureHandler(wired(deps, "webhooks_create_subscription"), executionContext({ label: "  My Endpoint  ", targetUrl: "https://example.test/hooks", topics: ["post.published", "post.published"] }))) as { subscription: { id: string; label: string; topics: string[]; status: string; secretVersion: number } };
  assert.equal(created.subscription.label, "My Endpoint");
  assert.deepEqual(created.subscription.topics, ["post.published"]);
  assert.equal(created.subscription.status, "active");
  assert.equal(created.subscription.secretVersion, 1);

  const afterCreateList = (await invokeFixtureHandler(wired(deps, "content_read.webhook_subscription"), executionContext({}))) as {
    subscriptions: Array<{ id: string; status: string; lastDelivery: unknown }>;
  };
  assert.equal(afterCreateList.subscriptions.length, 1);
  assert.equal(afterCreateList.subscriptions[0].id, created.subscription.id);
  assert.equal(afterCreateList.subscriptions[0].status, "active");
  assert.equal(afterCreateList.subscriptions[0].lastDelivery, null, "no deliveries have fired yet");

  const paused = (await invokeFixtureHandler(wired(deps, "webhooks_pause_subscription"), executionContext({ subscriptionId: created.subscription.id }))) as {
    subscription: { status: string };
  };
  assert.equal(paused.subscription.status, "paused");

  const afterPauseList = (await invokeFixtureHandler(wired(deps, "content_read.webhook_subscription"), executionContext({}))) as {
    subscriptions: Array<{ id: string; status: string }>;
  };
  assert.equal(afterPauseList.subscriptions[0].status, "paused", "list reflects the pause");

  const deliveries = (await invokeFixtureHandler(wired(deps, "webhooks_get_deliveries"), executionContext({ subscriptionId: created.subscription.id }))) as {
    deliveries: unknown[];
  };
  assert.deepEqual(deliveries.deliveries, [], "no deliveries have fired yet");

  const removed = await deleteSubscriptionConfirmed(deps, created.subscription.id);
  assert.equal(removed.subscription.status, "disabled");
  assert.ok(removed.subscription.disabledAt);

  const afterRemoveList = (await invokeFixtureHandler(wired(deps, "content_read.webhook_subscription"), executionContext({}))) as {
    subscriptions: Array<{ id: string; status: string }>;
  };
  assert.equal(afterRemoveList.subscriptions.length, 1, "soft-delete keeps the row, for audit durability");
  assert.equal(afterRemoveList.subscriptions[0].status, "disabled");

  // A disabled subscription is terminal — resuming it is refused, not silently accepted.
  const beforeDeniedResume = structuredClone(await webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: created.subscription.id }));
  await assert.rejects(
    () => invokeFixtureHandler(wired(deps, "webhooks_pause_subscription"), executionContext({ subscriptionId: created.subscription.id, paused: false })),
    { message: `WEBHOOKS_VALIDATION_FAILED: webhook subscription '${created.subscription.id}' is disabled and cannot be paused or resumed` },
  );
  assert.deepEqual(await webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: created.subscription.id }), beforeDeniedResume);
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

test("chat delete policy defaults off; checked webhook delete retains a human card", () => {
  const { deps } = fakeRouteDeps();
  const off = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } });
  assert.equal(off.some(tool => tool.descriptor.id === "webhooks_delete_subscription"), false);
  assert.ok(webhooksRegistrations(deps).has("webhooks_delete_subscription"));
});

for (const transport of ['direct', 'delegated'] as const) {
  test(`${transport}: webhook delete plan refuses every foreign item spelling before preparation or confirmation`, async () => {
    const { deps, authorizeCalls, webhookSubscriptionRepo } = fakeRouteDeps();
    const created = await invokeFixtureHandler(wired(deps, 'webhooks_create_subscription'), executionContext({
      label: 'Keep this subscription', targetUrl: 'https://example.test/hooks', topics: ['post.published'],
    })) as { subscription: { id: string } };
    const subscriptionId = created.subscription.id;
    const before = structuredClone(await webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: subscriptionId }));
    const scopedDeps = { ...withChatDeleteGrant({ deps }), peerSiteReads: {
      readDomains: new Set<string>(), isCurrentSite: ({ siteName }: { siteName: string }) => siteName === 'active',
      resolve: async () => { throw new Error('writes cannot resolve peer sites'); }, close: async () => {},
    } };
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
    const tool = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: scopedDeps }), { surfaces: { surfaceExchanges }, options: {
      contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS,
    } }).find(tool => tool.descriptor.id === 'webhooks_delete_subscription');
    assert.ok(tool);
    let confirmations = 0;
    const registration: ToolRegistration = { ...tool, handler: (ctx, options) => tool.handler(ctx, { ...options,
      // Stop a regressed implementation at its first card so the test never waits for a human.
      emitSurface: async () => { confirmations++; throw new Error('unexpected confirmation'); },
    }) };
    for (const key of ['site', 'Site', 'SITE', 's_ite', 's-ite', 'workspaceId', 'permission']) {
      const refusal = key === 'workspaceId' || key === 'permission' ? /Unknown input/ : /Writes run only on the active site/;
      for (const input of [
        { items: [{ subscription_id: subscriptionId, [key]: 'foreign' }] },
        { [key]: 'foreign', items: [{ subscriptionId }] },
        { site: 'active', items: [{ subscriptionId }, { subscriptionId, [key]: 'foreign' }] },
      ]) {
        authorizeCalls.length = 0;
        if (transport === 'direct') {
          const result = await executeRegisteredTool({ registration, input }, { principalId: PRINCIPAL_ID });
          assert.equal(result.status, 'failed');
          assert.equal(result.errorKind, 'validation');
          assert.match(result.error ?? '', refusal);
        } else {
          const result = await executeDelegatedRegisteredTool({ registration, input }, { principalId: PRINCIPAL_ID });
          assert.equal(result.isError, true);
          assert.match(delegatedText(result), refusal);
        }
        assert.equal(confirmations, 0);
        assert.equal(authorizeCalls.length, 0, 'no domain preparation or deletion authorization');
        assert.deepEqual(await webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: subscriptionId }), before);
      }
    }
  });
}

test('webhook delete plan canonicalizes every item and retains one confirmation and the 25-item cap', async () => {
  const { deps, webhookSubscriptionRepo } = fakeRouteDeps();
  const ids: string[] = [];
  for (const label of ['First', 'Second']) {
    const created = await invokeFixtureHandler(wired(deps, 'webhooks_create_subscription'), executionContext({ label, targetUrl: 'https://example.test/hooks', topics: ['post.published'] })) as { subscription: { id: string } };
    ids.push(created.subscription.id);
  }
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const registration = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: withChatDeleteGrant({ deps }) }), { surfaces: { surfaceExchanges }, options: {
    contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS,
  } }).find(tool => tool.descriptor.id === 'webhooks_delete_subscription');
  assert.ok(registration);
  let confirmations = 0;
  const result = await executeRegisteredTool({ registration, input: { items: ids.map(subscription_id => ({ subscription_id })) } }, {
    principalId: PRINCIPAL_ID, emitSurface: async surface => {
      confirmations++;
      const html = (surface.payload.resource as UIResource).resource.text;
      const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
      assert.ok(match);
      surfaceExchanges.deliver({ exchangeId: match[1]!, principalId: PRINCIPAL_ID, params: { decision: 'confirm' } }, { toolId: 'webhooks_delete_subscription' });
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(confirmations, 1);
  assert.equal((result.output as { total: number }).total, 2);
  for (const id of ids) assert.equal((await webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id }))?.status, 'disabled');
  const overCap = await executeRegisteredTool({ registration, input: { items: Array.from({ length: 26 }, () => ({ subscriptionId: ids[0] })) } }, { principalId: PRINCIPAL_ID });
  assert.equal(overCap.status, 'failed');
  assert.match(overCap.error ?? '', /most one call takes is 25/);
  assert.equal(confirmations, 1);
});
