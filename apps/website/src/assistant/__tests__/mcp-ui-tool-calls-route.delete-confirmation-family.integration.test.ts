import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryPostRepo } from "#src/features/post/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";

import { InMemorySettingsRepo } from "#src/features/settings/index";
import { createCommentHookRegistry } from "@jini-ai/cms/comments";
import { InMemoryCommentRepo } from "@jini-ai/cms/comments";
import { createCommentWriteService } from "@jini-ai/cms/comments";
import { buildCommentsRegistrations, type CommentsToolDeps } from "#src/features/comments/tool-registrations";

import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryWidgetRegionBindingRepo } from "@jini-ai/cms/widgets";
import { buildWidgetsDeps, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { createWidgetInstance } from "@jini-ai/cms/widgets";
import { buildWidgetsRegistrations } from "#src/features/widgets/tool-registrations";
import { memoryWidgetTrash } from "#src/features/widgets/__tests__/support/memory-widget-trash";

import { discoverAllBuiltInThemes } from "#src/features/theme/index";
import { buildThemesRegistrations } from "#src/features/theme/tool-registrations";
import { type ThemeToolDeps } from "#src/features/theme/asset-operations";

import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import {
  createVerifiedOrigin,
  InMemoryOriginSettingRepo,
  OriginRegistry,
  type OriginRegistryPort,
} from "@jini-ai/core/contracts/server/verified-origin";
import { redirectMatcher } from "@jini-ai/cms/redirects";
import type { RedirectDbHandle } from "@jini-ai/cms/redirects/sql";
import { InMemoryRedirectRepo } from "@jini-ai/cms/redirects";
import type { RedirectsWriteDeps } from "@jini-ai/cms/redirects";
import { createRedirect } from "@jini-ai/cms/redirects";
import { isNeverInTrash, removeVia, restoreVia } from "#src/features/redirects/__tests__/remove-redirect-double";
import { buildRedirectsRegistrations } from "@jini-ai/cms/redirects/site/tool-registrations";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { toolMetadata as redirectsToolMetadata } from "@jini-ai/core/tool-metadata/redirects";
import type { RedirectsPackageToolDeps as RedirectsToolDeps } from "@jini-ai/cms/redirects";

import { InMemoryWebhookDeliveryRepo, InMemoryWebhookSubscriptionRepo } from "@jini-ai/integrations/webhooks/site/repo.memory";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { createSubscription } from "@jini-ai/integrations/webhooks/site/subscriptions";
import { buildWebhooksRegistrations, type IntegrationsToolDeps } from "#src/features/webhooks/tool-registrations";
import { commentTrashDoubles } from "#src/features/comments/__tests__/comment-trash-doubles";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Real callback-route coverage for confirmed deletes and reversible Trash/tombstone tools.
 * Handler-level registration/execution tests do not exercise the route's callback allowlist.
 *
 * CONFIRMED_SCENARIOS must deliver confirm/cancel to the parked call (202). TRASH_SCENARIOS
 * complete without a dialog and must be refused here (403 TOOL_NOT_ALLOWLISTED), without execution.
 * Each scenario has independent named cases so an allowlist mistake identifies its own domain;
 * a single alternation-style assertion could stay green while missing a broken member.
 */

const PRINCIPAL = "principal-admin-1";
const NOW = "2026-07-29T00:00:00.000Z";

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe
 *  would (same technique the media-trash-asset integration test uses). */
function exchangeIdFromEmission(emission: SurfaceEmission): string {
  const resource = (emission.payload as { resource?: { resource?: { text?: string } } }).resource;
  assert.ok(resource, "the emitted surface must contain a resource");
  assert.ok(resource.resource, "the emitted resource must contain its body");
  const html = resource.resource.text;
  assert.ok(typeof html === "string", "the emitted resource must contain HTML text");
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

interface Scenario {
  /** Also the real tool id — asserted against, and embedded in every generated test's name so a
   *  failure names its own domain rather than an anonymous shared assertion. */
  toolId: string;
  /** Builds a fresh, isolated tool registry + seeded entity for this domain, wired against the ONE
   *  `surfaceExchanges` store the caller also hands to `registerMcpUiToolCallsRoute` — the handler's
   *  `open()` and the route's `deliver()` must resolve the same exchange id against the same store.
   *  Returns the params the trash/tombstone/delete tool call needs, plus shape checks for the
   *  completed result and (for a tool that still raises a card) the cancelled one. */
  setup(surfaceExchanges: SurfaceExchangeStore): Promise<{
    toolExecutor: ReturnType<typeof createToolExecutor>;
    trashParams: Record<string, unknown>;
    assertDone(output: unknown): void | Promise<void>;
    assertCancelled?(output: unknown): void | Promise<void>;
  }>;
}

async function setupComments(surfaceExchanges: SurfaceExchangeStore): ReturnType<Scenario["setup"]> {
  const workspaceId = "ws-mcp-ui-comments-trash-integration";
  const commentRepo = new InMemoryCommentRepo();
  const settingsRepo = new InMemorySettingsRepo();
  const clock = { nowMs: () => Date.parse(NOW) };
  let counter = 0;
  const idGen = { newId: () => `id-${++counter}` };
  const commentWriteService = createCommentWriteService({ repo: commentRepo, outbox: new InMemoryOutbox(), hooks: createCommentHookRegistry({}, {}), clock, idGen, ...commentTrashDoubles() });
  const deps = {
    workspaceId,
    clock,
    idGen,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    commentRepo,
    commentWriteService,
    commentsReady: Promise.resolve(),
    commentsSettingsReady: Promise.resolve(),
    settingsRepo,
  } as unknown as CommentsToolDeps;

  await commentRepo.create({ record: {
    id: "comment-1",
    workspaceId,
    entryId: "entry-1",
    parentId: null,
    threadRootId: "comment-1",
    depth: 0,
    status: "pending",
    authorPrincipalId: null,
    authorName: "Visitor",
    authorEmail: "visitor@example.test",
    authorUrl: null,
    authorIpHash: "hash",
    bodyText: "Great post!",
    spamScore: 0.1,
    spamProvider: "heuristic",
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  } }, {});

  const registry = createToolRegistry({});
  for (const registration of buildCommentsRegistrations(deps, { surfaceExchanges })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return {
    toolExecutor,
    trashParams: { commentId: "comment-1", expectedVersion: 1 },
    assertDone: async (output) => {
      const o = output as { trashed: boolean; cancelled: boolean };
      assert.equal(o.trashed, true);
      assert.equal(o.cancelled, false);
      assert.equal((await commentRepo.findById({ workspaceId, id: "comment-1" }))?.status, "trash");
    },
  };
}

async function setupWidgets(surfaceExchanges: SurfaceExchangeStore): ReturnType<Scenario["setup"]> {
  const workspaceId = "ws-mcp-ui-widgets-trash-integration";
  let counter = 0;
  // `memoryWidgetTrash()`, not a bare `InMemoryEntryRepo()`: `widgets_trash_instance` -> `trashWidgetInstance`
  // (write-service.ts) calls `deps.remove` (`buildWidgetsDeps`'s alias for `removeWidget`) — a bare
  // repo with no paired `removeWidget` left it `undefined`, so this suite's own trash scenario threw
  // "deps.remove is not a function" the one time it actually ran the confirm path. Same fixture
  // `tool-registrations.widgets-contracts.test.ts` already uses for the identical reason.
  const widgetTrash = memoryWidgetTrash();
  const deps = {
    workspaceId,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    outbox: new InMemoryOutbox(),
    entryRepo: widgetTrash.entryRepo,
    contentTypeRepo: new InMemoryContentTypeRepo(),
    entryRefsRepo: new InMemoryEntryRefsRepo(),
    widgetBindingRepo: new InMemoryWidgetRegionBindingRepo(),
    postRepo: new InMemoryPostRepo({}),
    widgetPostWrites: READ_ONLY_WIDGET_POST_WRITES,
    forgetRemovedPost: async () => { throw new Error("forgetRemovedPost is not needed by this suite"); },
    changeSets: new InMemoryChangeSetRepo(),
    pluginBeforeSaveHook: async () => ({}),
    authorize: PRE_AUTHORIZED,
    removeWidget: widgetTrash.remove,
  };

  const { instance } = await createWidgetInstance({
    deps: buildWidgetsDeps(deps),
    input: { workspaceId, actor: { principalId: PRINCIPAL, kind: "user" }, widgetType: "text", title: "Announcement Bar", config: { body: "hi" } },
  });

  const registry = createToolRegistry({});
  for (const registration of buildWidgetsRegistrations(deps, { surfaceExchanges })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return {
    toolExecutor,
    trashParams: { widgetInstanceId: instance.id },
    assertDone: async (output) => {
      const o = output as { trashed: boolean; cancelled: boolean };
      assert.equal(o.trashed, true);
      assert.equal(o.cancelled, false);
      assert.equal(await widgetTrash.entryRepo.findById({ workspaceId, id: instance.id }), null);
    },
  };
}

function makeThemesRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-mcp-ui-theme-trash-integration-"));
  const dir = path.join(root, "plain");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "static", engine: 1 }, null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}', "utf8");
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<html><body>x</body></html>", "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}", "utf8");
  return root;
}

