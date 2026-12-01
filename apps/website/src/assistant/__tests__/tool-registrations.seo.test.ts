import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file Covers the 6 SEO tools: catalog completeness (every entry wired — nothing withheld in this
 * domain), published contracts, risk cross-check, the ADR-021 authorization half (mixed:
 * `seo_get_entry_meta`/`seo_analyze_entry`/`seo_get_settings`/`seo_regenerate_sitemap` are
 * explicit-handler-checked; `seo_set_entry_overrides`/`seo_set_settings` are self-enforcing
 * chokepoints), and a multi-tool workflow test (set overrides -> get to verify -> analyze).
 *
 * Uses the REAL in-memory `PostRepoPort`/`SettingsRepoPort` adapters and the real
 * `getEntryMeta`/`analyzeEntry`/`setEntrySeoOverrides`/`getSeoSettings`/`setSeoSettings`/
 * `regenerateSitemapCache` domain functions, so "the override actually landed" is asserted against
 * real repo state, not a spy.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { ForbiddenError } from "@jini-ai/cms/core";
import { InMemoryPostRepo } from "../../features/post/index.js";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemorySettingsRepo } from "../../features/settings/index.js";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import {
  InMemoryAssetRenditionRepo,
  InMemoryMediaRepo,
  InMemoryTransformDefinitionRepo,
} from "../../features/media/index.js";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { type AgentToolDefinition } from "@jini-ai/core";
import { ensureSeoSettingDefinitions, getSeoSettings } from "@jini-ai/cms/seo/site/settings";
import { createSitemapService, getSeoAgentToolCatalog, SITEMAP_INVALIDATED_EVENT } from "@jini-ai/cms/seo";
import { createSeoDeps, seoSettingsHostBindings } from "../../features/seo/index.js";
import { toolMetadata as seoToolMetadata } from "@jini-ai/core/tool-metadata/seo";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { contributeSeoTools } from "@jini-ai/cms/seo/site/tool-registrations";

import {
  assertRiskMetadataIsWirable,
  buildAssistantToolRegistrations,
} from "../tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";
import { createVerifiedOrigin, InMemoryOriginSettingRepo, OriginRegistry } from "@jini-ai/core/contracts/server/verified-origin";

// Both registries use the same domain identity; an empty derived registry needs no separate selector.
function contributionDomain({ contribution }: { contribution: { readonly domain: string } }, _optional = {}): string {
  return contribution.domain;
}

const contributions = {
  contributors: createContributionRegistry<OwnedToolContributor, string>({ keyOf: contributionDomain }),
  derivedContributors: createContributionRegistry<OwnedDerivedToolContributor, string>({ keyOf: contributionDomain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
// Reset first to isolate this file's registrations in the process registry.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeSeoTools({ toolMetadata: seoToolMetadata, hostReads: contentReadVocabulary, settingsLedger: seoSettingsHostBindings }) });

const WORKSPACE_ID = "ws-seo-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function seedPost(overrides: Partial<PostRecord> = {}): PostRecord {
  return buildPostRecord({
    id: "post-1",
    workspaceId: WORKSPACE_ID,
    title: "Hello World",
    slug: "hello-world",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "An excerpt body." }] }] },
    status: "published",
    kind: "post",
    updatedAt: NOW,
    version: 1,
    seoExtJson: null,
    ...overrides,
  });
}

