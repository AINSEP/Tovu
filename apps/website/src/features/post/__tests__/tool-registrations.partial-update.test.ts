import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import { Validator, type Schema } from "@cfworker/json-schema";

import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createPost } from "@jini-ai/cms/posts/post-create";
import type { PostRepoPort } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "../repo.memory.js";
import { buildPostRegistrations } from "../tool-registrations.js";
import { type PostToolDeps } from "../tool-registrations.js";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { DEFAULT_PAGE_SKELETON } from "../../pages/skeleton.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { InMemoryPresentationSettingsRepo } from "../../presentation/index.js";
import type { DiscoveredTheme } from "../../theme/index.js";
import { createPostReverters } from "@jini-ai/cms/posts/reverters";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";


/**
 * @file S7 (`fix-plan-tool-design-2026-09-24.md` row "content_post_update takes a partial patch")
 * — RED-first for the partial-patch shape: `id` is required, `kind` can derive from storage, and
 * `title`/`slug`/`bodyJson`/`status` are each independently optional, filled from the stored row
 * for whatever the caller omits.
 */

const WORKSPACE_ID = "ws-post-partial-update";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-24T00:00:00.000Z";
const EMPTY_DOC = { type: "doc", content: [] };

function fakeRouteDeps(postRepo: InMemoryPostRepo = new InMemoryPostRepo({})) {
  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: new InMemoryOutbox(),
    bus: new InMemoryEventBus(),
    postRepo,
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as PostToolDeps;
  return { deps, postRepo };
}

function registrationsFor(deps: PostToolDeps): Map<string, ToolRegistration> {
  return new Map(
    buildPostRegistrations(deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).map((r) => [r.descriptor.id, r])
  );
}

/** Checked registry lookup — mirrors every sibling suite's own. */
function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

function call(registration: ToolRegistration, input: unknown) {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  };
  return registration.handler(ctx);
}

async function seedPost(postRepo: InMemoryPostRepo, overrides: Record<string, unknown> = {}) {
  await postRepo.save({
    id: "p1",
    workspaceId: WORKSPACE_ID,
    title: "Original Title",
    slug: "original-slug",
    bodyJson: EMPTY_DOC,
    status: "draft",
    kind: "post",
    updatedAt: NOW,
    version: 1,
    ...overrides,
  } as never);
}

async function storedPost(postRepo: InMemoryPostRepo) {
  const row = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" });
  assert.ok(row, "expected the seeded post to still exist");
  return row;
}

test("a template-only patch persists the page choice, exposes it on reads and records a working undo", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo, { kind: "page", templateChoice: "old.html", bodyFormat: "html", bodyHtml: "<p>Keep this page body</p>" });
  deps.presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [{ workspaceId: WORKSPACE_ID, activeThemeId: "chosen", updatedAt: NOW }] });
  deps.themes = [{ status: "valid", manifest: { id: "chosen", templates: ["page.html"] } } as DiscoveredTheme];
  const tools = registrationsFor(deps);
  const before = await storedPost(postRepo);
  const result = await call(tool(tools, "content_post_update"), { id: "p1", kind: "page", template: "page.html", expectedVersion: 1 }) as { post: { template: string } };
  assert.equal(result.post.template, "page.html");
  assert.deepEqual(await storedPost(postRepo), { ...before, templateChoice: "page.html", version: 2 });
  const read = await call(tool(tools, "content_post_get"), { id: "p1", kind: "page" }) as { post: { template: string } };
  assert.equal(read.post.template, "page.html");
  const changes = await deps.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID });
  assert.equal(changes.length, 1);
  const change = await deps.changeSets.findById({ workspaceId: WORKSPACE_ID, id: changes[0]!.id });
  assert.ok(change);
  assert.equal((change.items[0]!.inversePayload as { templateChoice: string }).templateChoice, "old.html");
  await createPostReverters({ ...deps, forgetRemoved: deps.forgetRemovedPost }).update.applyInverse({ workspaceId: WORKSPACE_ID, item: change.items[0]! });
  assert.equal((await storedPost(postRepo)).templateChoice, "old.html");
  assert.equal((await storedPost(postRepo)).version, 3);
});

