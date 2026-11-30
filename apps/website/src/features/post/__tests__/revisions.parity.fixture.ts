import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import type { PostRecord, PostRevisionInput, PostRevisionRecord } from "@jini-ai/cms/posts/post";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { migrateContentDatabase } from "#src/platform/db/migrations/index";
import { postRepoFor } from "../repo.js";

export interface RevisionFixture { kernel: ContentKernel; repo: ReturnType<typeof postRepoFor> }

/** Use Tovu's binding and migrations, including its search projection and ledger attribution column. */
export async function fixtureOn({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<RevisionFixture> {
  await migrateContentDatabase({ kernel: kernel as KyselyKernel<unknown> });
  return { kernel, repo: postRepoFor({ kernel, mediaAccessEvidence: createMediaAccessEvidence() }, {}) };
}

/** One migrated instance per engine; explicit child-first deletes also reset the SQLite FTS triggers. */
export async function resetRevisions({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<void> {
  for (const table of ["post_search_document", "post_revisions", "posts"]) {
    await kernel.execute(sql`DELETE FROM ${sql.table(table)}`);
  }
}

/** Reverse timestamps and multi-digit sequences distinguish sequence order from lexical/time order. */
export function revision(overrides: Partial<PostRevisionInput>, _optional = {}): PostRevisionInput {
  const { seq = 1, workspaceId = "ws-a", postId = "post-a", op = "create" } = overrides;
  const recordedAt = new Date(Date.UTC(2026, 10, 30 - seq)).toISOString();
  const stateJson: PostRecord = {
    id: postId, workspaceId, title: `Résumé 日本語 🧭 ${seq}`, slug: postId,
    bodyFormat: "html", bodyHtml: `<main><p>日本語 &amp; café ${seq}</p></main>`,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `café ${seq}` }] }] },
    kind: "page", status: "draft", updatedAt: recordedAt, version: seq,
    deletedAt: op === "delete" ? recordedAt : null,
    author: "Original author", showAuthor: true, createdByPrincipalId: "original-author", createdByKind: "person",
    seoExtJson: '{"title":"日本語","index":false}', memberAccessJson: '{"visibility":"members"}',
    overridesThemePage: false, ext: { parity: { enabled: false, zero: 0, empty: "", values: [null, "日本語"] } },
    publishAt: null, featuredMediaId: null,
  };
  return { postId, workspaceId, seq, op, stateJson, actorId: "human-1", recordedAt, ...overrides };
}

/** Independent hash oracle: no production row encoder/decoder is used to build expectations. */
export function expectedRevision(
  { input, id }: { input: PostRevisionInput; id: string }, _optional = {},
): PostRevisionRecord {
  assert.ok(id.length > 0, "each persisted revision must have a generated id");
  return {
    ...input, id, stateJson: structuredClone(input.stateJson),
    contentHash: createHash("sha256").update(JSON.stringify(input.stateJson), "utf8").digest("hex"),
    delegatedByWorkspaceId: input.delegatedByWorkspaceId ?? null,
    delegatedById: input.delegatedById ?? null, restoredFrom: input.restoredFrom ?? null,
  };
}

/** Real parent rows and interleaved history prevent an unscoped query from passing on empty data. */
export async function populateStreams({ repo }: RevisionFixture, _optional = {}) {
  await repo.save(revision({}).stateJson);
  await repo.save(revision({ postId: "post-b" }).stateJson);
  const foreign = await repo.appendRevision(revision({ workspaceId: "ws-b" }));
  const sibling = await repo.appendRevision(revision({ postId: "post-b" }));
  const target = await repo.appendRevision(revision({}));
  return { target, foreign, sibling };
}

/** Include the real search projection in atomicity checks, not just the revision count. */
export async function snapshot({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  return {
    posts: await kernel.query<Record<string, unknown>>(sql`SELECT * FROM posts ORDER BY id`),
    revisions: await kernel.query<Record<string, unknown>>(sql`SELECT * FROM post_revisions ORDER BY id`),
    projection: await kernel.query<Record<string, unknown>>(sql`SELECT * FROM post_search_document ORDER BY post_id`),
  };
}
