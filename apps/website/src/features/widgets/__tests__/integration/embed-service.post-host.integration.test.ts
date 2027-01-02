import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import assert from "node:assert/strict";
import test from "node:test";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { restorePostForward } from "@jini-ai/cms/posts/post-trash";

import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from "@jini-ai/cms/content-types";
import { registerContentType } from "#src/features/content-types/write-service";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEntryRepo, createEntry, toEntryOutbox } from "@jini-ai/cms/entries";
import { randomUUID } from "node:crypto";
import { InMemoryPostRepo } from "#src/features/post/index";
import { type PostRecord } from "@jini-ai/cms/posts/post";
import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { insertWidgetEmbed, removeWidgetEmbed, reorderWidgetEmbeds, type EmbedServiceDeps } from "@jini-ai/cms/widgets";
import { WidgetInstanceNotFoundError } from "@jini-ai/cms/widgets";
import { createWidgetInstance, type WidgetWriteServiceDeps } from "@jini-ai/cms/widgets";
import { buildWidgetAreaFieldsJson, emptyWidgetAreaDoc, ensureWidgetContentTypesRegistered } from "@jini-ai/cms/widgets";
import { WIDGET_AREA_CONTENT_TYPE } from "@jini-ai/cms/widgets";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

/**
 * @file RED regression suite for the bug captured in
 * `ADS-memory/.local-artifacts/handoffs/2026-09-15-widgets-insert-embed-bug-EVIDENCE.md`: the
 * embed-mutation arms (`insertWidgetEmbed`/`removeWidgetEmbed`/`reorderWidgetEmbeds`) only ever
 * looked in the `entries` table for a host, so a real post/page (a DIFFERENT table,
 * `features/post`) always 404'd with a misleading "host entry was not found", even though
 * `content_read.content_post` finds the exact same id fine.
 *
 * Per `2026-09-15-widgets-insert-embed-PLAN.md` §4's RED-first instruction, this file must fail
 * against current HEAD without importing the not-yet-created `WidgetEmbedHostNotFoundError` /
 * `WidgetEmbedHostUnsupportedError` classes — an ESM link error on a not-yet-exported name would
 * kill the WHOLE file's tests at once, rather than failing each assertion on its own. Every
 * not-yet-existing error is therefore asserted by `err.name`/`err.message` string comparison only.
 */

const WORKSPACE_ID = "ws-1";
const OTHER_WORKSPACE_ID = "ws-other";
const ACTOR = { principalId: "user-1", kind: "user" as const };
const NOW = "2026-09-15T00:00:00.000Z";

function makeSharedRepos() {
  return {
    entryRepo: new InMemoryEntryRepo(),
    contentTypeRepo: new InMemoryContentTypeRepo(),
    entryRefsRepo: new InMemoryEntryRefsRepo(),
    postRepo: new InMemoryPostRepo({}),
    changeSets: new InMemoryChangeSetRepo(),
  };
}

let idCounter = 0;

function makeDeps(repos: ReturnType<typeof makeSharedRepos>, overrides: Partial<EmbedServiceDeps> = {}): EmbedServiceDeps {
  return {
    host: buildWidgetHostPorts({ postRepo: repos.postRepo, postWrites: { updatePost: (required, optional) => updatePost({ ...required, deps: { ...required.deps, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual, } }, optional), restorePostForward } }, {}),
    entryRepo: repos.entryRepo,
    contentTypeRepo: repos.contentTypeRepo,
    entryRefsRepo: repos.entryRefsRepo,
    postRepo: repos.postRepo,
    forgetRemovedPost: async () => assert.fail("embedding and compensation never remove a post"),
    changeSets: repos.changeSets,
    clock: { nowMs: () => Date.parse(NOW) },
    ids: { newId: () => `id-${++idCounter}` },
    authorize: async () => ({ allowed: true, reason: "test: always allow" }),
    outbox: new InMemoryOutbox(),
    ...overrides,
  } as EmbedServiceDeps;
}

