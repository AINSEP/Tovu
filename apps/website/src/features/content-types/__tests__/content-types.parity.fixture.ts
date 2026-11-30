import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type {
  ActorPrincipalKind, ContentTypeRecord, ContentTypeRevisionInput, ContentTypeWriteServiceDeps,
} from "@jini-ai/cms/content-types";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { migrateContentDatabase } from "#src/platform/db/migrations/index";
import { contentTypeRepoFor } from "../content-type-repo.js";

export interface DefinitionFixture { kernel: ContentKernel; repo: ReturnType<typeof contentTypeRepoFor> }

/** The schema and owner lookup must be the ones the application actually ships. */
export async function fixtureOn({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<DefinitionFixture> {
  await migrateContentDatabase({ kernel: kernel as KyselyKernel<unknown> });
  return { kernel, repo: contentTypeRepoFor({ store: kernel }) };
}

/** Literal record oracle, independent of the production row codec. Array order and false flags matter. */
export function definition(required: Partial<ContentTypeRecord>, _optional = {}): ContentTypeRecord {
  const { workspaceId = "ws-a", key = "recipe" } = required;
  return {
    workspaceId, key, label: `Recettes 日本語 🧭 ${workspaceId}`, status: "active", version: 1, tombstonedAt: null,
    fields: [
      { name: "title", kind: "text", required: true, queryable: false },
      { name: "count", kind: "integer", required: false, queryable: true },
      { name: "ratio", kind: "real", required: false, queryable: false },
      { name: "enabled", kind: "boolean", required: true, queryable: true },
      { name: "due", kind: "datetime", required: false, queryable: false },
      { name: "related", kind: "relation", required: true, queryable: false },
      { name: "payload", kind: "json", required: false, queryable: false },
    ],
    ...required,
  };
}

/** Reverse timestamps and twelve versions expose lexical or timestamp sorting in place of seq. */
export function revision(required: Partial<ContentTypeRevisionInput>, _optional = {}): ContentTypeRevisionInput {
  const { workspaceId = "ws-a", contentTypeKey = "recipe" } = required;
  const stateJson = required.stateJson ?? definition({ workspaceId, key: contentTypeKey });
  const version = stateJson.version;
  const kinds: Array<ActorPrincipalKind | null> = [null, "user", "agent", "api_key", "system"];
  return {
    workspaceId, contentTypeKey, stateJson,
    op: version === 1 ? "register" : "field-change", actorId: `writer-日本語-${version}`,
    principalKind: kinds[(version - 1) % kinds.length] ?? null,
    delegatedByWorkspaceId: version % 2 === 0 ? "delegate-workspace" : null,
    delegatedById: version % 2 === 0 ? "delegate-🧭" : null,
    recordedAt: new Date(Date.UTC(2026, 10, 30 - version)).toISOString(),
    ...required,
  };
}

export async function resetDefinitions({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<void> {
  await kernel.execute(sql`DELETE FROM content_type_revisions`);
  await kernel.execute(sql`DELETE FROM content_types`);
}

/** Shared keys with different full records make omitted workspace predicates observable. */
export async function populateDefinitions({ repo }: DefinitionFixture, _optional = {}): Promise<void> {
  for (const workspaceId of ["ws-b", "ws-a"]) {
    await repo.save(definition({ workspaceId }));
    await repo.save(definition({ workspaceId, key: "widget", owner: "widget" }));
    await repo.save(definition({ workspaceId, key: "widget_area", owner: "widgets" }));
  }
}

/** No revision read port is shipped. Read the entire stored row; only decode the JSON for comparison. */
export async function readAudit(
  { kernel, workspaceId, key }: { kernel: ContentKernel; workspaceId?: string; key?: string }, _optional = {},
) {
  const rows = await kernel.run(db => {
    let query = db.selectFrom("content_type_revisions").selectAll().orderBy("seq", "asc");
    if (workspaceId !== undefined) query = query.where("workspace_id", "=", workspaceId);
    if (key !== undefined) query = query.where("content_type_key", "=", key);
    return query.execute();
  });
  return rows.map(row => ({ ...row, state_json: JSON.parse(row.state_json) as ContentTypeRecord }));
}

type AuditRow = Awaited<ReturnType<typeof readAudit>>[number];

/** Expected stored columns are stated here, never obtained from Jini's encoder/decoder. */
export function auditPayloads(
  required: { rows: AuditRow[]; inputs?: never } | { inputs: ContentTypeRevisionInput[]; rows?: never }, _optional = {},
) {
  if (required.rows) return required.rows.map(({ seq: _sequence, ...payload }) => payload);
  return required.inputs.map(input => ({
    content_type_key: input.contentTypeKey, workspace_id: input.workspaceId, op: input.op,
    state_json: input.stateJson, actor_id: input.actorId, principal_kind: input.principalKind,
    delegated_by_workspace_id: input.delegatedByWorkspaceId, delegated_by_id: input.delegatedById,
    recorded_at: input.recordedAt,
  }));
}

/** Include all stored columns and all workspaces, to catch unrelated writes and partial rollback. */
export async function snapshot({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  return {
    definitions: await kernel.run(db => db.selectFrom("content_types").selectAll().orderBy("id").execute()),
    revisions: await kernel.run(db => db.selectFrom("content_type_revisions").selectAll().orderBy("seq").execute()),
  };
}

/** Index DDL is outside this record/history contract; observe its port without replacing the repository. */
export function serviceDeps({ repo }: DefinitionFixture, _optional = {}) {
  const indexCalls: string[] = [];
  const deps: ContentTypeWriteServiceDeps = {
    repo, clock: { nowMs: () => Date.parse("2026-11-30T00:00:00.000Z") }, ids: { newId: () => "unused-id" },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    indexProvisioner: {
      provisionIndexesForNewContentType: async () => { indexCalls.push("provision"); },
      applyFieldIndexTransitions: async () => { indexCalls.push("transition"); },
    },
    outbox: { enqueue: async () => {} },
  };
  return { deps, indexCalls };
}
