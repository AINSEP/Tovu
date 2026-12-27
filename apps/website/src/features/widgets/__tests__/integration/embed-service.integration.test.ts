import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { contentTypeRepoFor } from "#src/features/content-types/content-type-repo";
import { entryRepoFor } from "#src/features/entries/entry-repo";
import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import assert from "node:assert/strict";
import test from "node:test";

import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqliteEntryRefsRepo } from "#src/platform/db/sqlite/entry-refs-repo.sqlite";

import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from "@jini-ai/cms/content-types";
import { registerContentType } from "#src/features/content-types/write-service";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { createEntry, toEntryOutbox } from "@jini-ai/cms/entries";
import { randomUUID } from "node:crypto";
import { memoryWidgetTrash } from "../support/memory-widget-trash.js";
import { InMemoryPostRepo, createPublicPostReader } from "#src/features/post/index";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { restorePostForward } from "@jini-ai/cms/posts/post-trash";
import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { insertWidgetEmbed, removeWidgetEmbed, reorderWidgetEmbeds, WidgetEmbedReorderCountMismatchError, type EmbedServiceDeps } from "@jini-ai/cms/widgets";
import { WidgetEmbedGuardrailError, WidgetEmbedPlacementNotFoundError, WidgetInstanceNotFoundError, WidgetVersionConflictError } from "@jini-ai/cms/widgets";
import { createWidgetInstance, trashWidgetInstance, type WidgetTrashDeps } from "@jini-ai/cms/widgets";
import { buildWidgetInstanceFieldsJson, buildWidgetAreaFieldsJson, ensureWidgetContentTypesRegistered, emptyWidgetAreaDoc } from "@jini-ai/cms/widgets";
import { WIDGET_AREA_CONTENT_TYPE } from "@jini-ai/cms/widgets";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

/**
 * @file C-007 `Jini/packages/cms/src/widgets/embed-service.ts` — SPEC-043 REQ-44/45, ADR-047 Debate Fold-In Amendment 6.
 *
 * Real in-memory adapters throughout (`InMemoryEntryRepo`, `InMemoryContentTypeRepo`,
 * `InMemoryEntryRefsRepo`) — no mocking of the chokepoint, per Constitution Article V. Proves the
 * server-side embed-mutation path composes the SAME `updateEntry` chokepoint (with its new,
 * additive `bodyJson` parameter) and the SAME `validateWidgetEmbedMutation` guardrail
 * (`Jini/packages/cms/src/widgets/embed-validation.ts`, already certified) the live-editor path is documented to call — this
 * suite is the concrete evidence that path exists and behaves per REQ-44/45/INV-04.
 */

const WORKSPACE_ID = "ws-1";
const ACTOR = { principalId: "user-1", kind: "user" as const };
const HOST_CONTENT_TYPE = "article";

function nestedEmbedDoc({ leaf, depth }: { leaf: unknown; depth: number }, _optional = {}): unknown {
  let node = leaf;
  for (let i = 0; i < depth; i++) node = { type: "blockquote", attrs: { level: i }, content: [node] };
  return { type: "doc", content: [node] };
}

function nestedLeaf({ body, depth }: { body: unknown; depth: number }, _optional = {}): unknown {
  let node = (body as { content: unknown[] }).content[0];
  for (let i = 0; i < depth; i++) {
    const block = node as { type: string; attrs: { level: number }; content: unknown[] };
    assert.equal(block.type, "blockquote");
    assert.deepEqual(block.attrs, { level: depth - i - 1 });
    assert.equal(block.content.length, 1);
    node = block.content[0];
  }
  return node;
}

test("containsEmbedWithPlacementId scans a 10000-deep host completely before refusing a missing placement", async () => {
  const repos = makeSharedRepos();
  const leaf = { type: "widgetEmbed", attrs: { placementId: "present", widgetEntryId: "widget-leaf" } };
  const body = nestedEmbedDoc({ leaf, depth: 10000 });
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, body);
  await assert.rejects(removeWidgetEmbed({ deps: makeDeps(repos), input: {
    workspaceId: WORKSPACE_ID, actor: { ...ACTOR, kind: "user" }, hostEntryId: host.id,
    baseVersion: host.version, placementId: "missing",
  } }), (error: unknown) => error instanceof WidgetEmbedPlacementNotFoundError);
  const stored = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.equal(stored?.version, host.version);
  assert.equal(stored?.bodyJson, body, "missing placement never writes or copies the body");
});