async function fakeRouteDeps(options: { allow?: boolean; posts?: PostRecord[] } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];

  const postRepo = new InMemoryPostRepo({}, { initialRows: options.posts ?? [seedPost()] });
  const settingsRepo = new InMemorySettingsRepo();

  const clock = { nowMs: () => Date.parse(NOW), nowIso: () => NOW };
  let idCounter = 0;
  const idGen = { newId: () => `seo-tool-id-${++idCounter}` };
  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };
  const principalRepo = new InMemoryPrincipalRepo({}, { initialRows: [] });
  const originRegistry = new OriginRegistry({ repo: new InMemoryOriginSettingRepo({ seeds: [{
    workspaceId: WORKSPACE_ID,
    origin: createVerifiedOrigin({ scheme: "https", host: "example.test", verifiedAt: NOW, source: "workspace-setting" }),
    redirectAllowlist: [],
  }] }) });

  await ensureSeoSettingDefinitions(
    { ...seoSettingsHostBindings, settingsRepo, clock, ids: idGen, principals: principalRepo },
    { workspaceId: WORKSPACE_ID, systemPrincipalId: "system-seo" },
  );

  // bebc5736f: SEO writes enqueue `seo.sitemap_invalidated` so the serving process (not only this
  // one) drops its cached sitemap; the real in-memory outbox and bus carry it here.
  const bus = new InMemoryEventBus();
  // 2026-10-05: one image and one video asset, for the SEO image fields' non-image refusal.
  const mediaRepo = new InMemoryMediaRepo({}, { initialRows: [] });
  const mediaContentTypeStore = new InMemoryMediaContentTypeStore();
  for (const [id, sha256, contentType] of [["m-share", "sha-share", "image/png"], ["m-clip", "sha-clip", "video/mp4"]]) {
    await mediaRepo.save({ id, workspaceId: WORKSPACE_ID, title: id, slug: id, alt: "", caption: "", credit: "", source: { sha256 }, status: "active", createdAt: NOW, updatedAt: NOW, version: 1, width: null, height: null, cssClass: null, htmlAttributes: null } as never);
    await mediaContentTypeStore.set({ workspaceId: WORKSPACE_ID, sha256, contentType });
  }
  const deps = {
    workspaceId: WORKSPACE_ID,
    seoReady: Promise.resolve(),
    outbox: new InMemoryOutbox(),
    bus,
    postRepo,
    settingsRepo,
    principalRepo,
    mediaRepo,
    mediaContentTypeStore,
    assetRenditionRepo: new InMemoryAssetRenditionRepo({}, { initialRows: [] }),
    transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}, { initialRows: [] }),
    clock,
    idGen,
    authorize,
    originRegistry,
  };

  const seoDeps = createSeoDeps({ deps }, {});
  const sitemapService = createSitemapService({ deps: seoDeps }, {});
  return { deps: { ...deps, seoDeps, sitemapService } as unknown as RegistryDepsWithoutLimiter, authorizeCalls, postRepo, settingsRepo, bus };
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function seoRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } }).filter((r) => r.descriptor.id.startsWith("seo_") || r.descriptor.id === "content_read.seo_entry_meta").map((r) => [r.descriptor.id, r]));
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = seoRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = getSeoAgentToolCatalog().find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

const ALL_SEO_TOOL_IDS = ["content_read.seo_entry_meta", "seo_analyze_entry", "seo_set_entry_overrides", "seo_get_settings", "seo_set_settings", "seo_regenerate_sitemap"];

// ---------------------------------------------------------------------------
// 1. Catalog completeness — every entry wired, nothing withheld
// ---------------------------------------------------------------------------

test("exactly the 6 SEO catalog entries are registered — nothing withheld in this domain", async () => {
  const { deps } = await fakeRouteDeps();
  assert.deepEqual([...seoRegistrations(deps).keys()].sort(), [...ALL_SEO_TOOL_IDS].sort());
  assert.equal(getSeoAgentToolCatalog().length, 6, "sanity: the full SEO catalog is still 6 entries");
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired SEO registration publishes its catalog entry's inputSchema and description verbatim", async () => {
  const { deps } = await fakeRouteDeps();
  for (const [id, registration] of seoRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.seo_entry_meta") continue;
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).inputSchema, `${id}'s published schema must be its catalog entry's`);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).description);
  }
});