function widgetWriteDeps(repos: ReturnType<typeof makeSharedRepos>): WidgetWriteServiceDeps {
  return { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}),
    entryRepo: repos.entryRepo,
    contentTypeRepo: repos.contentTypeRepo,
    entryRefsRepo: repos.entryRefsRepo,
    clock: { nowMs: () => Date.parse(NOW) },
    ids: { newId: () => `id-${++idCounter}` },
    authorize: async () => ({ allowed: true, reason: "test: always allow" }),
    outbox: new InMemoryOutbox(),
  };
}

async function makeWidgetInstance(repos: ReturnType<typeof makeSharedRepos>): Promise<string> {
  const { instance } = await createWidgetInstance({
    deps: widgetWriteDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, widgetType: "text", title: "Sidebar note", config: { body: "hi" } },
  });
  return instance.id;
}

/** Seeds a post row directly, mirroring `tool-registrations.optimistic-concurrency.test.ts:72-85`'s
 *  own `postRepo.save({...} as never)` pattern rather than going through `createPost` (which this
 *  suite must NOT depend on being wired to the embed path — that dependency is exactly the bug). */
async function seedPost(repos: ReturnType<typeof makeSharedRepos>, overrides: Partial<PostRecord> = {}): Promise<PostRecord> {
  const post = {
    id: `post-${++idCounter}`,
    workspaceId: WORKSPACE_ID,
    title: "Host Post",
    slug: `host-post-${idCounter}`,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [] }] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "draft",
    kind: "post",
    updatedAt: NOW,
    version: 1,
    ...overrides,
  } as PostRecord;
  await repos.postRepo.save(post as never);
  return post;
}

function embedsIn(bodyJson: unknown): Array<{ placementId: string; widgetEntryId: string }> {
  const content = (bodyJson as { content: unknown[] }).content;
  return content
    .filter((n) => (n as { type?: string }).type === "widgetEmbed")
    .map((n) => (n as { attrs: { placementId: string; widgetEntryId: string } }).attrs);
}

async function makeWidgetAreaHost(repos: ReturnType<typeof makeSharedRepos>): Promise<string> {
  await ensureWidgetContentTypesRegistered({
    deps: { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}), contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse(NOW) }, ids: { newId: () => `ct-${++idCounter}` }, outbox: new InMemoryOutbox() },
    workspaceId: WORKSPACE_ID,
  });
  const areaCreated = await createEntry({
    deps: { entryRepo: repos.entryRepo, contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse(NOW) }, ids: { newId: () => `area-${++idCounter}` }, authorize: PRE_AUTHORIZED, outbox: toEntryOutbox({ outbox: new InMemoryOutbox(), clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) },
    input: {
      actorId: ACTOR.principalId,
      actor: { id: ACTOR.principalId, kind: "user" },
      workspaceId: WORKSPACE_ID,
      type: WIDGET_AREA_CONTENT_TYPE,
      slug: `widget-area-${idCounter}`,
      title: "Footer area",
      fieldsJson: buildWidgetAreaFieldsJson({ payload: { regionKey: `footer-${idCounter}`, doc: emptyWidgetAreaDoc({}) } }),
    },
  });
  if (!areaCreated.ok) throw areaCreated.error;
  return areaCreated.value.entry.id;
}

test("REQ-44 post-host fix: insertWidgetEmbed against a kind:'post' doc host succeeds — one change set (entityType 'post'), refs extracted", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos);
  const widgetId = await makeWidgetInstance(repos);

  const { entry, placementId } = await insertWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: widgetId },
  });

  assert.equal(entry.id, post.id);
  assert.equal(entry.version, 2);

  const stored = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  const embeds = embedsIn(stored!.bodyJson);
  assert.equal(embeds[embeds.length - 1].placementId, placementId);
  assert.equal(embeds[embeds.length - 1].widgetEntryId, widgetId);

  const changeSets = await repos.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID });
  assert.equal(changeSets.length, 1);
  const withItems = await repos.changeSets.findById({ workspaceId: WORKSPACE_ID, id: changeSets[0].id });
  assert.equal(withItems?.items[0]?.entityType, "post");

  const refs = await repos.entryRefsRepo.findByTarget({ workspaceId: WORKSPACE_ID, targetKind: "entry", targetId: widgetId });
  assert.ok(refs.some((r) => r.sourceEntryId === post.id));
});