test("removeEmbedByPlacementId removes a deep placement while preserving shape, siblings and the original document", async () => {
  const repos = makeSharedRepos();
  const depth = 10000;
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "keep me" }] };
  const leaf = { type: "doc", content: [
    { type: "widgetEmbed", attrs: { placementId: "remove", widgetEntryId: "removed-widget" } },
    paragraph,
    { type: "widgetEmbed", attrs: { placementId: "keep", widgetEntryId: "kept-widget" } },
  ] };
  const body = nestedEmbedDoc({ leaf, depth });
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, body);
  const { entry } = await removeWidgetEmbed({ deps: makeDeps(repos), input: {
    workspaceId: WORKSPACE_ID, actor: { ...ACTOR, kind: "user" }, hostEntryId: host.id,
    baseVersion: host.version, placementId: "remove",
  } });
  assert.equal(entry.version, host.version + 1);
  assert.deepEqual(nestedLeaf({ body: entry.bodyJson, depth }), { type: "doc", content: [paragraph, leaf.content[2]] });
  assert.equal(nestedLeaf({ body, depth }), leaf);
  assert.equal(leaf.content.length, 3, "inverse/revision input must remain unchanged");
  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.deepEqual(refs.map((ref) => ref.targetId), ["kept-widget"]);
});

test("reorderEmbedSlots walks a 10000-deep host in document order and keeps every surrounding node", async () => {
  const repos = makeSharedRepos();
  const depth = 10000;
  const first = await makeWidgetInstance(repos);
  const second = await makeWidgetInstance(repos);
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "keep me" }] };
  const leaf = { type: "doc", content: [
    { type: "widgetEmbed", attrs: { placementId: "old-first", widgetEntryId: first } },
    paragraph,
    { type: "widgetEmbed", attrs: { placementId: "old-second", widgetEntryId: second } },
  ] };
  const body = nestedEmbedDoc({ leaf, depth });
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, body);
  let placement = 0;
  const { entry } = await reorderWidgetEmbeds({ deps: makeDeps(repos, { ids: { newId: () => `new-placement-${++placement}` } }), input: {
    workspaceId: WORKSPACE_ID, actor: { ...ACTOR, kind: "user" }, hostEntryId: host.id,
    baseVersion: host.version, orderedWidgetEntryIds: [second, first],
  } });
  assert.equal(entry.version, host.version + 1);
  assert.deepEqual(nestedLeaf({ body: entry.bodyJson, depth }), { type: "doc", content: [
    { type: "widgetEmbed", attrs: { placementId: "new-placement-1", widgetEntryId: second } },
    paragraph,
    { type: "widgetEmbed", attrs: { placementId: "new-placement-2", widgetEntryId: first } },
  ] });
  assert.equal(nestedLeaf({ body, depth }), leaf);
  assert.deepEqual(leaf.content[0], { type: "widgetEmbed", attrs: { placementId: "old-first", widgetEntryId: first } });
  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.deepEqual(refs.map((ref) => ref.targetId), [second, first]);
});

function makeSharedRepos() {
  const trash = memoryWidgetTrash();
  return {
    trash,
    entryRepo: trash.entryRepo,
    contentTypeRepo: new InMemoryContentTypeRepo(),
    entryRefsRepo: new InMemoryEntryRefsRepo(),
    postRepo: new InMemoryPostRepo({}),
    changeSets: new InMemoryChangeSetRepo(),
  };
}

let idCounter = 0;
function makeDeps(repos: ReturnType<typeof makeSharedRepos>, overrides: Partial<EmbedServiceDeps> = {}): EmbedServiceDeps {
  return { host: buildWidgetHostPorts({ postRepo: repos.postRepo, postWrites: { updatePost: (required, optional) => updatePost({ ...required, deps: { ...required.deps, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual, } }, optional), restorePostForward } }, {}),
    ...repos,
    postRepo: createPublicPostReader({ repo: repos.postRepo }),
    // Required by `rollback`'s `restorePostForward`; nothing here trashes a post, so it never fires.
    forgetRemovedPost: async () => {},
    clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") },
    ids: { newId: () => `id-${++idCounter}` },
    authorize: async () => ({ allowed: true, reason: "test: always allow" }),
    outbox: new InMemoryOutbox(),
    ...overrides,
  };
}