test("requiresConfirmation is unset on every wired SEO tool", async () => {
  const { deps } = await fakeRouteDeps();
  for (const [, registration] of seoRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for every wired SEO tool", async () => {
  const { deps } = await fakeRouteDeps();
  for (const id of seoRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.seo_entry_meta") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a SEO catalog entry cannot downgrade its own risk — declaring sideEffects:'none' for seo_set_settings fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "seo_set_settings", catalogEntry: { ...catalogEntry("seo_set_settings"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired SEO registration", async () => {
  const { deps } = await fakeRouteDeps();
  for (const [toolId, registration] of seoRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2)
// ---------------------------------------------------------------------------

test("seo_get_entry_meta: calls authorize() with 'admin.seo.manage' and the run's principal", async () => {
  const { deps, authorizeCalls } = await fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired(deps, "content_read.seo_entry_meta").handler(executionContext({ entryId: "post-1" }));

  assert.ok(authorizeCalls.length >= 1);
  assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
  assert.equal(authorizeCalls[0].permission, "admin.seo.manage");
  assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
});

test("seo_get_entry_meta: a denied principal is rejected", async () => {
  const { deps } = await fakeRouteDeps({ allow: false });

  await assert.rejects(
    () => wired(deps, "content_read.seo_entry_meta").handler(executionContext({ entryId: "post-1" })),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match((error as Error).message, /is not authorized for/);
      return true;
    },
  );
});

test("seo_analyze_entry: a denied principal is rejected", async () => {
  const { deps } = await fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired(deps, "seo_analyze_entry").handler(executionContext({ entryId: "post-1" })), /is not authorized for 'admin\.seo\.manage'/);
});

test("seo_get_settings: a denied principal is rejected", async () => {
  const { deps } = await fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired(deps, "seo_get_settings").handler(executionContext({})), /is not authorized for 'admin\.seo\.manage'/);
});

test("seo_regenerate_sitemap: a denied principal is rejected", async () => {
  const { deps } = await fakeRouteDeps({ allow: false });
  await assert.rejects(() => wired(deps, "seo_regenerate_sitemap").handler(executionContext({})), /is not authorized for 'admin\.seo\.manage'/);
});

test("seo_set_entry_overrides: self-enforcing chokepoint — a denied principal is rejected and nothing is written", async () => {
  const { deps, postRepo } = await fakeRouteDeps({ allow: false });
  const before = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "post-1" });

  await assert.rejects(
    () => wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 1, title: "New title" })),
    (error: unknown) => {
      assert.ok(error instanceof ForbiddenError, `expected a ForbiddenError, got ${String(error)}`);
      return true;
    },
  );

  const after = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "post-1" });
  assert.deepEqual(after, before, "the permission gate must run ahead of any durable effect");
});

