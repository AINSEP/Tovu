import { type StaticPublishTargetId } from "@jini-ai/devops/deploy/site/static-publish/types";
import { resolvePublishHistoryListLimit } from "@tovu/contracts/publish-history-list-limit";
import type { Insertable, Selectable } from "kysely";

import type { UUID } from "@jini-ai/core/primitives";

import type { PublishHistoryEntry, PublishHistoryStore, PublishTrigger } from "@jini-ai/devops/deploy/site/static-publish/publish-history";


import type { ContentKernel } from "../content-kernel.js";
import type { PublishHistoryTable } from "../content-database.generated.js";
import { toBool } from "@jini-ai/core/contracts/storage";

/**
 * @file THE `PublishHistoryStore` adapter over `publish_history`: one Kysely query body for every
 * dialect (storage plan §4, ADR-066). See `static-publish/publish-history.ts`'s own header for why
 * this replaced a flat JSON file under `infra/publish-history/`. ADR-006 rule-of-two "second
 * adapter" half; `InMemoryPublishHistoryStore` (same domain file) is the first. A plain `INSERT`
 * per write (no group invariant across rows, so no transaction), `ORDER BY id DESC` reads scoped
 * by `workspace_id` (+ optional `target`). `sqlite/publish-history-repo.sqlite.ts` is the thin
 * subclass built from the content db handle.
 */

/** @complexity O(1) — fixed-shape field mapping, no iteration. */
function toRecord(row: Selectable<PublishHistoryTable>): PublishHistoryEntry {
  return {
    target: row.target as StaticPublishTargetId,
    ...(row.kind && row.kind !== "static" ? { kind: row.kind as NonNullable<PublishHistoryEntry["kind"]> } : {}),
    url: row.url,
    // `toBool` is null only for a NULL column, which `reachable NOT NULL` never yields; read it as false.
    reachable: toBool({ value: row.reachable }) === true,
    status: row.status,
    projectName: row.project_name,
    ...(row.credential_id !== null ? { credentialId: row.credential_id } : {}),
    ...(row.config_fields_json !== null ? { configFields: JSON.parse(row.config_fields_json) as Record<string, string> } : {}),
    publishedAt: row.published_at,
    ...providerFields(row),
    triggeredBy: row.triggered_by as PublishTrigger,
  };
}

/** The per-target provider fields (a git-backed target's repo location, a provider's own deploy id), each
 * present only when its column is non-NULL — absent keys, never present-but-`undefined` ones.
 * @complexity O(1). */
function providerFields(
  row: Selectable<PublishHistoryTable>,
): Pick<PublishHistoryEntry, "owner" | "repo" | "basePath" | "deploymentId" | "commitSha" | "branch"> {
  return {
    ...(row.owner !== null ? { owner: row.owner } : {}),
    ...(row.repo !== null ? { repo: row.repo } : {}),
    ...(row.base_path !== null ? { basePath: row.base_path } : {}),
    ...(row.deployment_id !== null ? { deploymentId: row.deployment_id } : {}),
    ...(row.commit_sha !== null ? { commitSha: row.commit_sha } : {}),
    ...(row.branch !== null ? { branch: row.branch } : {}),
  };
}

/** @complexity O(1). */
function toValues({ workspaceId, entry }: { workspaceId: UUID; entry: PublishHistoryEntry }, _optional = {}): Insertable<PublishHistoryTable> {
  return {
    workspace_id: workspaceId,
    kind: entry.kind ?? "static",
    target: entry.target,
    url: entry.url,
    reachable: entry.reachable,
    status: entry.status,
    project_name: entry.projectName,
    credential_id: entry.credentialId ?? null,
    config_fields_json: entry.configFields === undefined ? null : JSON.stringify(entry.configFields),
    published_at: entry.publishedAt,
    ...sourceValues({ entry }),
    triggered_by: entry.triggeredBy,
  };
}

/** The optional repository coordinates a publish recorded, stored as NULL when absent. */
function sourceValues({ entry }: { entry: PublishHistoryEntry }) {
  return {
    owner: entry.owner ?? null,
    repo: entry.repo ?? null,
    base_path: entry.basePath ?? null,
    deployment_id: entry.deploymentId ?? null,
    commit_sha: entry.commitSha ?? null,
    branch: entry.branch ?? null,
  };
}

const BOOTED_BUILD_KIND = "booted-build";

export interface BootedBuild {
  commitSha: string;
  publishedAt: string;
}

export interface BootedBuildHistory {
  recordBootedBuild: (required: BootedBuild & { workspaceId: UUID }, optional?: Record<string, never>) => Promise<void>;
  listBootedBuilds: (required: { workspaceId: UUID }, optional?: Record<string, never>) => Promise<BootedBuild[]>;
}

export class SqlPublishHistoryStore implements PublishHistoryStore, BootedBuildHistory {
  // Declared, not a parameter property: the desktop compiles this file with erasableSyntaxOnly.
  protected readonly kernel: ContentKernel;
  constructor(kernel: ContentKernel) { this.kernel = kernel; }