async function setupTheme(surfaceExchanges: SurfaceExchangeStore): ReturnType<Scenario["setup"]> {
  const workspaceId = "ws-mcp-ui-theme-trash-integration";
  const themesDir = makeThemesRoot();
  const deps = {
    workspaceId,
    themes: discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" }),
    themesDir,
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as ThemeToolDeps;

  const registry = createToolRegistry({});
  for (const registration of buildThemesRegistrations(deps, { surfaceExchanges })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return {
    toolExecutor,
    trashParams: { themeId: "plain", path: "styles.css" },
    assertDone: async (output) => {
      const o = output as { trashed: boolean; cancelled: boolean };
      assert.equal(o.trashed, true);
      assert.equal(o.cancelled, false);
      assert.equal(fs.existsSync(path.join(themesDir, "plain", "styles.css")), false);
    },
  };
}

async function setupRedirects(surfaceExchanges: SurfaceExchangeStore): ReturnType<Scenario["setup"]> {
  const workspaceId = "ws-mcp-ui-redirects-tombstone-integration";
  const redirectRepo = new InMemoryRedirectRepo();
  const originRepo = new InMemoryOriginSettingRepo({ seeds: [
    { workspaceId, origin: createVerifiedOrigin({ scheme: "https", host: "trusted.example", verifiedAt: NOW, source: "workspace-setting" }), redirectAllowlist: [] },
  ] });
  let idTick = 0;
  const redirectsWriteDeps: RedirectsWriteDeps = {
    repo: redirectRepo,
    remove: removeVia(redirectRepo),
    isInTrash: isNeverInTrash,
    restore: restoreVia(redirectRepo),
    db: redirectRepo as unknown as RedirectDbHandle,
    transaction: async (fn) => fn(),
    reservedSegments: RESERVED_SEGMENTS,
    matcher: redirectMatcher,
    originRegistry: new OriginRegistry({ repo: originRepo }),
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `redirect-${++idTick}` },
    outbox: new InMemoryOutbox(),
  };
  const deps = {
    workspaceId,
    redirectRepo,
    redirectHitSink: { record: async () => undefined, getStats: async () => null, listStats: async () => [] },
    redirectsWriteDeps,
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as RedirectsToolDeps;

  const { record } = await createRedirect({
    deps: redirectsWriteDeps,
    input: { workspaceId, matchType: "exact", fromPattern: "/old-page", toTarget: "/new-page", statusCode: 301, actorId: PRINCIPAL },
  });

  const registry = createToolRegistry({});
  for (const registration of buildRedirectsRegistrations({ deps, toolMetadata: redirectsToolMetadata, hostReads: contentReadVocabulary })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return {
    toolExecutor,
    trashParams: { id: record.id },
    assertDone: async (output) => {
      const o = output as { tombstoned: boolean; cancelled: boolean };
      assert.equal(o.tombstoned, true);
      assert.equal(o.cancelled, false);
      assert.equal((await redirectRepo.findById({ workspaceId, id: record.id }))?.status, "disabled");
    },
  };
}

async function setupWebhooks(surfaceExchanges: SurfaceExchangeStore): ReturnType<Scenario["setup"]> {
  const workspaceId = "ws-mcp-ui-webhooks-delete-integration";
  const webhookSubscriptionRepo = new InMemoryWebhookSubscriptionRepo({ assertVersionedWrite });
  const webhookDeliveryRepo = new InMemoryWebhookDeliveryRepo();
  const originRegistry: Pick<OriginRegistryPort, "isAllowedEgressTarget"> = { isAllowedEgressTarget: async () => true };
  let idCounter = 0;
  // Both readers: `createSubscription` still takes a `{ nowIso() }` clock, the tool deps a `Clock`.
  const clock = { nowMs: () => Date.parse(NOW), nowIso: () => NOW };
  const idGen = { newId: () => `sub-${++idCounter}` };
  const deps = {
    workspaceId,
    webhookSubscriptionRepo,
    webhookDeliveryRepo,
    originRegistry,
    clock,
    idGen,
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as IntegrationsToolDeps;

  const { subscription } = await createSubscription({
    deps: {
      clock,
      repo: webhookSubscriptionRepo,
      idGenerator: idGen,
      isAllowedTarget: ({ url }: { url: string }) => originRegistry.isAllowedEgressTarget({ context: { workspaceId }, url: url }),
    },
    input: {
      workspaceId,
      ownerPrincipalId: PRINCIPAL,
      createdByPrincipalId: PRINCIPAL,
      label: "Order events",
      targetUrl: "https://example.test/hooks/orders",
      topics: ["order.created"],
    },
  });

  const registry = createToolRegistry({});
  for (const registration of buildWebhooksRegistrations(deps, { surfaceExchanges,
    assertChatDeleteAllowed: async ({ toolId }) => { assert.equal(toolId, "webhooks_delete_subscription"); },
  })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return {
    toolExecutor,
    trashParams: { subscriptionId: subscription.id },
    assertDone: async (output) => {
      assert.equal((output as { deleted: boolean }).deleted, true);
      const stored = await webhookSubscriptionRepo.findById({ workspaceId, id: subscription.id });
      assert.equal(stored?.status, "disabled");
      assert.equal(stored?.disabledAt, NOW);
    },
    assertCancelled: async (output) => {
      const o = output as { deleted: boolean; cancelled: boolean };
      assert.equal(o.deleted, false);
      assert.equal(o.cancelled, true);
      assert.deepEqual(await webhookSubscriptionRepo.findById({ workspaceId, id: subscription.id }), subscription);
    },
  };
}

/** Permanent deletes: still raise a card (6eac86229 kept confirmation for these). */
const CONFIRMED_SCENARIOS: Scenario[] = [
  { toolId: "webhooks_delete_subscription", setup: setupWebhooks },
];

/** Reversible removals: no card since 6eac86229, and not redeemable through this route. */
const TRASH_SCENARIOS: Scenario[] = [
  { toolId: "comments_trash_comment", setup: setupComments },
  { toolId: "widgets_trash_instance", setup: setupWidgets },
  { toolId: "theme_trash_file", setup: setupTheme },
  { toolId: "redirects_tombstone", setup: setupRedirects },
];

for (const scenario of CONFIRMED_SCENARIOS) {
  test(`real round trip: a browser confirmation click for ${scenario.toolId} is accepted by the allowlist`, async (t) => {
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { toolExecutor, trashParams, assertDone } = await scenario.setup(surfaceExchanges);

    const emitted: SurfaceEmission[] = [];
    const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: scenario.toolId, input: trashParams }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(emitted.length, 1, `the ${scenario.toolId} dialog must be emitted before the call parks`);
    const exchangeId = exchangeIdFromEmission(emitted[0]!);

    const app = express();
    app.use(express.json());
    registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
    const baseUrl = await startTestServer(app, t);

    const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
      body: JSON.stringify({ toolName: scenario.toolId, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "confirm" } }),
    });

    const body = (await res.json()) as { delivered: boolean; error?: string; code?: string };
    // The load-bearing assertion: if `scenario.toolId` were missing from `MCP_UI_REDEEMABLE_TOOL_IDS`,
    // this route refuses BEFORE ever touching the exchange (`mcp-ui-tool-calls-route.ts:184`) and
    // this would be `403 TOOL_NOT_ALLOWLISTED`, not 202 — the exact failure `media_trash_asset`
    // produced for one commit against a live browser click.
    assert.equal(res.status, 202, `expected the allowlist to accept ${scenario.toolId}'s delivery: ${JSON.stringify(body)}`);
    assert.equal(body.delivered, true);

    const executed = await pending;
    assert.equal(executed.status, "completed", `the parked ${scenario.toolId} call must resolve completed: ${JSON.stringify(executed)}`);
    await assertDone(executed.output);
  });

  test(`SECURITY: a Cancel click for ${scenario.toolId} also reaches the allowlist and reports the cancellation, not a 403`, async (t) => {
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { toolExecutor, trashParams, assertCancelled } = await scenario.setup(surfaceExchanges);

    const emitted: SurfaceEmission[] = [];
    const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: scenario.toolId, input: trashParams }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
    await new Promise((resolve) => setImmediate(resolve));
    const exchangeId = exchangeIdFromEmission(emitted[0]!);

    const app = express();
    app.use(express.json());
    registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
    const baseUrl = await startTestServer(app, t);

    const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
      body: JSON.stringify({ toolName: scenario.toolId, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "cancel" } }),
    });

    assert.equal(res.status, 202, `Cancel must reach ${scenario.toolId}'s exchange too — the allowlist gates the tool, not the decision`);

    const executed = await pending;
    assert.ok(assertCancelled, `${scenario.toolId} raises a card, so its scenario must check the cancelled result`);
    await assertCancelled(executed.output);
  });
}