/**
 * 2026-09-18 post_revisions ledger addition — `writePostHostBody` (`Jini/packages/cms/src/widgets/embed-service.ts`) was flagged
 * as a call site worth checking carefully: it calls `updatePost(...)` from inside `executeCommand`'s
 * `mutation.execute`, not as a bare top-level call, so it was unclear whether it was a genuine
 * command-gateway write or a bypass of it. It is the former — this proves the post_revisions ledger
 * (wired inside `updatePost` itself) covers this sink BY CONSTRUCTION, with no change needed here.
 */
test("REQ-44 post-host fix: insertWidgetEmbed against a post host also appends a post_revisions row, proving the ledger covers this executeCommand-wrapped updatePost() call", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos);
  const widgetId = await makeWidgetInstance(repos);

  await insertWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: widgetId },
  });

  const revisions = await repos.postRepo.listRevisions({ workspaceId: WORKSPACE_ID, postId: post.id });
  assert.equal(revisions.length, 1, "updatePost's revision write must have run even though it was called from inside executeCommand's mutation.execute");
  assert.equal(revisions[0].op, "update");
  assert.equal(revisions[0].seq, 2, "seq must equal the post's version after the embed write");
});

test("REQ-44 post-host fix: insertWidgetEmbed against a kind:'page' doc host succeeds the same way", async () => {
  const repos = makeSharedRepos();
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Page introduction", marks: [{ type: "bold" }] }] };
  const page = await seedPost(repos, { kind: "page", bodyJson: { type: "doc", content: [paragraph] } });
  const widgetId = await makeWidgetInstance(repos);

  const { entry, placementId } = await insertWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: page.id, baseVersion: page.version, widgetEntryId: widgetId },
  });

  assert.equal(entry.id, page.id);
  assert.equal(entry.version, 2);
  const expectedBody = { type: "doc", content: [paragraph, { type: "widgetEmbed", attrs: { placementId, widgetEntryId: widgetId } }] };
  assert.deepEqual(entry.bodyJson, expectedBody);
  const stored = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: page.id });
  assert.deepEqual(stored?.bodyJson, expectedBody);
  assert.deepEqual(await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: page.id }), [
    { workspaceId: WORKSPACE_ID, sourceEntryId: page.id, sourceKind: "widget-embed", fieldPath: "bodyJson.content[1]", targetKind: "entry", targetId: widgetId },
  ]);
});