function widgetWriteDeps(repos: ReturnType<typeof makeSharedRepos>): WidgetTrashDeps {
  return { host: buildWidgetHostPorts({ postRepo: repos.postRepo, postWrites: { updatePost: (required, optional) => updatePost({ ...required, deps: { ...required.deps, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual, } }, optional), restorePostForward } }, {}),
    ...repos,
    remove: repos.trash.remove,
    clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") },
    ids: { newId: () => `id-${++idCounter}` },
    authorize: async () => ({ allowed: true, reason: "test: always allow" }),
    outbox: new InMemoryOutbox(),
  };
}

async function makeHostEntry(
  repos: ReturnType<typeof makeSharedRepos>,
  type = HOST_CONTENT_TYPE,
  bodyJson: unknown = { type: "doc", content: [{ type: "paragraph", content: [] }] }
): Promise<{ id: string; version: number }> {
  const deps = { repo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `ct-${++idCounter}` }, authorize: PRE_AUTHORIZED, indexProvisioner: new NoopContentTypeIndexProvisioner(), outbox: toEntryOutbox({ outbox: new InMemoryOutbox(), clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) };
  const existing = await repos.contentTypeRepo.findByKey({ workspaceId: WORKSPACE_ID, key: type });
  if (!existing) {
    await registerContentType({ deps, input: { actorId: ACTOR.principalId, workspaceId: WORKSPACE_ID, key: type, label: "Page", fields: [] } });
  }

  const created = await createEntry({
    deps: { entryRepo: repos.entryRepo, contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `entry-${++idCounter}` }, authorize: PRE_AUTHORIZED, outbox: toEntryOutbox({ outbox: new InMemoryOutbox(), clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) },
    input: {
      actorId: ACTOR.principalId,
      actor: { id: ACTOR.principalId, kind: "user" },
      workspaceId: WORKSPACE_ID,
      type,
      slug: `host-${idCounter}`,
      title: "Host Entry",
      fieldsJson: { ext: { site: {} } },
      bodyJson: bodyJson as never,
    },
  });
  if (!created.ok) throw created.error;
  return { id: created.value.entry.id, version: created.value.entry.version };
}

async function makeWidgetInstance(repos: ReturnType<typeof makeSharedRepos>): Promise<string> {
  const { instance } = await createWidgetInstance({
    deps: widgetWriteDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, widgetType: "text", title: "Footer note", config: { body: "hi" } },
  });
  return instance.id;
}

test("REQ-44: insertWidgetEmbed adds one new widgetEmbed node to the host's body, one atomic version-guarded write, entry_refs extracted same-transaction", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const widgetId = await makeWidgetInstance(repos);

  const { entry, placementId } = await insertWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: widgetId },
  });

  assert.equal(entry.version, host.version + 1);
  const content = (entry.bodyJson as { content: unknown[] }).content;
  const embed = content.find((n) => (n as { type?: string }).type === "widgetEmbed") as { attrs: { placementId: string; widgetEntryId: string } };
  assert.ok(embed, "expected a widgetEmbed node in the resulting body");
  assert.equal(embed.attrs.placementId, placementId);
  assert.equal(embed.attrs.widgetEntryId, widgetId);

  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.ok(refs.some((r) => r.targetId === widgetId), "the new embed must be extracted into entry_refs in the same write");
});

test("Fable adversarial-review fix (2026-07-21, Finding E/REQ-16): inserting a widgetEmbed pointing at a nonexistent widget id is rejected before any write, matching region placement's identical check", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: "does-not-exist" },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );

  const after = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.equal(after?.version, host.version, "nothing must have been written — the host entry's version is unchanged");
});

test("Fable adversarial-review fix (2026-07-21, Finding E/REQ-16): inserting a widgetEmbed pointing at a TRASHED widget is rejected, not silently inserted as a dead embed", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const widgetId = await makeWidgetInstance(repos);
  await trashWidgetInstance({ deps: widgetWriteDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, widgetInstanceId: widgetId } });

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: widgetId },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );
});