test("seo_set_settings: self-enforcing chokepoint — a denied principal is rejected and nothing is written", async () => {
  const { deps, settingsRepo } = await fakeRouteDeps({ allow: false });
  const before = await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID });

  // The settings write-service's own `set()` throws its local `features/settings/errors.ts`
  // `ForbiddenError` (a DIFFERENT class from `core/commands`'s, which `setEntrySeoOverrides` above
  // throws) — asserting the shared message shape rather than a specific class, since both are
  // legitimate "denied" outcomes from two different self-enforcing chokepoints.
  await assert.rejects(
    () => wired(deps, "seo_set_settings").handler(executionContext({ titleTemplate: "%s — Denied" })),
    (error: unknown) => {
      assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`);
      assert.match((error as Error).message, /is not authorized for/);
      return true;
    },
  );

  const after = await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID });
  assert.deepEqual(after, before, "the permission gate must run ahead of any durable effect");
});

test("seo_set_entry_overrides: rejects an unregistered field the same way the chokepoint does, with the schema attached for retry", async () => {
  const { deps } = await fakeRouteDeps();
  await assert.rejects(
    () => wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 1, notAField: "x" })),
    /Fix the input and retry/,
  );
});

// 2026-10-05: the defaultOgImage image check reads the media library, so seo_set_settings
// authorizes before it — a denied caller learns nothing about the asset it names.
test("seo_set_settings: a denied principal naming a video gets the permission error, not the image refusal", async () => {
  const { deps, settingsRepo } = await fakeRouteDeps({ allow: false });
  const before = await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID });
  await assert.rejects(
    () => wired(deps, "seo_set_settings").handler(executionContext({ defaultOgImage: "m-clip:og" })),
    (error: unknown) => {
      assert.match((error as Error).message, /is not authorized for 'admin\.seo\.manage'/);
      assert.doesNotMatch((error as Error).message, /not an image|video/);
      return true;
    },
  );
  assert.deepEqual(await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID }), before);
});

test("seo_set_entry_overrides and seo_set_settings refuse a video as a share image, nothing written", async () => {
  const { deps, postRepo, settingsRepo } = await fakeRouteDeps();
  await assert.rejects(
    () => wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 1, ogImage: "m-clip:og" })),
    /ogImage: media asset 'm-clip' is video\/mp4, not an image\. A social share image must be an image\./,
  );
  const unchangedPost = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "post-1" });
  assert.ok(unchangedPost, "the rejected image must leave the entry present");
  assert.equal(unchangedPost.seoExtJson, null);
  const before = await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID });
  await assert.rejects(
    () => wired(deps, "seo_set_settings").handler(executionContext({ defaultOgImage: "m-clip:og" })),
    /defaultOgImage: media asset 'm-clip' is video\/mp4, not an image\. A social share image must be an image\./,
  );
  assert.deepEqual(await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID }), before);
  await wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 1, ogImage: "m-share:og" }));
  assert.equal((await wired(deps, "seo_set_settings").handler(executionContext({ defaultOgImage: "m-share:og" })) as { settings: { defaultOgImage?: string } }).settings.defaultOgImage, "m-share:og");
});

test("seo_get_entry_meta: an unknown entryId propagates SeoEntryNotFoundError unwrapped", async () => {
  const { deps } = await fakeRouteDeps();
  await assert.rejects(
    () => wired(deps, "content_read.seo_entry_meta").handler(executionContext({ entryId: "no-such-entry" })),
    /was not found/,
  );
});

// ---------------------------------------------------------------------------
// 5. Multi-tool workflow
// ---------------------------------------------------------------------------

test("workflow: set entry overrides, get entry meta to confirm the override is reflected, analyze to confirm the score improved", async () => {
  // Empty body: `deriveExcerpt` has no text to fall back to, so `description` is genuinely absent
  // (not merely un-overridden) until `seo_set_entry_overrides` sets one explicitly below.
  const { deps } = await fakeRouteDeps({ posts: [seedPost({ title: "Hello World", bodyJson: { type: "doc", content: [] } })] });

  const before = (await wired(deps, "seo_analyze_entry").handler(executionContext({ entryId: "post-1" }))) as {
    analysis: { score: number; issues: unknown[] };
  };
  assert.ok(before.analysis.issues.some((issue) => (issue as { code: string }).code === "missing_description"));

  await wired(deps, "seo_set_entry_overrides").handler(
    executionContext({ entryId: "post-1", expectedVersion: 1, title: "Custom Title", description: "A hand-written description." }),
  );

  const meta = (await wired(deps, "content_read.seo_entry_meta").handler(executionContext({ entryId: "post-1" }))) as {
    meta: { title: string; description?: string };
  };
  assert.equal(meta.meta.title, "Custom Title");
  assert.equal(meta.meta.description, "A hand-written description.");

  const after = (await wired(deps, "seo_analyze_entry").handler(executionContext({ entryId: "post-1" }))) as {
    analysis: { score: number; issues: unknown[] };
  };
  assert.equal(after.analysis.score, 100, "no more issues once title/description overrides are set");
  assert.equal(after.analysis.issues.length, 0);
});

test("workflow: set site-wide settings, get settings to confirm the patch landed and other fields are untouched", async () => {
  const { deps } = await fakeRouteDeps();

  const before = (await wired(deps, "seo_get_settings").handler(executionContext({}))) as {
    settings: { titleTemplate: string; sitemapEnabled: boolean };
  };
  assert.equal(before.settings.titleTemplate, "%s");
  assert.equal(before.settings.sitemapEnabled, true);

  await wired(deps, "seo_set_settings").handler(executionContext({ titleTemplate: "%s — My Site" }));

  const after = (await wired(deps, "seo_get_settings").handler(executionContext({}))) as {
    settings: { titleTemplate: string; sitemapEnabled: boolean };
  };
  assert.equal(after.settings.titleTemplate, "%s — My Site");
  assert.equal(after.settings.sitemapEnabled, true, "untouched field must survive the partial patch");
});

test("seo_regenerate_sitemap rebuilds the active cache rather than only acknowledging", async () => {
  const { deps, postRepo, bus } = await fakeRouteDeps();
  const invalidated: unknown[] = [];
  await bus.subscribe({ eventName: SITEMAP_INVALIDATED_EVENT, handler: async (event) => { invalidated.push(event.workspaceId); } });
  deps.sitemapService.invalidateSitemapCache({ workspaceId: WORKSPACE_ID }, {});
  try {
    assert.deepEqual((await deps.sitemapService.buildSitemap({ workspaceId: WORKSPACE_ID }, {})).map(({ loc }) => loc), ["https://example.test/hello-world"]);
    await postRepo.save(seedPost({ slug: "updated-slug", version: 2 }));
    assert.deepEqual((await deps.sitemapService.buildSitemap({ workspaceId: WORKSPACE_ID }, {})).map(({ loc }) => loc), ["https://example.test/hello-world"]);
    assert.deepEqual(await wired(deps, "seo_regenerate_sitemap").handler(executionContext({})), { accepted: true });
    assert.deepEqual((await deps.sitemapService.buildSitemap({ workspaceId: WORKSPACE_ID }, {})).map(({ loc }) => loc), ["https://example.test/updated-slug"]);
    // The serving process caches its own sitemap; only this event reaches it.
    assert.deepEqual(invalidated, [WORKSPACE_ID]);
  } finally {
    deps.sitemapService.invalidateSitemapCache({ workspaceId: WORKSPACE_ID }, {});
  }
});

test("SEO tools reject invalid settings without writes and clear an override back to the derived title", async () => {
  const { deps, settingsRepo } = await fakeRouteDeps();
  const before = await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID });
  await assert.rejects(wired(deps, "seo_set_settings").handler(executionContext({ titleTemplate: "no placeholder" })), /titleTemplate must contain '%s'/);
  assert.deepEqual(await getSeoSettings({ ...seoSettingsHostBindings, settingsRepo }, { workspaceId: WORKSPACE_ID }), before);
  await wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 1, title: "Override Title" }));
  const read = () => wired(deps, "content_read.seo_entry_meta").handler(executionContext({ entryId: "post-1" })) as Promise<{ meta: { title: string } }>;
  assert.equal((await read()).meta.title, "Override Title");
  await wired(deps, "seo_set_entry_overrides").handler(executionContext({ entryId: "post-1", expectedVersion: 2, title: null }));
  assert.equal((await read()).meta.title, "Hello World");
});

test('normalization: real snake_case SEO settings write succeeds; colliding spellings fail', async () => {
  const { executeRegisteredTool } = await import('./fixtures/execute-registered-tool.js');
  const { deps } = await fakeRouteDeps();
  const registration = wired(deps, 'seo_set_settings');
  const input = { default_description: 'Mingjie Zhai portfolio', title_template: '%s | Mingjie Zhai' };
  const result = await executeRegisteredTool({ registration, input }, { principalId: PRINCIPAL_ID });
  assert.equal(result.status, 'completed');
  const written = (result.output as { settings: { defaultDescription: string; titleTemplate: string } }).settings;
  assert.equal(written.defaultDescription, input.default_description);
  assert.equal(written.titleTemplate, input.title_template);
  const ambiguous = await executeRegisteredTool({ registration, input: { ...input, titleTemplate: '%s | Other' } }, { principalId: PRINCIPAL_ID });
  assert.equal(ambiguous.errorKind, 'validation');
  assert.match(ambiguous.error!, /Send only 'titleTemplate'/);
});

test('delegated normalization: SEO aliases return model-visible success and persist; collisions leave settings intact', async () => {
  const { executeDelegatedRegisteredTool, delegatedText } = await import('./fixtures/execute-registered-tool.js');
  const { deps } = await fakeRouteDeps();
  const registration = wired(deps, 'seo_set_settings');
  const reply = await executeDelegatedRegisteredTool({ registration, input: { default_description: 'Mingjie Zhai portfolio', title_template: '%s | Mingjie Zhai' } }, { principalId: PRINCIPAL_ID });
  const visible = JSON.parse(delegatedText(reply));
  assert.equal(visible.status, 'completed');
  assert.equal(visible.output.settings.defaultDescription, 'Mingjie Zhai portfolio');
  assert.match(delegatedText(reply), /title_template→titleTemplate/);
  const read = () => wired(deps, 'seo_get_settings').handler(executionContext({}));
  const before = await read();
  assert.equal((before as { settings: { titleTemplate: string } }).settings.titleTemplate, '%s | Mingjie Zhai');
  const refused = await executeDelegatedRegisteredTool({ registration, input: { title_template: 'bad', titleTemplate: 'other' } }, { principalId: PRINCIPAL_ID });
  assert.equal(refused.isError, true);
  assert.match(delegatedText(refused), /Send only 'titleTemplate'/);
  assert.deepEqual(await read(), before);
});