test("REQ-44 post-host fix: removeWidgetEmbed and reorderWidgetEmbeds against a post host succeed, version bumps, body updated", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos);
  const w1 = await makeWidgetInstance(repos);
  const w2 = await makeWidgetInstance(repos);

  const after1 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: w1 } });
  const after2 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: after1.entry.version, widgetEntryId: w2 } });
  assert.equal(after2.entry.version, 3);

  const reordered = await reorderWidgetEmbeds({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: after2.entry.version, orderedWidgetEntryIds: [w2, w1] },
  });
  assert.equal(reordered.entry.version, 4);
  assert.deepEqual(embedsIn(reordered.entry.bodyJson).map((e) => e.widgetEntryId), [w2, w1]);

  // `reorderWidgetEmbeds` mints a FRESH placementId per slot (see `reorderEmbedSlots`'s own doc) —
  // `after1.placementId` no longer exists post-reorder, so the current one must be read back off
  // the reordered body rather than reused from before the reorder.
  const reorderedPlacementId = embedsIn(reordered.entry.bodyJson).find((e) => e.widgetEntryId === w1)!.placementId;
  const removed = await removeWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: reordered.entry.version, placementId: reorderedPlacementId },
  });
  assert.equal(removed.entry.version, 5);
  assert.equal(embedsIn(removed.entry.bodyJson).length, 1);
  const keptPlacement = embedsIn(reordered.entry.bodyJson).find((embed) => embed.widgetEntryId === w2)!;
  const expectedBody = { type: "doc", content: [{ type: "paragraph", content: [] }, { type: "widgetEmbed", attrs: keptPlacement }] };
  assert.deepEqual(embedsIn(removed.entry.bodyJson), [keptPlacement]);
  assert.deepEqual(removed.entry.bodyJson, expectedBody);
  const stored = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  assert.equal(stored?.version, 5);
  assert.deepEqual(stored?.bodyJson, expectedBody);
  assert.deepEqual(await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: post.id }), [
    { workspaceId: WORKSPACE_ID, sourceEntryId: post.id, sourceKind: "widget-embed", fieldPath: "bodyJson.content[1]", targetKind: "entry", targetId: w2 },
  ]);
});

test("unknown host is a typed WidgetEmbedHostNotFoundError, for insert, remove and reorder alike", async () => {
  const repos = makeSharedRepos();
  const expectedMessage = `host entry 'nope' was not found in workspace '${WORKSPACE_ID}' (it must be the id of an existing, non-trashed post, page, or content entry)`;

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: "nope", baseVersion: 1, widgetEntryId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostNotFoundError");
      assert.equal(err.message, expectedMessage);
      return true;
    }
  );

  await assert.rejects(
    () => removeWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: "nope", baseVersion: 1, placementId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostNotFoundError");
      assert.equal(err.message, expectedMessage);
      return true;
    }
  );

  await assert.rejects(
    () => reorderWidgetEmbeds({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: "nope", baseVersion: 1, orderedWidgetEntryIds: [] } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostNotFoundError");
      assert.equal(err.message, expectedMessage);
      return true;
    }
  );
});

test("a TRASHED post host is rejected as not-found, same name/message pattern as an unknown host, and left unchanged", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos, { deletedAt: NOW });

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostNotFoundError");
      assert.equal(
        err.message,
        `host entry '${post.id}' was not found in workspace '${WORKSPACE_ID}' (it must be the id of an existing, non-trashed post, page, or content entry)`
      );
      return true;
    }
  );

  const after = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  assert.equal(after?.version, post.version);
});

test("a post that exists only in a DIFFERENT workspace is rejected as not-found, never cross-workspace visible", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos, { workspaceId: OTHER_WORKSPACE_ID });

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostNotFoundError");
      return true;
    }
  );
});

test("an HTML-format page host is rejected as unsupported (no rich-text body to embed into), row untouched", async () => {
  const repos = makeSharedRepos();
  const page = await seedPost(repos, { kind: "page", bodyFormat: "html", bodyHtml: "<main></main>" });

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: page.id, baseVersion: page.version, widgetEntryId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostUnsupportedError");
      assert.equal((err as { reason?: string }).reason, "html-page");
      assert.equal(
        err.message,
        `host '${page.id}' is an HTML-format page, which has no rich-text body for widgetEmbed nodes; embed widgets in it with a data-embed-config marker of type "widget" via pages_write_region or pages_write_html instead`
      );
      return true;
    }
  );

  const after = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: page.id });
  assert.equal(after?.version, page.version);
});

test("a widget_area entry can never be an embed HOST (D4) — rejected as unsupported, not silently written into", async () => {
  const repos = makeSharedRepos();
  const areaId = await makeWidgetAreaHost(repos);

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: areaId, baseVersion: 1, widgetEntryId: "whatever" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetEmbedHostUnsupportedError");
      assert.equal((err as { reason?: string }).reason, "widget-area");
      return true;
    }
  );
});