test("Fable adversarial-review fix (2026-07-21, Finding E/REQ-17): a widget_area entry can never itself be an embed target", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);

  await ensureWidgetContentTypesRegistered({
    deps: { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}), contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `ct-${++idCounter}` }, outbox: new InMemoryOutbox() },
    workspaceId: WORKSPACE_ID,
  });
  const areaCreated = await createEntry({
    deps: { entryRepo: repos.entryRepo, contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `area-${++idCounter}` }, authorize: PRE_AUTHORIZED, outbox: toEntryOutbox({ outbox: new InMemoryOutbox(), clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) },
    input: {
      actorId: ACTOR.principalId,
      actor: { id: ACTOR.principalId, kind: "user" },
      workspaceId: WORKSPACE_ID,
      type: WIDGET_AREA_CONTENT_TYPE,
      slug: `widget-area-footer-${idCounter}`,
      title: "Footer area",
      fieldsJson: buildWidgetAreaFieldsJson({ payload: { regionKey: "footer", doc: emptyWidgetAreaDoc({}) } }),
    },
  });
  if (!areaCreated.ok) throw areaCreated.error;

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: areaCreated.value.entry.id },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );
});

test("REQ-19/INV-04: inserting a widgetEmbed whose HOST is itself a widget instance is rejected — no widget-in-widget recursion, same guardrail the live editor path must also call", async () => {
  const repos = makeSharedRepos();
  const widgetHostId = await makeWidgetInstance(repos);
  const targetWidgetId = await makeWidgetInstance(repos);
  const widgetHostEntry = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: widgetHostId });

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: widgetHostId, baseVersion: widgetHostEntry!.version, widgetEntryId: targetWidgetId },
      }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetEmbedGuardrailError);
      assert.equal(err.reason, "recursion");
      return true;
    }
  );
});

test("REQ-20: exceeding the configured per-document embed count is rejected before any write, identically to the editor path's own clamp", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const widgetId = await makeWidgetInstance(repos);

  const first = await insertWidgetEmbed({
    deps: makeDeps(repos, { maxEmbedsPerDocument: 1 }),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: widgetId },
  });

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos, { maxEmbedsPerDocument: 1 }),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: first.entry.version, widgetEntryId: widgetId },
      }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetEmbedGuardrailError);
      assert.equal(err.reason, "count-exceeded");
      return true;
    }
  );
});

test("REQ-06-equivalent OCC: a stale baseVersion is rejected with a typed conflict naming the current version, nothing applied", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const widgetId = await makeWidgetInstance(repos);

  await assert.rejects(
    () =>
      insertWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version + 5, widgetEntryId: widgetId },
      }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetVersionConflictError);
      return true;
    }
  );
  const stillThere = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.equal(stillThere?.version, host.version);
});

test("REQ-44/45: removeWidgetEmbed removes only the matching placement, retracts its entry_refs row, leaves surrounding content untouched", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const w2 = await makeWidgetInstance(repos);

  const after1 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });
  const after2 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: after1.entry.version, widgetEntryId: w2 } });

  const { entry } = await removeWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: after2.entry.version, placementId: after1.placementId },
  });

  const content = (entry.bodyJson as { content: unknown[] }).content;
  const embeds = content.filter((n) => (n as { type?: string }).type === "widgetEmbed") as { attrs: { widgetEntryId: string } }[];
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].attrs.widgetEntryId, w2);
  // The original paragraph node from `makeHostEntry`'s seed body survives untouched.
  assert.ok(content.some((n) => (n as { type?: string }).type === "paragraph"));

  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.ok(!refs.some((r) => r.targetId === w1), "the removed placement's ref must be retracted");
  assert.ok(refs.some((r) => r.targetId === w2), "the remaining placement's ref must still be present");
});

test("C4d fix: removeWidgetEmbed with an unknown placementId rejects instead of reporting success while writing nothing", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const after1 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });

  await assert.rejects(
    () =>
      removeWidgetEmbed({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: after1.entry.version, placementId: "does-not-exist" },
      }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetEmbedPlacementNotFoundError, `expected WidgetEmbedPlacementNotFoundError, got ${String(err)}`);
      assert.match((err as Error).message, /no widget embed with placementId/);
      return true;
    }
  );

  const after = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.equal(after?.version, after1.entry.version, "the host version must be unchanged — nothing was written");
});