  /** Group before limiting so frequent publishes cannot hide an older destination. One query over
   * workspace history with database grouping/sorting and at most 201 returned rows. */
  async listDestinationHistory(input: { workspaceId: UUID }): Promise<PublishHistoryEntry[]> {
    const rows = await this.kernel.run(db => db.selectFrom("publish_history").selectAll()
      .where("workspace_id", "=", input.workspaceId)
      .where("id", "in", db.selectFrom("publish_history")
        .select(eb => eb.fn.max<number>("id").as("id"))
        .where("workspace_id", "=", input.workspaceId)
        .where(eb => eb.or([eb("reachable", "=", true), eb.and([eb("kind", "=", "deploy"), eb("status", "=", "started")])]))
        // Failed runs are not replayable. Their original acceptance must also stop looking pending.
        .where(eb => eb.or([eb("reachable", "=", true), eb.not(eb.exists(
          eb.selectFrom("publish_history as outcome").select("outcome.id")
            .whereRef("outcome.workspace_id", "=", "publish_history.workspace_id")
            .whereRef("outcome.target", "=", "publish_history.target")
            .whereRef("outcome.project_name", "=", "publish_history.project_name")
            .whereRef("outcome.deployment_id", "=", "publish_history.deployment_id")
            .whereRef("outcome.id", ">", "publish_history.id")
            .where("outcome.kind", "=", "deploy").where("outcome.status", "in", ["failed", "stopped"])
        ))]))
        .where(eb => eb.or([eb("config_fields_json", "is not", null), eb("kind", "in", ["tovu-peer", "deploy"])]))
        .groupBy(eb => [eb.fn.coalesce("kind", eb.val("static")), "target", "project_name"]))
      .orderBy("id", "desc").limit(201).execute());
    return rows.map(toRecord);
  }

  async getLast(input: { workspaceId: UUID; target: StaticPublishTargetId }): Promise<PublishHistoryEntry | null> {
    const row = await this.kernel.run((db) =>
      db
        .selectFrom("publish_history")
        .selectAll()
        .where("workspace_id", "=", input.workspaceId)
        .where("target", "=", input.target)
        .where(eb => eb.or([eb("kind", "=", "static"), eb("kind", "is", null)]))
        .orderBy("id", "desc")
        .limit(1)
        .executeTakeFirst()
    );
    return row ? toRecord(row) : null;
  }

  async list(input: { workspaceId: UUID; target?: StaticPublishTargetId; limit?: number }): Promise<PublishHistoryEntry[]> {
    const limit = resolvePublishHistoryListLimit({ requested: input.limit });
    const rows = await this.kernel.run((db) => {
      let query = db.selectFrom("publish_history").selectAll().where("workspace_id", "=", input.workspaceId)
        .where(eb => eb.or([eb("kind", "!=", BOOTED_BUILD_KIND), eb("kind", "is", null)]));
      if (input.target !== undefined) query = query.where("target", "=", input.target);
      return query.orderBy("id", "desc").limit(limit).execute();
    });
    return rows.map(toRecord);
  }

  /** Full-ledger projection; DISTINCT prevents repeated publishes hiding an older live URL.
   * SQL work is O(history rows), returned memory is bounded to 201 URL strings. No writes. */
  async listLiveUrls(input: { workspaceId: UUID }): Promise<string[]> {
    const rows = await this.kernel.run(db => db.selectFrom("publish_history").select("url")
      .where("workspace_id", "=", input.workspaceId)
      .where(eb => eb.or([eb("kind", "!=", BOOTED_BUILD_KIND), eb("kind", "is", null)]))
      .distinct().orderBy("url").limit(201).execute());
    return rows.map(row => row.url);
  }

  async listBootedBuilds({ workspaceId }: { workspaceId: UUID }, _optional = {}): Promise<BootedBuild[]> {
    const rows = await this.kernel.run(db => db.selectFrom("publish_history").select(["commit_sha", "published_at"])
      .where("workspace_id", "=", workspaceId).where("kind", "=", BOOTED_BUILD_KIND)
      .orderBy("id", "desc").limit(resolvePublishHistoryListLimit({ requested: undefined })).execute());
    return rows.flatMap(row => row.commit_sha ? [{ commitSha: row.commit_sha, publishedAt: row.published_at }] : []);
  }

  /** Restarts of the same build share a row. A rollback after another build is a new arrival. */
  async recordBootedBuild({ workspaceId, commitSha, publishedAt }: BootedBuild & { workspaceId: UUID }, _optional = {}): Promise<void> {
    await this.withDeployHistoryLock({ workspaceId, work: () => this.kernel.run(async db => {
      const last = await db.selectFrom("publish_history").select("commit_sha").where("workspace_id", "=", workspaceId)
        .where("kind", "=", BOOTED_BUILD_KIND).orderBy("id", "desc").executeTakeFirst();
      if (last?.commit_sha === commitSha) return;
      await db.insertInto("publish_history").values({
        workspace_id: workspaceId, kind: BOOTED_BUILD_KIND, target: "tovu", project_name: "Tovu",
        url: "", reachable: false, status: "booted", triggered_by: "server_boot", commit_sha: commitSha, published_at: publishedAt,
      }).execute();
    }) });
  }

  /** Serialize the deploy transition across connections. Ordinary publishes still append directly. */
  async withDeployHistoryLock<T>({ workspaceId, work }: { workspaceId: UUID; work: () => Promise<T> }, _optional = {}): Promise<T> {
    return this.kernel.transaction(async () => {
      await this.kernel.lockKey(`publish_history:deployment:${workspaceId}`);
      return work();
    });
  }

  /** Append-only insert, no transaction control of its own: a single-row append has no group
   *  invariant to protect. */
  async recordSuccess(input: { workspaceId: UUID; entry: PublishHistoryEntry }): Promise<void> {
    await this.kernel.run((db) => db.insertInto("publish_history").values(toValues(input)).execute());
  }
}