test("a stale baseVersion against a post host is a typed WidgetVersionConflictError naming the current version; nothing written", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos, { version: 2 });
  const widgetId = await makeWidgetInstance(repos);

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: 1, widgetEntryId: widgetId } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetVersionConflictError");
      assert.equal((err as { currentVersion?: number }).currentVersion, 2);
      assert.equal(err.message, `post '${post.id}' was modified by another save (expected version 1, current version 2)`);
      return true;
    }
  );

  const after = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  assert.equal(after?.version, 2);
  assert.deepEqual(after?.bodyJson, post.bodyJson);
  const changeSets = await repos.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID });
  assert.equal(changeSets.length, 0);
  const refs = await repos.entryRefsRepo.findByTarget({ workspaceId: WORKSPACE_ID, targetKind: "entry", targetId: widgetId });
  assert.equal(refs.length, 0);
});

test("authorize() denying ONLY content.write on a post host is a typed WidgetForbiddenError; nothing written", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos);
  const widgetId = await makeWidgetInstance(repos);

  const denyingAuthorize: EmbedServiceDeps["authorize"] = async ({ permission }) => {
    if (permission === "content.write") return { allowed: false, reason: "test: denied" };
    return { allowed: true, reason: "test: always allow" };
  };

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos, { authorize: denyingAuthorize }),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: widgetId },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, "WidgetForbiddenError");
      assert.equal(err.message, `principal 'user-1' lacks permission 'content.write' (test: denied)`);
      return true;
    }
  );

  const after = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  assert.equal(after?.version, post.version);
});

test("an unknown widgetEntryId against a valid post host still rejects with the existing WidgetInstanceNotFoundError, post unchanged", async () => {
  const repos = makeSharedRepos();
  const post = await seedPost(repos);

  await assert.rejects(
    () => insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: post.version, widgetEntryId: "does-not-exist" } }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetInstanceNotFoundError);
      assert.equal(err.message, `embed references widget 'does-not-exist', which does not exist in workspace '${WORKSPACE_ID}'`);
      return true;
    }
  );

  const after = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
  assert.equal(after?.version, post.version);
});