test("C4d review: removeWidgetEmbed still removes an embed node whose widgetEntryId is null (the editor's attr default) — the not-found check uses the same match as the removal", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, {
    type: "doc",
    content: [{ type: "paragraph", content: [] }, { type: "widgetEmbed", attrs: { placementId: "p-orphan", widgetEntryId: null } }],
  });

  const { entry } = await removeWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, placementId: "p-orphan" },
  });

  assert.deepEqual((entry.bodyJson as { content: unknown[] }).content, [{ type: "paragraph", content: [] }]);
});

test("REQ-44/45: reorderWidgetEmbeds swaps which widget occupies which existing slot, in document order, without changing slot count/position", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const w2 = await makeWidgetInstance(repos);

  const after1 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });
  const after2 = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: after1.entry.version, widgetEntryId: w2 } });

  const { entry } = await reorderWidgetEmbeds({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: after2.entry.version, orderedWidgetEntryIds: [w2, w1] },
  });

  const content = (entry.bodyJson as { content: unknown[] }).content;
  const embeds = content.filter((n) => (n as { type?: string }).type === "widgetEmbed") as { attrs: { widgetEntryId: string } }[];
  assert.equal(embeds.length, 2);
  assert.deepEqual(embeds.map((e) => e.attrs.widgetEntryId), [w2, w1]);
});

test("reorderWidgetEmbeds rejects a count mismatch before writing anything", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });

  await assert.rejects(
    () =>
      reorderWidgetEmbeds({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version + 1, orderedWidgetEntryIds: [w1, w1] },
      }),
    (err: unknown) => {
      assert.ok(err instanceof WidgetEmbedReorderCountMismatchError);
      return true;
    }
  );
});

test("Round-2 external-audit fix (2026-07-21, codex blocker WIDGETS-R2-001): reorderWidgetEmbeds rejects a nonexistent replacement target before changing bodyJson or entry_refs", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const inserted = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });

  await assert.rejects(
    () =>
      reorderWidgetEmbeds({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: inserted.entry.version, orderedWidgetEntryIds: ["does-not-exist"] },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );

  const reread = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.equal(reread?.version, inserted.entry.version, "nothing must have been written");
  assert.deepEqual(reread?.bodyJson, inserted.entry.bodyJson);
  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.deepEqual(refs.map((r) => r.targetId), [w1], "entry_refs must still point only at the original target, never a dangling row for the rejected 'does-not-exist' id");
});

test("Round-2 external-audit fix (2026-07-21, codex blocker WIDGETS-R2-001): reorderWidgetEmbeds rejects a TRASHED replacement target", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const w2 = await makeWidgetInstance(repos);
  const inserted = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });
  await trashWidgetInstance({ deps: widgetWriteDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, widgetInstanceId: w2 } });

  await assert.rejects(
    () =>
      reorderWidgetEmbeds({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: inserted.entry.version, orderedWidgetEntryIds: [w2] },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );
});

test("Round-2 external-audit fix (2026-07-21, codex blocker WIDGETS-R2-001): reorderWidgetEmbeds rejects a widget_area as a replacement target", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const w1 = await makeWidgetInstance(repos);
  const inserted = await insertWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: w1 } });

  await ensureWidgetContentTypesRegistered({
    deps: { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}), contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `ct-${++idCounter}` }, outbox: new InMemoryOutbox() },
    workspaceId: WORKSPACE_ID,
  });
  const areaCreated = await createEntry({
    deps: { entryRepo: repos.entryRepo, contentTypeRepo: repos.contentTypeRepo, clock: { nowMs: () => Date.parse("2026-07-21T00:00:00.000Z") }, ids: { newId: () => `area-${++idCounter}` }, authorize: PRE_AUTHORIZED, outbox: toEntryOutbox({ outbox: new InMemoryOutbox(), clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) },
    input: {
      actorId: ACTOR.principalId,
      actor: { id: ACTOR.principalId, kind: "user" },
      workspaceId: WORKSPACE_ID,
      type: WIDGET_AREA_CONTENT_TYPE,
      slug: `widget-area-reorder-${idCounter}`,
      title: "Footer area",
      fieldsJson: buildWidgetAreaFieldsJson({ payload: { regionKey: "footer", doc: emptyWidgetAreaDoc({}) } }),
    },
  });
  if (!areaCreated.ok) throw areaCreated.error;

  await assert.rejects(
    () =>
      reorderWidgetEmbeds({
        deps: makeDeps(repos),
        input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: inserted.entry.version, orderedWidgetEntryIds: [areaCreated.value.entry.id] },
      }),
    (err: unknown) => err instanceof WidgetInstanceNotFoundError
  );
});