test("the existing update tool advertises the optional template field and how to discover choices", () => {
  const definition = postAgentToolCatalog.find(entry => entry.name === "content_post_update");
  assert.ok(definition);
  const schema = definition.inputSchema as { required: string[]; properties: { template: { type: string[] } } };
  assert.deepEqual(schema.required, ["id", "expectedVersion"]);
  assert.deepEqual(schema.properties.template.type, ["string", "null"]);
  assert.match(definition.description, /content_post_preview.availableTemplates/);
});

test("template omission keeps the saved choice; empty and null choices retain their distinct meanings", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo, { kind: "page", templateChoice: "old.html" });
  const update = tool(registrationsFor(deps), "content_post_update");
  await call(update, { id: "p1", kind: "page", expectedVersion: 1, title: "New title" });
  assert.equal((await storedPost(postRepo)).templateChoice, "old.html");
  for (const template of ["", null]) {
    const result = await call(update, { id: "p1", kind: "page", expectedVersion: (await storedPost(postRepo)).version, template }) as { post: { template: string | null } };
    assert.equal(result.post.template, template);
    assert.equal((await storedPost(postRepo)).templateChoice, template);
  }
});

test("template-only patches retain the existing version-conflict guard", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo, { kind: "page", templateChoice: "old.html", version: 2 });
  const before = await storedPost(postRepo);
  await assert.rejects(call(tool(registrationsFor(deps), "content_post_update"), { id: "p1", kind: "page", template: "", expectedVersion: 1 }), /VERSION_CONFLICT/);
  assert.deepEqual(await storedPost(postRepo), before);
  assert.deepEqual(await deps.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

/* ------------------------------------------------------------------------------------------------
 * (a) Title-only update
 * ---------------------------------------------------------------------------------------------- */

test("content_post_update: a title-only patch changes ONLY title — slug/bodyJson/status stay the stored values", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  const bodyJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Existing published body" }] }] };
  await seedPost(postRepo, { bodyJson, status: "published" });
  const registrations = registrationsFor(deps);

  const result = (await call(tool(registrations, "content_post_update"), {
    id: "p1",
    kind: "post",
    expectedVersion: 1,
    title: "New Title",
  })) as { post: { title: string; slug: string; bodyJson: unknown; status: string; publicUrl: string | null; adminUrl: string } };

  assert.equal(result.post.title, "New Title");
  assert.equal(result.post.slug, "original-slug");
  assert.equal(result.post.publicUrl, "/original-slug");
  assert.equal(result.post.adminUrl, "/admin/posts/p1");
  assert.deepEqual(result.post.bodyJson, bodyJson);
  assert.equal(result.post.status, "published");

  const after = await storedPost(postRepo);
  assert.equal(after.title, "New Title");
  assert.equal(after.slug, "original-slug");
  assert.deepEqual(after.bodyJson, bodyJson);
  assert.equal(after.status, "published");
  assert.equal(after.version, 2);
});

/* ------------------------------------------------------------------------------------------------
 * (b) {id, kind, status:"published"} publishes — no separate set-status tool
 * (expectedVersion is sent too)
 * ---------------------------------------------------------------------------------------------- */

test("content_post_update: {id, kind, expectedVersion, status:'published'} alone publishes the row", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo);
  const registrations = registrationsFor(deps);

  const result = (await call(tool(registrations, "content_post_update"), {
    id: "p1",
    kind: "post",
    expectedVersion: 1,
    status: "published",
  })) as { post: { status: string; title: string; slug: string; publicUrl: string | null; adminUrl: string } };

  assert.equal(result.post.status, "published");
  assert.equal(result.post.title, "Original Title");
  assert.equal(result.post.slug, "original-slug");
  assert.equal(result.post.publicUrl, "/original-slug");
  assert.equal(result.post.adminUrl, "/admin/posts/p1");

  const after = await storedPost(postRepo);
  assert.equal(after.status, "published");
});