for (const scenario of TRASH_SCENARIOS) {
  test(`${scenario.toolId} completes in one call and emits no dialog`, async () => {
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { toolExecutor, trashParams, assertDone } = await scenario.setup(surfaceExchanges);

    const emitted: SurfaceEmission[] = [];
    const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: scenario.toolId, input: trashParams }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });

    assert.equal(emitted.length, 0, `${scenario.toolId} is reversible and must not raise a confirmation dialog`);
    assert.equal(executed.status, "completed", `${scenario.toolId} must complete on its own: ${JSON.stringify(executed)}`);
    await assertDone(executed.output);
  });

  test(`SECURITY: a surface callback cannot run ${scenario.toolId} — the route refuses it with 403 and never reaches the executor`, async (t) => {
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { toolExecutor, trashParams, assertDone } = await scenario.setup(surfaceExchanges);

    let routeExecutions = 0;
    const countingExecutor = {
      ...toolExecutor,
      execute: (...args: Parameters<typeof toolExecutor.execute>) => {
        routeExecutions += 1;
        return toolExecutor.execute(...args);
      },
    };
    const app = express();
    app.use(express.json());
    registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor: countingExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
    const baseUrl = await startTestServer(app, t);

    const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
      body: JSON.stringify({ toolName: scenario.toolId, params: trashParams }),
    });

    const body = (await res.json()) as { code?: string };
    assert.equal(res.status, 403, `expected the allowlist to refuse ${scenario.toolId}: ${JSON.stringify(body)}`);
    assert.equal(body.code, "TOOL_NOT_ALLOWLISTED");
    // The route's executor is the only way this callback could have removed anything.
    assert.equal(routeExecutions, 0, `a refused ${scenario.toolId} callback must never reach the tool executor`);

    // Positive control: the same observer and target remain usable through an ordinary tool call.
    const executed = await countingExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "allowed-control" }, toolId: scenario.toolId, input: trashParams });
    assert.equal(routeExecutions, 1);
    assert.equal(executed.status, "completed");
    await assertDone(executed.output);
  });
}