test("REQ-44/AC-30 spirit: insert works with no live editor session involved — this test never touches TipTap/the browser, only the server-side chokepoint", async () => {
  const repos = makeSharedRepos();
  const host = await makeHostEntry(repos);
  const widgetId = await makeWidgetInstance(repos);

  const { entry } = await insertWidgetEmbed({
    deps: makeDeps(repos),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: widgetId },
  });

  const reread = await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.deepEqual(reread?.bodyJson, entry.bodyJson, "a subsequent read of the page shows the new embed");
});

test("insertWidgetEmbed into a host whose body is 5000 levels deep saves instead of overflowing the call stack in the guardrail's embed walk", async () => {
  const repos = makeSharedRepos();
  const deepWidgetId = await makeWidgetInstance(repos);
  let deep: unknown = { type: "widgetEmbed", attrs: { placementId: "plc-deep", widgetEntryId: deepWidgetId } };
  for (let i = 0; i < 5000; i++) deep = { type: "blockquote", content: [deep] };
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, { type: "doc", content: [deep] });
  const widgetId = await makeWidgetInstance(repos);

  const { entry, placementId } = await insertWidgetEmbed({
    deps: makeDeps(repos, { maxEmbedsPerDocument: 2 }),
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, widgetEntryId: widgetId },
  });

  assert.equal(entry.version, host.version + 1);
  const content = (entry.bodyJson as { content: unknown[] }).content;
  assert.deepEqual(content[1], { type: "widgetEmbed", attrs: { placementId, widgetEntryId: widgetId } });
  const refs = await repos.entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.deepEqual(refs.map((r) => r.targetId), [deepWidgetId, widgetId], "both the deep embed and the new one are extracted, in document order");
});