/* ------------------------------------------------------------------------------------------------
 * (c) {id, kind} alone — nothing to change — is rejected, and nothing is written
 * (expectedVersion is sent too)
 * ---------------------------------------------------------------------------------------------- */

test("content_post_update: {id, kind, expectedVersion} alone is REJECTED — nothing to change", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo);
  const registrations = registrationsFor(deps);

  await assert.rejects(
    () => call(tool(registrations, "content_post_update"), { id: "p1", kind: "post", expectedVersion: 1 }),
    (err: unknown) =>
      err instanceof Error &&
      err.message === "content_post_update: send at least one of title, slug, bodyJson, status, publishAt, featuredImage, featured, author, showAuthor or template. Nothing was changed."
  );

  const after = await storedPost(postRepo);
  assert.equal(after.version, 1, "a rejected no-op call must not advance the row's version");
  assert.equal(after.title, "Original Title");
});

/* ------------------------------------------------------------------------------------------------
 * (d) A partial patch with no expectedVersion is still CAS-checked at write time
 * ---------------------------------------------------------------------------------------------- */

/**
 * A repo double whose READS are frozen to a version older than what is really stored — every
 * `findById` reports `frozenVersion` no matter how many times it is called, while `save`/
 * `saveIfVersion`/everything else operates on the real, current row. This is what "a human save
 * landed between this handler's read and `updatePost`'s write" looks like when driven through a
 * single, synchronous test call: both reads this ONE `content_post_update` invocation takes
 * (`captureInverse`'s own, then `updatePost`'s internal re-read) see the pre-save version, while
 * the row underneath has already moved past it — exactly the gap S7's `basisVersion` merge exists
 * to catch. Built as a `Proxy` rather than a subclass so every OTHER `PostRepoPort` method
 * (`transaction`, `appendRevision`, `findBySlug`, …) keeps its real, un-frozen behavior with no
 * per-method delegation to maintain.
 */
function staleReadPostRepo(inner: InMemoryPostRepo, frozenVersion: number): PostRepoPort {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "findById") {
        return async (args: { workspaceId: string; id: string }) => {
          const row = await target.findById(args);
          return row ? { ...row, version: frozenVersion } : row;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as PostRepoPort;
}

test("content_post_update: a partial patch with a stale version conflicts even when the reads agree", async () => {
  const inner = new InMemoryPostRepo({});
  // The row a concurrent human save already landed on — real, current version 2.
  await inner.save({
    id: "p1",
    workspaceId: WORKSPACE_ID,
    title: "Human's edit",
    slug: "original-slug",
    bodyJson: EMPTY_DOC,
    status: "draft",
    kind: "post",
    updatedAt: NOW,
    version: 2,
  } as never);
  // This handler's own read (and updatePost's internal re-read) sees only version 1 — the basis a
  // caller who read the row before the human's save would have had.
  const postRepo = staleReadPostRepo(inner, 1);
  const { deps } = fakeRouteDeps(postRepo as InMemoryPostRepo);
  const registrations = registrationsFor(deps);

  await assert.rejects(
    () => call(tool(registrations, "content_post_update"), { id: "p1", kind: "post", expectedVersion: 1, title: "Agent's title" }),
    (err: unknown) => err instanceof Error && err.message.includes("VERSION_CONFLICT")
  );

  // Nothing landed: the REAL stored row (read straight off `inner`, bypassing the stale proxy) is
  // still the human's edit, still at version 2.
  const real = await inner.findById({ workspaceId: WORKSPACE_ID, id: "p1" });
  assert.ok(real);
  assert.equal(real!.title, "Human's edit");
  assert.equal(real!.version, 2);
});

/* ------------------------------------------------------------------------------------------------
 * (e) A title-only patch on a bespoke-HTML page succeeds — the omitted bodyJson is filled from
 * `existing` BEFORE the S3 html-body guard runs, not compared against the raw (absent) input.
 * ---------------------------------------------------------------------------------------------- */

async function seedHtmlPage(deps: PostToolDeps, postRepo: InMemoryPostRepo, html: string) {
  await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo: postRepo, clock: deps.clock },
    input: { workspaceId: WORKSPACE_ID, id: "page-1", title: "Pricing", kind: "page" },
  });
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WORKSPACE_ID, postId: "page-1" }, deps: { repo: postRepo, clock: deps.clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
  await store.ensureHtmlFormat({ seedHtml: DEFAULT_PAGE_SKELETON });
  await store.read();
  await store.write({ html });
}

