import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySettingsRepo, ensureSettingDefinitions, set } from "@jini-ai/core/settings";
import { ensureChartProviderSetting } from "@jini-ai/cms/settings/site/chart-provider";
import { PostValidationError } from "@jini-ai/cms/posts/post";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { createTempSiteLayoutFixture } from "#src/__tests__/fixtures/site-layout-context";
import { seededWorkspace } from "#src/server/runtime/configuration/seed";
import { createRouteDeps } from "../../app.js";
import { memoryAssistantCredentialDeps } from "../route-deps/assistant-and-site.js";
import { memoryCommentsPluginDeps } from "../route-deps/model-comments-plugins.js";
import type { MemoryRootContext } from "../route-deps/context.js";

const AT = "2031-02-03T04:05:06.000Z";

test("memory preferences save Auto through the current root writer on every call with the personal revision", async t => {
  const layout = createTempSiteLayoutFixture({});
  t.after(layout.cleanup);
  const writes: Array<{ input: unknown; optional: unknown; via: string }> = [];
  let write = async ({ input }: { input: unknown }, optional: unknown): Promise<unknown> => {
    writes.push({ input, optional, via: "first" }); return { value: "auto", revisionSeq: 8 };
  };
  // Only this fragment's inputs are supplied; the other context fields belong to sibling fragments.
  const fragment = memoryAssistantCredentialDeps({
    agentPluginLayout: layout.deps.agentPluginLayout,
    clock: { nowMs: () => Date.parse(AT), nowIso: () => AT },
    idGen: { newId: () => "preference-write" },
    identity: { authorize: async () => ({ allowed: true, reason: "fixture" }) },
    settingsRepo: new InMemorySettingsRepo(), settingsPrincipals: {},
    routeDeps: () => ({ set: write }),
  } as unknown as MemoryRootContext);
  await fragment.preferences.saveAuto({ workspaceId: "site-prefs", principalId: "alice", expectedRevisionSeq: 7 });
  write = async ({ input }, optional) => { writes.push({ input, optional, via: "replacement" }); return { value: "auto", revisionSeq: 12 }; };
  await fragment.preferences.saveAuto({ workspaceId: "site-prefs", principalId: "bob", expectedRevisionSeq: 11 });

  assert.deepEqual(writes, [{ via: "first", input: {
    namespace: "core.interface", key: "chatAgentPlugins", value: "auto", scope: "user",
    workspaceId: "site-prefs", principalId: "alice", callerPrincipalId: "alice", authWorkspaceId: "site-prefs",
  }, optional: { expectedRevisionSeq: 7 } }, { via: "replacement", input: {
    namespace: "core.interface", key: "chatAgentPlugins", value: "auto", scope: "user",
    workspaceId: "site-prefs", principalId: "bob", callerPrincipalId: "bob", authWorkspaceId: "site-prefs",
  }, optional: { expectedRevisionSeq: 11 } }]);
});

test("memory provider faces resolve the seeded workspace through this root's layout lazily", async t => {
  const layout = createTempSiteLayoutFixture({});
  t.after(layout.cleanup);
  const requests: Array<{ workspaceId: string }> = [];
  const fragment = memoryAssistantCredentialDeps({
    agentPluginLayout: { forWorkspace: (input: { workspaceId: string }) => {
      requests.push(input);
      return layout.deps.agentPluginLayout.forWorkspace(input);
    } },
    clock: { nowMs: () => Date.parse(AT), nowIso: () => AT }, idGen: { newId: () => "unused" },
    identity: { authorize: async () => ({ allowed: true, reason: "fixture" }) },
    settingsRepo: new InMemorySettingsRepo(), settingsPrincipals: {},
  } as unknown as MemoryRootContext);
  assert.deepEqual(requests, []);
  assert.ok(fragment.providerFaces.affectedPluginIds);
  assert.deepEqual(await fragment.providerFaces.affectedPluginIds({ pluginId: "unlinked-fixture" }), ["unlinked-fixture"]);
  assert.deepEqual(requests, [{ workspaceId: seededWorkspace.id }]);
});

// The fragment eagerly reads the comments module and capability; chart tests never touch them.
const COMMENTS_FIXTURE = { commentsModule: {}, commentsCapability: {} };

test("memory chart snapshots read the live browser generation and use the host's Recharts default", async () => {
  let generation = 4;
  const requests: Record<string, never>[] = [];
  const fragment = memoryCommentsPluginDeps({ ...COMMENTS_FIXTURE, settingsRepo: new InMemorySettingsRepo(), pluginRuntime: {
    browserProviders: (input: Record<string, never>) => { requests.push(input); return { generation, providers: [] }; },
  } } as unknown as MemoryRootContext);
  assert.deepEqual(requests, []);
  assert.deepEqual(await fragment.chartProviderSnapshot(), {
    siteProvider: "plugin.recharts", providers: [], generation: '[4,"plugin.recharts",[]]',
  });
  generation = 9;
  assert.deepEqual(await fragment.chartProviderSnapshot(), {
    siteProvider: "plugin.recharts", providers: [], generation: '[9,"plugin.recharts",[]]',
  });
  assert.deepEqual(requests, [{}, {}]);
});