// F1542: host and reference writes share the real SQLite transaction, even after refs were changed.
test("insertWidgetEmbed rolls back document, version, refs and revision when ref persistence fails", async (t) => {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  const entryRepo = entryRepoFor({ store: db, mediaAccessEvidence: createMediaAccessEvidence() });
  const contentTypeRepo = contentTypeRepoFor({ store: db });
  const entryRefsRepo = new SqliteEntryRefsRepo({ store: db });
  const memory = makeSharedRepos();
  const deps = makeDeps(memory, { entryRepo, contentTypeRepo, entryRefsRepo });
  await registerContentType({ deps: { repo: contentTypeRepo, clock: deps.clock, ids: deps.ids, authorize: PRE_AUTHORIZED, indexProvisioner: new NoopContentTypeIndexProvisioner(), outbox: toEntryOutbox({ outbox: deps.outbox, clock: { nowMs: () => Date.now() }, idGen: { newId: () => randomUUID() }, workspaceId: WORKSPACE_ID }) },
    input: { actorId: ACTOR.principalId, workspaceId: WORKSPACE_ID, key: HOST_CONTENT_TYPE, label: "Article", fields: [] } });
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this" }] }, { type: "widgetEmbed", attrs: { placementId: "original-placement", widgetEntryId: "widget-atomic" } }] };
  db.$client.prepare(`INSERT INTO entries (id, workspace_id, type, slug, status, title, fields_json, body_json, created_at, updated_at, version)
    VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, 1)`).run("host-atomic", WORKSPACE_ID, HOST_CONTENT_TYPE, "host-atomic", "Host", '{"ext":{"site":{}}}', JSON.stringify(body), "2026-07-21T00:00:00.000Z", "2026-07-21T00:00:00.000Z");
  db.$client.prepare(`INSERT INTO entries (id, workspace_id, type, slug, status, title, fields_json, created_at, updated_at, version)
    VALUES (?, ?, 'widget', ?, 'draft', ?, ?, ?, ?, 1)`).run("widget-atomic", WORKSPACE_ID, "widget-atomic", "Widget", JSON.stringify(buildWidgetInstanceFieldsJson({ payload: { widgetType: "text", config: { body: "hello" }, status: "active" } })), "2026-07-21T00:00:00.000Z", "2026-07-21T00:00:00.000Z");
  await entryRefsRepo.replaceForSource({ workspaceId: WORKSPACE_ID, sourceEntryId: "host-atomic", refs: [
    { workspaceId: WORKSPACE_ID, sourceEntryId: "host-atomic", sourceKind: "widget-embed", fieldPath: "bodyJson.content[1]", targetKind: "entry", targetId: "widget-atomic" },
  ] });
  const before = await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: "host-atomic" });
  const refsBefore = await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: "host-atomic" });
  const revisionsBefore = db.$client.prepare("SELECT * FROM entry_revisions").all();
  const failure = new Error("ref persistence failed");
  let refWrites = 0;
  class FailingRefs extends SqliteEntryRefsRepo {
    override async replaceForSource(required: Parameters<SqliteEntryRefsRepo["replaceForSource"]>[0]): Promise<void> {
      await super.replaceForSource(required);
      assert.equal((await super.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: "host-atomic" })).length, 2, "both the original and inserted refs were written before failure");
      assert.equal((await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: "host-atomic" }))?.version, 2);
      refWrites += 1;
      throw failure;
    }
  }
  await assert.rejects(insertWidgetEmbed({ deps: { ...deps, entryRefsRepo: new FailingRefs({ store: db }) },
    input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: "host-atomic", baseVersion: 1, widgetEntryId: "widget-atomic" } }), (error) => error === failure);
  assert.equal(refWrites, 1, "failure follows a real ref write");
  assert.deepEqual(await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: "host-atomic" }), before);
  assert.deepEqual(await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: "host-atomic" }), refsBefore);
  assert.deepEqual(db.$client.prepare("SELECT * FROM entry_revisions").all(), revisionsBefore);
});

test("remove and reorder preserve text, marks and nested interleaved embed slots in the persisted body", async () => {
  const repos = makeSharedRepos();
  const w1 = await makeWidgetInstance(repos);
  const w2 = await makeWidgetInstance(repos);
  const heading = { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Keep heading" }] };
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Keep bold", marks: [{ type: "bold" }] }] };
  const tail = { type: "paragraph", content: [{ type: "text", text: "Keep tail", marks: [{ type: "italic" }] }] };
  const embed = (placementId: string, widgetEntryId: string) => ({ type: "widgetEmbed", attrs: { placementId, widgetEntryId } });
  const body = { type: "doc", content: [heading, { type: "blockquote", content: [embed("remove-me", w1), paragraph, embed("nested-slot", w2)] }, tail, embed("last-slot", w1)] };
  const host = await makeHostEntry(repos, HOST_CONTENT_TYPE, body);
  const removed = await removeWidgetEmbed({ deps: makeDeps(repos), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: host.version, placementId: "remove-me" } });
  const afterRemove = { type: "doc", content: [heading, { type: "blockquote", content: [paragraph, embed("nested-slot", w2)] }, tail, embed("last-slot", w1)] };
  assert.deepEqual(removed.entry.bodyJson, afterRemove);
  assert.deepEqual((await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id }))?.bodyJson, afterRemove);
  let seq = 0;
  const reordered = await reorderWidgetEmbeds({ deps: makeDeps(repos, { ids: { newId: () => `slot-${++seq}` } }), input: { workspaceId: WORKSPACE_ID, actor: ACTOR, hostEntryId: host.id, baseVersion: removed.entry.version, orderedWidgetEntryIds: [w1, w2] } });
  const afterReorder = { type: "doc", content: [heading, { type: "blockquote", content: [paragraph, embed("slot-1", w1)] }, tail, embed("slot-2", w2)] };
  assert.deepEqual(reordered.entry.bodyJson, afterReorder);
  assert.deepEqual((await repos.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id }))?.bodyJson, afterReorder);
});