test("content_post_update: a title-only patch on a bespoke-HTML page SUCCEEDS — the omitted bodyJson never reaches the S3 guard as a change", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  const generated = `<section data-agent-element="page-hero" data-agent-role="region"><h1>Pricing</h1></section>`;
  await seedHtmlPage(deps, postRepo, generated);
  const before = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(before, "the seeded page is stored");
  const registrations = registrationsFor(deps);

  const result = (await call(tool(registrations, "content_post_update"), {
    id: "page-1",
    kind: "page",
    expectedVersion: before?.version,
    title: "Pricing and plans",
  })) as { post: { title: string; version: number } };

  assert.equal(result.post.title, "Pricing and plans");

  const after = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(after);
  assert.equal(after!.title, "Pricing and plans");
  assert.equal(after!.bodyFormat, "html");
  assert.equal(after!.bodyHtml, generated, "the html body must survive a title-only patch untouched");
});

/* ------------------------------------------------------------------------------------------------
 * (f) A SENT field keeps the full-record shape's validation: an empty title/slug is still rejected
 * ---------------------------------------------------------------------------------------------- */

test("content_post_update: an empty title or slug on a partial patch is rejected exactly as the full-record shape rejected it", async () => {
  for (const key of ["title", "slug"] as const) {
    const { deps, postRepo } = fakeRouteDeps();
    await seedPost(postRepo);
    const registrations = registrationsFor(deps);

    await assert.rejects(
      () => call(tool(registrations, "content_post_update"), { id: "p1", kind: "post", expectedVersion: 1, [key]: "" }),
      (err: unknown) => err instanceof Error && err.message.startsWith(`'${key}' (non-empty string) is required`)
    );
    assert.equal((await storedPost(postRepo)).version, 1, `a rejected empty ${key} must not write`);
  }
});

/* ------------------------------------------------------------------------------------------------
 * (g) A FULL four-field call with no expectedVersion gains no basis — the old opt-in behavior
 * was removed: the full update shape requires a version
 * ---------------------------------------------------------------------------------------------- */

test("content_post_update: an unversioned full update is refused before replacing the saved row", async () => {
  const inner = new InMemoryPostRepo({});
  await inner.save({
    id: "p1",
    workspaceId: WORKSPACE_ID,
    title: "Human's edit",
    slug: "original-slug",
    bodyJson: EMPTY_DOC,
    status: "draft",
    kind: "post",
    updatedAt: NOW,
    version: 2,
  } as never);
  const { deps } = fakeRouteDeps(staleReadPostRepo(inner, 1) as InMemoryPostRepo);
  const registrations = registrationsFor(deps);

  await assert.rejects(() => call(tool(registrations, "content_post_update"), {
    id: "p1",
    kind: "post",
    title: "Agent's title",
    slug: "original-slug",
    bodyJson: EMPTY_DOC,
    status: "draft",
  }), { name: "ToolInputError", message: /expectedVersion is required/ });

  const real = await inner.findById({ workspaceId: WORKSPACE_ID, id: "p1" });
  assert.equal(real?.title, "Human's edit");
  assert.equal(real?.version, 2);
});