test("memory chart snapshots read the seeded workspace's stored preference on each call", async () => {
  const settingsRepo = new InMemorySettingsRepo();
  let sequence = 0;
  const settings = { settingsRepo, ensureSettingDefinitions, clock: { nowMs: () => Date.parse(AT) },
    ids: { newId: () => `chart-${++sequence}` }, principals: { findActiveById: async ({ id }: { id: string }) => ({ id }) } };
  await ensureChartProviderSetting({ deps: settings, systemPrincipalId: "boot" });
  const fragment = memoryCommentsPluginDeps({ ...COMMENTS_FIXTURE, settingsRepo, pluginRuntime: {
    browserProviders: () => ({ generation: 2, providers: [] }),
  } } as unknown as MemoryRootContext);
  const input = { namespace: "core.charts", key: "provider", scope: "workspace" as const,
    value: "plugin.other-site", workspaceId: "other-site", callerPrincipalId: "owner", authWorkspaceId: "other-site" };
  const deps = { ...settings, repo: settingsRepo, authorize: async () => ({ allowed: true, reason: "fixture" }) };
  await set({ deps, input });
  assert.equal((await fragment.chartProviderSnapshot()).siteProvider, "plugin.recharts");
  await set({ deps, input: { ...input, workspaceId: seededWorkspace.id, authWorkspaceId: seededWorkspace.id, value: "core.table" } });
  assert.deepEqual(await fragment.chartProviderSnapshot(), {
    siteProvider: "core.table", providers: [], generation: '[2,"core.table",[]]',
  });
});

test("memory page undo restores the prior HTML embed references through the composed store", async t => {
  const deps = createRouteDeps();
  t.mock.method(deps.clock, "nowMs", () => Date.parse(AT));
  t.mock.method(deps.clock, "nowIso", () => AT);
  const workspaceId = deps.workspaceId;
  const pageId = "page-with-undo", otherPageId = "untouched-page";
  const oldHtml = `<div data-embed-config='{"type":"widget","id":"prior-widget"}'></div>`;
  await deps.postRepo.save(buildPostRecord({ id: pageId, workspaceId, kind: "page", bodyFormat: "html",
    bodyHtml: "<p>current content</p>", version: 7, updatedAt: AT }));
  const sibling = { workspaceId, sourceEntryId: otherPageId, sourceKind: "page-html-embed" as const,
    targetKind: "entry" as const, targetId: "other-widget", fieldPath: "bodyHtml[embed:widget#1]" };
  await deps.entryRefsRepo.replaceForSource({ workspaceId, sourceEntryId: otherPageId, refs: [sibling] });
  assert.deepEqual(await deps.entryRefsRepo.findBySource({ workspaceId, sourceEntryId: pageId }), []);
  const reverter = deps.revertRegistry.resolve("page-html", "update");
  assert.ok(reverter);
  await reverter.applyInverse({ workspaceId, item: {
    id: "undo-item", changeSetId: "undo-set", entityType: "page-html", entityId: pageId, operation: "update",
    position: 0, entityVersionAtApply: 7, inversePayload: { format: "html", html: oldHtml },
  } }, { actorId: "restorer" });

  assert.equal((await deps.postRepo.findById({ workspaceId, id: pageId }))?.bodyHtml, oldHtml);
  assert.deepEqual(await deps.entryRefsRepo.findBySource({ workspaceId, sourceEntryId: pageId }), [{
    workspaceId, sourceEntryId: pageId, sourceKind: "page-html-embed", targetKind: "entry",
    targetId: "prior-widget", fieldPath: "bodyHtml[embed:widget#1]",
  }]);
  assert.deepEqual(await deps.entryRefsRepo.findBySource({ workspaceId, sourceEntryId: otherPageId }), [sibling]);
});

test("memory widget post writes enforce the host's reserved slugs even if the caller supplies an empty set", async () => {
  const deps = createRouteDeps();
  const workspaceId = deps.workspaceId;
  const page = buildPostRecord({ id: "widget-host-page", workspaceId, kind: "page", slug: "about", version: 3, updatedAt: AT });
  await deps.postRepo.save(page);
  assert.ok(deps.widgetPostWrites);
  const write = {
    deps: { repo: deps.postRepo, clock: deps.clock, outbox: deps.outbox, reservedSegments: new Set<string>() },
    input: { workspaceId, id: page.id, title: page.title, slug: "admin", expectedVersion: 3,
      bodyJson: page.bodyJson, status: page.status },
  };
  await assert.rejects(deps.widgetPostWrites.updatePost(write),
    (error: unknown) => error instanceof PostValidationError && error.message === "slug 'admin' is reserved");
  assert.deepEqual(await deps.postRepo.findById({ workspaceId, id: page.id }), page);
});