test("a failed post embed change-set write compensates content forward and preserves refs", async () => {
  const repos = makeSharedRepos();
  const oldWidget = await makeWidgetInstance(repos);
  const newWidget = await makeWidgetInstance(repos);
  const body: PostRecord["bodyJson"] = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep me" }] }, { type: "widgetEmbed", attrs: { placementId: "prior-placement", widgetEntryId: oldWidget } }] };
  const post = await seedPost(repos, { bodyJson: body });
  const priorRefs = [{ workspaceId: WORKSPACE_ID, sourceEntryId: post.id, sourceKind: "widget-embed" as const, fieldPath: "bodyJson.content[1]", targetKind: "entry" as const, targetId: oldWidget }];
  await repos.entryRefsRepo.replaceForSource({ workspaceId: WORKSPACE_ID, sourceEntryId: post.id, refs: priorRefs });
  const failure = new Error("change-set persist failed");
  let failedWrites = 0;
  class FailingChangeSets extends InMemoryChangeSetRepo {
    override async insert(..._args: Parameters<InMemoryChangeSetRepo["insert"]>): Promise<void> {
      const mutated = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id });
      assert.equal(mutated?.version, 2, "the post mutation precedes persistence failure");
      assert.deepEqual(embedsIn(mutated!.bodyJson).map((embed) => embed.widgetEntryId), [oldWidget, newWidget]);
      failedWrites += 1;
      throw failure;
    }
  }
  const changeSets = new FailingChangeSets();
  await assert.rejects(insertWidgetEmbed({ deps: makeDeps(repos, { changeSets }), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: post.id, baseVersion: 1, widgetEntryId: newWidget } }), (error) => error === failure);
  assert.equal(failedWrites, 1);
  assert.deepEqual(await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: post.id }), { ...post, version: 3 });
  assert.deepEqual((await repos.postRepo.listRevisions({ workspaceId: WORKSPACE_ID, postId: post.id })).map((revision) => ({ seq: revision.seq, op: revision.op })), [{ seq: 2, op: "update" }, { seq: 3, op: "restore" }]);
  assert.deepEqual(await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: post.id }), priorRefs);
  assert.deepEqual(await changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

for (const kind of ["page", "post"] as const) test("separate one reusable block in a " + kind, async () => {
  const { saveBlock, separateBlock } = await import("../../reusable-blocks.js");
  const repos = makeSharedRepos();
  const write = widgetWriteDeps(repos), embed = makeDeps(repos);
  const deps = { ...write, ...embed, entryRepo: repos.entryRepo, host: { ...write.host, ...embed.host } };
  const scope = { workspaceId: WORKSPACE_ID, actor: ACTOR };
  const { instance } = await saveBlock(deps, scope, "Heading", "<h2>Hours</h2>");
  const attrs = { placementId: "original", widgetEntryId: instance.id, cssClass: "wide" };
  const host = await seedPost(repos, { kind, bodyJson: { type: "doc", content: [
    { type: "widgetEmbed", attrs }, { type: "widgetEmbed", attrs: { ...attrs, placementId: "second" } },
  ] } });
  const result = await separateBlock(deps, { ...scope, widgetInstanceId: instance.id,
    hostEntryId: host.id, baseVersion: host.version, placementId: "second" });
  assert.notEqual(result.instance.id, instance.id);
  assert.deepEqual(result.instance.config, instance.config);
  const current = await repos.postRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.deepEqual(embedsIn(current?.bodyJson), [attrs, { ...attrs, placementId: "second", widgetEntryId: result.instance.id }]);
  for (const targetId of [instance.id, result.instance.id]) {
    const refs = await repos.entryRefsRepo.findByTarget({ workspaceId: WORKSPACE_ID, targetKind: "entry", targetId });
    assert.deepEqual(refs.map(ref => ref.sourceEntryId), [host.id]);
  }
});

test("editing the saved selection updates every live placement through the shared renderer", async () => {
  const { saveBlock } = await import("../../reusable-blocks.js");
  const { updateWidgetInstance, resolvePageWidgets, InMemoryWidgetRegionBindingRepo } = await import("@jini-ai/cms/widgets");
  const { registerCoreResolver, createGalleryWidgetResolver } = await import("@jini-ai/cms/widgets/resolvers");
  const { renderDocNode } = await import("#src/server/inbound/public-http/http/site/render/content-html");
  registerCoreResolver({ typeKey: "gallery", resolver: createGalleryWidgetResolver({ resolveMedia: async () => new Map() }) });
  const repos = makeSharedRepos(), deps = widgetWriteDeps(repos);
  const scope = { workspaceId: WORKSPACE_ID, actor: ACTOR };
  const { instance } = await saveBlock(deps, scope, "Heading", "<h2>Hours</h2>");
  const doc = { type: "doc", content: ["a", "b"].map(placementId => ({
    type: "widgetEmbed", attrs: { placementId, widgetEntryId: instance.id },
  })) };
  const render = async () => {
    const widgets = await resolvePageWidgets({ deps: { entryRepo: repos.entryRepo, bindingRepo: new InMemoryWidgetRegionBindingRepo() },
      input: { workspaceId: WORKSPACE_ID, resolvedRegions: [], pageBodyJson: doc } });
    return renderDocNode({ node: doc }, { inlineResolved: widgets.inlineResolved });
  };
  assert.equal((await render()).split("<h2>Hours</h2>").length, 3);
  await updateWidgetInstance({ deps, input: { ...scope, widgetInstanceId: instance.id, baseVersion: instance.version,
    config: { mode: "html", html: "<button>Open</button>" } } });
  assert.equal((await render()).split("<button>Open</button>").length, 3);
});