test("create results link to the public slug when published, and update removes that link when drafted", async () => {
  const { deps } = fakeRouteDeps();
  const registrations = registrationsFor(deps);
  const created = await call(tool(registrations, "content_post_create"), {
    kind: "post", title: "How Tovu Saves You Time", status: "published",
  }) as { post: { id: string; version: number; publicUrl: string | null; adminUrl: string } };
  assert.equal(created.post.publicUrl, "/how-tovu-saves-you-time");
  assert.equal(created.post.adminUrl, `/admin/posts/${created.post.id}`);
  const drafted = await call(tool(registrations, "content_post_update"), {
    kind: "post", id: created.post.id, expectedVersion: created.post.version, status: "draft",
  }) as { post: { publicUrl: string | null } };
  assert.equal(drafted.post.publicUrl, null);
});

test("T33: the update body schema accepts an empty editor paragraph and preserves existing widget styling", async (t) => {
  const cases = [
    { name: "empty paragraph without content", bodyJson: { type: "doc", content: [{ type: "paragraph" }] } },
    { name: "widget cssClass and htmlAttributes", bodyJson: { type: "doc", content: [
      { type: "widgetEmbed", attrs: { placementId: "placement-1", cssClass: "hero-widget", htmlAttributes: 'data-section="hero"' } },
    ] } },
  ];
  for (const { name, bodyJson } of cases) await t.test(name, async () => {
    const { deps, postRepo } = fakeRouteDeps();
    // These are existing editor-authored documents, returned unchanged during a title edit.
    await seedPost(postRepo, { bodyJson });
    const registration = tool(registrationsFor(deps), "content_post_update");
    const schema = registration.descriptor.inputSchema as { properties: { bodyJson: Schema } };
    // Use MCP's own validator on the published body subschema, where its local $defs resolve.
    // T33b covers the enclosing tool schema through MCP's own call path (embedded $defs scoping).
    const validation = new Validator(structuredClone(schema.properties.bodyJson), "2020-12", true).validate(bodyJson);
    // Expected RED: the schema requires paragraph.content and rejects the widget's styling attrs.
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    await call(registration, { id: "p1", kind: "post", title: "Retitled", bodyJson, expectedVersion: 1 });
    const saved = await storedPost(postRepo);
    assert.equal(saved.title, "Retitled");
    assert.deepEqual(saved.bodyJson, bodyJson, "editing a title must preserve the editor's document and styling");
  });
});

test("T33b: a partial update with a TipTap body passes MCP's full tool-schema validation and reaches the handler", async () => {
  const { buildToolIndex, handleToolCall } = await import("@jini-ai/mcp");
  const { deps, postRepo } = fakeRouteDeps();
  await seedPost(postRepo);
  const registration = tool(registrationsFor(deps), "content_post_update");
  let handlerCalls = 0;
  const mcpTool = { name: "content_post_update", description: registration.descriptor.description!, inputSchema: registration.descriptor.inputSchema as import("@jini-ai/mcp").McpToolDef["inputSchema"],
    handler: async ({ args }: { args: unknown }) => { handlerCalls++; return call(registration, args); } };
  const bodyJson = { type: "doc", content: [{ type: "paragraph" }, { type: "paragraph", content: [{ type: "text", text: "Hi" }] }] };
  // The body schema's `#/$defs/...` refs are scoped to bodyJson's own $defs, not the tool root's.
  const reply = await handleToolCall({ name: mcpTool.name, tools: buildToolIndex({ tools: [mcpTool] }), ctx: { baseUrl: "http://unused.test", fetchImpl: async () => assert.fail("no network expected") } },
    { rawArgs: { id: "p1", kind: "post", title: "Retitled", bodyJson, expectedVersion: 1 } });
  assert.equal(reply.isError, undefined, JSON.stringify(reply.content));
  assert.equal(handlerCalls, 1);
  assert.deepEqual((await storedPost(postRepo)).bodyJson, bodyJson);
});
